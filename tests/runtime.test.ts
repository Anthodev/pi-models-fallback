import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Config } from "../src/rules.ts";
import { registerRuntime } from "../src/runtime.ts";

function model(id: string) {
	return { provider: "local", id, input: ["text"], contextWindow: id === "small" ? 10 : 1000 };
}

function harness(targets = ["local/b"], load?: () => Config) {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const selected: string[] = [];
	const notices: string[] = [];
	const config: Config = { version: 1, rules: [
		{ source: "local/a", targets, enabled: true },
		{ source: "local/b", targets: ["local/recursive"], enabled: true },
	] };
	const ctx = {
		hasUI: true,
		model: model("a"),
		modelRegistry: {
			find: (_provider: string, id: string) => id === "missing" ? undefined : model(id),
			hasConfiguredAuth: ({ id }: { id: string }) => id !== "unauthenticated",
		},
		signal: new AbortController().signal,
		hasPendingMessages: () => false,
		abort() { this.signal = AbortSignal.abort(); },
		getContextUsage: () => ({ tokens: 10 }),
		ui: { notify: (message: string) => notices.push(message) },
	};
	const emit = (type: string, event = {}) => handlers.get(type)?.({ type, ...event }, ctx);
	let thinking = "high";
	const pi = {
		on(type: string, fn: (event: unknown, ctx: unknown) => unknown) {
			handlers.set(type, fn);
			return () => handlers.delete(type);
		},
		getThinkingLevel: () => thinking,
		setThinkingLevel: (level: string) => { thinking = level; },
		async setModel(next: ReturnType<typeof model>) {
			if (next.id === "reject") throw new Error("private provider details");
			if (next.id === "denied") return false;
			const previousModel = ctx.model;
			ctx.model = next;
			thinking = "off";
			selected.push(next.id);
			if (next.id === "interrupted") throw new Error("private storage details");
			await emit("model_select", { model: next, previousModel, source: "set" });
			return true;
		},
	};
	registerRuntime(pi as unknown as ExtensionAPI, load ?? (() => config));
	function boundary(id = ctx.model.id) {
		const user = { role: "user", content: "request" };
		const failed = {
			role: "assistant", provider: "local", model: id, stopReason: "error",
			content: [], errorMessage: "429 Too Many Requests: private provider details",
		};
		const sourceEntry = { type: "message", message: failed, id: "last" };
		return {
			outcome: "error", continue: false, entries: [{ type: "custom", customType: "keep" }],
			context: {
				canContinue: false, pendingMessages: [], llmMessages: [user, failed],
				contextEntries: [{ sourceEntry, messages: [failed] }],
			},
		};
	}
	const settle = (event = boundary()) => emit("agent_before_settle", event);
	return { emit, ctx, pi, selected, notices, config, boundary, settle };
}

// hasImage reads content on every visit and stops at the first image, so
// counting those reads counts message scans exactly, without timing.
function countedFixture(withImage: boolean) {
	const scans = { count: 0 };
	const counted = (content: readonly unknown[]) => ({
		role: "user",
		get content() {
			scans.count++;
			return content;
		},
	});
	const image = { type: "image", data: "private-data", mimeType: "image/png" };
	const messages = [
		counted([{ type: "text", text: "one" }]),
		counted(withImage ? [{ type: "text", text: "two" }, image] : [{ type: "text", text: "two" }]),
		counted([{ type: "text", text: "three" }]),
	];
	return { scans, messages };
}

function boundaryWith(h: ReturnType<typeof harness>, messages: ReturnType<typeof countedFixture>["messages"]) {
	const event = h.boundary();
	const failed = event.context.llmMessages.at(-1)!;
	event.context.llmMessages = [...messages, { role: "user", content: "request" }, failed] as unknown as typeof event.context.llmMessages;
	return event;
}

test("virtual sources cannot trigger a fallback", async () => {
	const h = harness();
	Object.assign(h.ctx.model, { api: "pi-virtual" });
	await h.emit("agent_start");
	assert.equal(await h.settle(), undefined);
	assert.deepEqual(h.selected, []);
});

test("invalid configuration disables only this request and never displays the thrown details", async () => {
	let loads = 0;
	const h = harness([], () => { loads++; throw new Error("private storage details"); });
	await h.emit("agent_start");
	await h.emit("agent_start");
	assert.equal(await h.settle(), undefined);
	assert.equal(loads, 1);
	assert.equal(h.notices.length, 1);
	assert.doesNotMatch(h.notices[0], /private storage details/);
	await h.emit("agent_settled");
	await h.emit("agent_start");
	assert.equal(loads, 2);
});

