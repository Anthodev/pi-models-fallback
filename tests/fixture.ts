import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { Api, AssistantMessage, Message, Model } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Rule } from "../src/rules.ts";

// node --test isolates each file in its own process. Isolate Pi before importing it.
const root = mkdtempSync(join(tmpdir(), "pi-fallback-"));
const agentDir = join(root, "agent");
const cwd = join(root, "workspace");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
mkdirSync(agentDir);
mkdirSync(cwd);
process.chdir(cwd);
for (const key of Object.keys(process.env)) {
	// Keep Node's child-to-runner test reporting channel.
	if (key !== "NODE_TEST_CONTEXT") delete process.env[key];
}
Object.assign(process.env, {
	HOME: root, TMPDIR: root, PATH: "", PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
	XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root,
});
let networkAttempts = 0;
globalThis.fetch = Socket.prototype.connect = () => {
	networkAttempts++;
	throw new Error("Network disabled in Pi integration tests");
};
after(() => assert.equal(networkAttempts, 0));
assert.equal(homedir(), root);

const { createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager } =
	await import("@earendil-works/pi-coding-agent");
const { createAssistantMessageEventStream, InMemoryCredentialStore } = await import("@earendil-works/pi-ai");
const { Type } = await import("typebox");
assert.equal(getAgentDir(), agentDir);

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
type Reply = 429 | 503 | "ok" | "tool" | "partial" | "abort";

function respond(model: Model<Api>, reply: Reply, abort: () => void, signal?: AbortSignal) {
	const stream = createAssistantMessageEventStream();
	const out: AssistantMessage = {
		role: "assistant", provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
		content: [], stopReason: "stop", usage: { ...cost, totalTokens: 0, cost },
	};
	function fail(reason: "aborted" | "error") {
		out.stopReason = reason;
		out.errorMessage = reply === 503 ? "503 Service Unavailable" : "429 Too Many Requests";
		stream.push({ type: "error", reason, error: out });
		stream.end();
	}
	queueMicrotask(() => {
		stream.push({ type: "start", partial: out });
		const event = { contentIndex: 0, partial: out };
		if (reply === "abort") {
			signal?.addEventListener("abort", () => fail("aborted"), { once: true });
			setImmediate(abort);
			return;
		}
		if (reply === 429 || reply === 503) return fail("error");
		if (reply === "tool") {
			const toolCall = { type: "toolCall" as const, id: "once", name: "count_once", arguments: {} };
			out.content.push(toolCall);
			stream.push({ ...event, type: "toolcall_start" });
			stream.push({ ...event, type: "toolcall_delta", delta: "{}" });
			stream.push({ ...event, type: "toolcall_end", toolCall });
		} else {
			const block = { type: "text" as const, text: "" };
			out.content.push(block);
			stream.push({ ...event, type: "text_start" });
			block.text = reply === "partial" ? "unfinished" : "ok-" + model.id;
			stream.push({ ...event, type: "text_delta", delta: block.text });
			stream.push({ ...event, type: "text_end", content: block.text });
			if (reply === "partial") return fail("error");
		}
		out.stopReason = reply === "tool" ? "toolUse" : "stop";
		stream.push({ type: "done", reason: out.stopReason, message: out });
		stream.end();
	});
	return stream;
}

interface Options {
	rules: Rule[];
	retry?: boolean;
	abortBackoff?: boolean;
	secondPrompt?: boolean;
	accounts?: boolean;
}

export async function run(extension: ExtensionFactory, replies: Reply[], options: Options) {
	writeFileSync(join(agentDir, "models-fallback.json"), JSON.stringify({ version: 1, rules: options.rules }));
	const calls: string[] = [];
	const providers: string[] = [];
	const contexts: Message[][] = [];
	const retries: boolean[] = [];
	const errors: unknown[] = [];
	let executions = 0;
	let partial = false;
	let aborted: Promise<void> | undefined;
	const abort = () => { aborted = session.abort(); };

	const modelRuntime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(root, "models"),
		allowModelNetwork: false, refreshOnCreate: false,
	});
	function localProvider() {
		return {
			api: "local-stream" as const, baseUrl: "https://local.invalid", apiKey: "fake-local-only",
			models: ["A", "B", "C"].map(id => ({
				id, name: id, input: ["text" as const], reasoning: false, cost, contextWindow: 128000, maxTokens: 4096,
			})),
			streamSimple(model: Model<Api>, context: { messages: Message[] }, opts?: { signal?: AbortSignal }) {
				const reply = replies[calls.length];
				calls.push(model.id);
				providers.push(model.provider);
				contexts.push(structuredClone(context.messages));
				return respond(model, reply, abort, opts?.signal);
			},
		};
	}
	modelRuntime.registerProvider("local", localProvider());
	if (options.accounts) modelRuntime.registerProvider("local-work", localProvider());
	const model = modelRuntime.getModel("local", "A");
	assert(model);
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: false }, cacheWarming: "off",
		retry: {
			enabled: options.retry ?? false, maxRetries: 2, baseDelayMs: options.abortBackoff ? 1000 : 1,
			provider: { maxRetries: 0 },
		},
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager, noExtensions: true, noSkills: true,
		noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [extension],
	});
	await resourceLoader.reload();
	const sessionManager = SessionManager.inMemory(cwd);
	const { session, extensionsResult } = await createAgentSession({
		cwd, agentDir, modelRuntime, model, settingsManager, sessionManager, resourceLoader,
		thinkingLevel: "off", tools: ["count_once"],
		customTools: [{
			name: "count_once", label: "Counter", description: "Increment once", parameters: Type.Object({}),
			async execute() {
				return { content: [{ type: "text", text: "count=" + ++executions }], details: {} };
			},
		}],
	});
	try {
		assert.deepEqual(extensionsResult.errors, []);
		assert.equal(extensionsResult.extensions.length, 1);
		await session.bindExtensions({ onError: error => errors.push(error) });
		session.subscribe(event => {
			if (event.type === "auto_retry_end") retries.push(event.success);
			// Pi initializes the retry controller just after dispatching auto_retry_start.
			if (event.type === "auto_retry_start" && options.abortBackoff) queueMicrotask(abort);
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta"
				&& event.assistantMessageEvent.delta === "unfinished") partial = true;
		});
		await session.prompt("one request");
		await aborted;
		assert.equal(session.model?.id, "A");
		const raw = sessionManager.getBranch().filter(e => e.type === "message").map(e => e.message);
		const visible = sessionManager.buildSessionProjection().messages;
		for (const messages of [raw, visible, ...contexts]) {
			assert.equal(messages.filter(m => m.role === "user").length, 1);
		}
		const last = visible.at(-1);
		if (options.secondPrompt) await session.prompt("another request");
		assert.deepEqual(errors, []);
		assert.equal(calls.length, replies.length, `Unexpected provider calls: ${calls}`);
		return { calls, providers, contexts, retries, partial, executions, raw, visible, last };
	} finally {
		session.dispose();
	}
}