test("one snapshot across retries and continuations, only the last error edited, then restore", async () => {
	const h = harness(["local/b", "local/org/c"]);
	await h.emit("agent_start");
	h.config.rules[0].targets.splice(0, 2, "local/new");
	await h.emit("agent_start");
	const event = h.boundary();
	assert.deepEqual(await h.settle(event), {
		entries: [...event.entries, { type: "context_edit", targetId: "last", replacement: null }],
		continue: true,
	});
	await h.emit("agent_start");
	assert.ok(await h.settle());
	await h.emit("agent_start");
	assert.equal(await h.settle(), undefined);
	assert.match(h.notices.at(-1)!, /exhaust|no more/i);
	await h.emit("agent_settled");
	assert.deepEqual(h.selected, ["b", "org/c", "a"]);
	assert.equal(h.pi.getThinkingLevel(), "high");
	await h.emit("agent_start");
	assert.ok(await h.settle());
	assert.equal(h.ctx.model.id, "new");
});

test("skip unavailable, unauthenticated and incompatible targets without leaking errors", async () => {
	const h = harness(["local/missing", "local/unauthenticated", "local/small", "local/denied", "local/reject", "local/b"]);
	await h.emit("agent_start");
	assert.ok(await h.settle());
	assert.deepEqual(h.selected, ["b"]);
	await h.emit("agent_start");
	assert.equal(h.notices.length, 6);
	assert.doesNotMatch(h.notices.join(" "), /private provider details/);
});

test("scans messages once per settle, lazily, and again on the next settle", async () => {
	const h = harness(["local/missing", "local/b", "local/c"]);
	const { scans, messages } = countedFixture(true);
	await h.emit("agent_start");
	assert.equal(await h.settle(boundaryWith(h, messages)), undefined);
	// local/missing is rejected before the image check, local/b triggers the
	// only scan (stopping at the image in the second message), local/c reuses it.
	assert.equal(scans.count, 2);
	assert.deepEqual(h.notices, [
		"Fallback: skipping local/missing (model not found).",
		"Fallback: skipping local/b (Image input not supported).",
		"Fallback: skipping local/c (Image input not supported).",
		"Fallback: all configured targets exhausted.",
	]);
	assert.deepEqual(h.selected, []);
	await h.emit("agent_settled");
	await h.emit("agent_start");
	assert.equal(await h.settle(boundaryWith(h, messages)), undefined);
	assert.equal(scans.count, 4);
});

test("never scans messages when every target is rejected before the image check", async () => {
	const h = harness(["local/missing", "local/unauthenticated", "local/small"]);
	const { scans, messages } = countedFixture(true);
	await h.emit("agent_start");
	assert.equal(await h.settle(boundaryWith(h, messages)), undefined);
	assert.equal(scans.count, 0);
	assert.deepEqual(h.notices, [
		"Fallback: skipping local/missing (model not found).",
		"Fallback: skipping local/unauthenticated (authentication not configured).",
		"Fallback: skipping local/small (Context window too small).",
		"Fallback: all configured targets exhausted.",
	]);
	assert.deepEqual(h.selected, []);
});

test("never scans messages when every target accepts images", async () => {
	const h = harness(["local/denied", "local/b"]);
	h.ctx.modelRegistry.find = (_provider: string, id: string) =>
		({ provider: "local", id, input: ["text", "image"], contextWindow: 1000 });
	const { scans, messages } = countedFixture(true);
	await h.emit("agent_start");
	assert.ok(await h.settle(boundaryWith(h, messages)));
	assert.equal(scans.count, 0);
	assert.deepEqual(h.selected, ["b"]);
	assert.deepEqual(h.notices, ["Fallback: skipping local/denied (authentication unavailable)."]);
});

test("reuses a negative image scan across later text-only targets", async () => {
	const h = harness(["local/b", "local/c", "local/d"]);
	const originalSetModel = h.pi.setModel;
	h.pi.setModel = async next => next.id === "b" || next.id === "c" ? false : originalSetModel(next);
	const { scans, messages } = countedFixture(false);
	await h.emit("agent_start");
	assert.ok(await h.settle(boundaryWith(h, messages)));
	assert.equal(scans.count, 3);
	assert.deepEqual(h.selected, ["d"]);
	assert.deepEqual(h.notices, [
		"Fallback: skipping local/b (authentication unavailable).",
		"Fallback: skipping local/c (authentication unavailable).",
	]);
});

test("a model switch failing after mutation does not continue or leave the target active", async () => {
	const h = harness(["local/interrupted", "local/b"]);
	await h.emit("agent_start");
	assert.equal(await h.settle(), undefined);
	await h.emit("agent_settled");
	assert.deepEqual(h.selected, ["interrupted", "a"]);
	assert.equal(h.pi.getThinkingLevel(), "high");
	assert.doesNotMatch(h.notices.join(" "), /private storage details/);
});

test("abort on a fallback target still restores the original model and level", async () => {
	const h = harness(["local/b", "local/c"]);
	await h.emit("agent_start");
	await h.settle();
	await h.emit("message_end", { message: { role: "assistant", stopReason: "aborted", content: [] } });
	assert.equal(await h.settle(), undefined);
	await h.emit("agent_settled", { aborted: true });
	assert.deepEqual(h.selected, ["b", "a"]);
	assert.equal(h.pi.getThinkingLevel(), "high");
});

test("queued user messages start on the source with a fresh chain before the next provider call", async () => {
	const h = harness();
	const calls: string[] = [];
	async function deliverUser() {
		await h.emit("message_start", { message: { role: "user" } });
		calls.push(h.ctx.model.id);
		assert.equal(h.pi.getThinkingLevel(), "high");
		assert.ok(await h.settle());
		await h.emit("agent_start");
		calls.push(h.ctx.model.id);
		await h.emit("message_end", { message: { role: "assistant", stopReason: "stop", content: [{}] } });
	}
	await h.emit("agent_start");
	await deliverUser();
	await deliverUser();
	h.config.rules[0].targets = ["local/c"];
	await deliverUser();
	await h.emit("agent_settled");
	assert.deepEqual(calls, ["a", "b", "a", "b", "a", "c"]);
	assert.equal(h.ctx.model.id, "a");
});

test("tool results and automated retries keep using the current fallback and remaining targets", async () => {
	const h = harness(["local/b", "local/c"]);
	await h.emit("agent_start");
	await h.emit("message_start", { message: { role: "user" } });
	assert.ok(await h.settle());
	await h.emit("agent_start");
	await h.emit("message_start", { message: { role: "toolResult" } });
	await h.emit("agent_start");
	assert.deepEqual(h.selected, ["b"]);
	assert.ok(await h.settle());
	assert.deepEqual(h.selected, ["b", "c"]);
});

test("abort a queued request if restoration fails, withholding its content from the fallback", async () => {
	const h = harness();
	await h.emit("agent_start");
	await h.emit("message_start", { message: { role: "user" } });
	assert.ok(await h.settle());
	h.pi.setModel = async () => false;
	await h.emit("message_start", { message: { role: "user" } });
	assert.equal(h.ctx.signal.aborted, true);
	assert.deepEqual(await h.emit("context"), { messages: [] });
	await h.emit("agent_settled", { aborted: true });
	assert.equal(await h.emit("context"), undefined);
});

test("a veto after the proposal warns at settlement without forcing another continuation", async () => {
	const h = harness();
	await h.emit("agent_start");
	assert.ok(await h.settle());
	assert.deepEqual(h.notices, []);
	await h.emit("agent_settled", { aborted: false });
	assert.match(h.notices[0], /did not start/i);
	assert.deepEqual(h.selected, ["b", "a"]);
	await h.emit("agent_start");
	assert.ok(await h.settle());
	await h.emit("agent_start");
	await h.emit("agent_settled");
	assert.equal(h.notices.length, 2);
	assert.match(h.notices[1], /trying local\/b/i);
});

test("cancelled continuation without UI reports only a fixed warning on stderr", async t => {
	const h = harness();
	h.ctx.hasUI = false;
	const stderr = t.mock.method(console, "error", () => {});
	await h.emit("agent_start");
	assert.ok(await h.settle());
	await h.emit("agent_settled", { aborted: true });
	assert.deepEqual(stderr.mock.calls.map(call => call.arguments), [
		["Fallback: continuation did not start. The original request failed."],
	]);
	assert.deepEqual(h.selected, ["b", "a"]);
});

for (const stage of ["fallback", "restoration", "queued restoration"]) {
	test(`a late ${stage} cannot overwrite the latest manual selection`, async () => {
		const h = harness();
		await h.emit("agent_start");
		await h.emit("message_start", { message: { role: "user" } });
		if (stage !== "fallback") {
			await h.settle();
			await h.emit("agent_start");
		}
		const originalSet = h.pi.setModel;
		const paused = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		h.pi.setModel = async next => {
			if (next.id === (stage === "fallback" ? "b" : "a")) {
				paused.resolve();
				await release.promise;
			}
			return originalSet(next);
		};
		const operation = stage === "fallback" ? h.settle()
			: stage === "restoration" ? h.emit("agent_settled")
			: h.emit("message_start", { message: { role: "user" } });
		await paused.promise;
		await originalSet(model("c"));
		await originalSet(model("d"));
		release.resolve();
		assert.equal(await operation, undefined);
		assert.equal(h.ctx.model.id, "d");
		if (stage !== "restoration") {
			assert.equal(await h.settle(), undefined);
			await h.emit("agent_settled");
		}
		assert.deepEqual(h.selected, stage === "fallback" ? ["c", "d", "b", "d"] : ["b", "c", "d", "a", "d"]);
	});
}

test("manual selection cancels the chain and restoration, even if the user switches back", async () => {
	const h = harness(["local/b", "local/c"]);
	await h.emit("agent_start");
	await h.settle();
	await h.pi.setModel(model("manual"));
	await h.pi.setModel(model("b"));
	await h.emit("message_start", { message: { role: "user" } });
	assert.equal(await h.settle(), undefined);
	await h.emit("agent_settled");
	assert.deepEqual(h.selected, ["b", "manual", "b"]);
});

test("an explicit thinking change survives restoration even if setModel resets the level", async () => {
	const h = harness();
	await h.emit("agent_start");
	await h.settle();
	h.pi.setThinkingLevel("medium");
	await h.emit("agent_settled");
	assert.equal(h.ctx.model.id, "a");
	assert.equal(h.pi.getThinkingLevel(), "medium");
});

test("do not override queued work, continuation, another model, or an abort", async () => {
	const h = harness();
	await h.emit("agent_start");
	assert.equal(await h.settle({ ...h.boundary(), continue: true }), undefined);
	const queued = h.boundary();
	queued.context.canContinue = true;
	assert.equal(await h.settle(queued), undefined);
	assert.equal(await h.settle(h.boundary("other")), undefined);
	assert.equal(await h.settle({ ...h.boundary(), outcome: "aborted" }), undefined);
	h.ctx.signal = AbortSignal.abort();
	assert.equal(await h.settle(), undefined);
	assert.deepEqual(h.selected, []);
});

test("do not remove a prior error exposed by another extension or leave no runnable context", async () => {
	const h = harness();
	await h.emit("agent_start");
	const hidden = h.boundary();
	const prior = hidden.context.contextEntries[0];
	hidden.context.contextEntries.push({ sourceEntry: { ...prior.sourceEntry, id: "omitted" }, messages: [] });
	assert.equal(await h.settle(hidden), undefined);
	const empty = h.boundary();
	empty.context.llmMessages.shift();
	assert.equal(await h.settle(empty), undefined);
	assert.deepEqual(h.selected, []);
});

test("a native retry cannot hide finalized partial content without streaming deltas", async () => {
	const h = harness();
	await h.emit("agent_start");
	await h.emit("message_end", { message: { role: "assistant", stopReason: "error", content: [{}] } });
	await h.emit("agent_start");
	await h.emit("message_end", { message: { role: "assistant", stopReason: "error", content: [] } });
	assert.equal(await h.settle(), undefined);
	assert.deepEqual(h.selected, []);
});

for (const type of ["text_delta", "thinking_delta", "toolcall_start"]) {
	test(`a hidden ${type} blocks fallback across a native retry, not after a completed tool turn`, async () => {
		const h = harness();
		await h.emit("agent_start");
		await h.emit("message_update", { assistantMessageEvent: { type, delta: "x", partial: { content: [] } } });
		await h.emit("message_end", { message: { role: "assistant", stopReason: "error", content: [] } });
		await h.emit("agent_start");
		assert.equal(await h.settle(), undefined);
		assert.deepEqual(h.selected, []);
		await h.emit("message_end", { message: { role: "assistant", stopReason: "toolUse", content: [{}] } });
		assert.ok(await h.settle());
	});
}
