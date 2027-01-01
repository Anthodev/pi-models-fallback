import type { Api, AssistantMessageEvent, Model } from "@earendil-works/pi-ai";
import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { failureReason, hasImage, incompatibility, isVirtualModel } from "./policy.ts";
import { type Config, resolveChain, splitModel } from "./rules.ts";

type Level = ReturnType<ExtensionAPI["getThinkingLevel"]>;

interface Request {
	original: Model<Api>;
	targets: readonly string[];
	next: number;
	expected: string;
	partial: boolean;
	deliveredUser: boolean;
	thinking?: { restore: Level; applied: Level };
}

function key(model: Model<Api>) {
	return `${model.provider}/${model.id}`;
}

function hasOutput(update: AssistantMessageEvent) {
	if (update.type === "done") return false;
	if (update.type === "error") return update.error.content.length > 0;
	return update.partial.content.length > 0 || update.type.startsWith("toolcall_")
		|| ("delta" in update && update.delta.length > 0) || ("content" in update && update.content.length > 0);
}

function finalFailure(event: AgentBeforeSettleEvent, expected: string) {
	const { contextEntries, llmMessages, canContinue, pendingMessages } = event.context;
	if (event.outcome !== "error" || event.continue || canContinue || pendingMessages.length) return;

	// An omitted message must not expose an older failure as the one to retry.
	const tail = contextEntries.findLast(e => e.messages.length || e.sourceEntry.type === "message");
	if (tail?.sourceEntry.type !== "message" || tail.messages.length !== 1) return;
	const failed = tail.messages[0];
	if (failed.role !== "assistant" || failed.stopReason !== "error" || failed.content.length
		|| `${failed.provider}/${failed.model}` !== expected) return;

	// Pi checks canContinue again *after* applying the edit. Never leave a
	// terminal assistant message or an empty context behind.
	const prior = llmMessages.at(-2)?.role;
	if (llmMessages.at(-1)?.role !== "assistant" || (prior !== "user" && prior !== "toolResult")) return;
	const reason = failureReason(failed.errorMessage);
	if (reason) return { reason, targetId: tail.sourceEntry.id };
}

function interrupted(ctx: ExtensionContext) {
	return ctx.signal?.aborted || ctx.hasPendingMessages();
}

function levelToRestore(state: Request, current: Level) {
	// setModel may clamp the level or apply a model-specific default.
	// Keep any subsequent user change instead of undoing it.
	return state.thinking?.applied === current ? state.thinking.restore : current;
}

async function selectTarget(
	select: (model: Model<Api>) => Promise<boolean>, ctx: ExtensionContext, target: string,
	imagePresent: () => boolean, tokens: number | undefined,
): Promise<string | undefined> {
	try {
		const model = ctx.modelRegistry.find(...splitModel(target));
		if (!model || key(model) !== target) return "model not found";
		if (!ctx.modelRegistry.hasConfiguredAuth(model)) return "authentication not configured";
		const reason = incompatibility(model, imagePresent, tokens);
		if (reason) return reason;
		if (!await select(model)) return "authentication unavailable";
	} catch {
		return "model unavailable";
	}
}

export function registerRuntime(pi: ExtensionAPI, load: () => Config): void {
	// Native retries and boundary continuations each fire agent_start again.
	// undefined starts a new request; null opts out until agent_settled.
	let request: Request | null | undefined;
	let pending: string | undefined;
	let switching: { target: string; manual?: Model<Api> } | undefined;
	let unblock: (() => void) | undefined;

	function snapshot(ctx: ExtensionContext, deliveredUser: boolean): Request | null {
		const original = ctx.model;
		if (!original || isVirtualModel(original)) return null;
		try {
			const expected = key(original);
			const targets = resolveChain(load(), expected);
			return { original, targets, expected, next: 0, partial: false, deliveredUser };
		} catch {
			ctx.ui.notify("Fallback disabled: cannot read or validate models-fallback.json.", "warning");
			return null;
		}
	}

	// setModel awaits authentication before changing Pi's model. If a
	// concurrent selection lost that race, repair it once, never recursively.
	async function select(ctx: ExtensionContext, model: Model<Api>): Promise<boolean> {
		switching = { target: key(model) };
		try {
			return await pi.setModel(model);
		} finally {
			const { target, manual } = switching;
			switching = undefined;
			if (manual && ctx.model && key(ctx.model) === target && key(manual) !== target) {
				const restored = await pi.setModel(manual).catch(() => false);
				if (!restored) ctx.ui.notify("Fallback: could not restore your model selection.", "error");
			}
		}
	}

	async function restore(state: Request, ctx: ExtensionContext): Promise<boolean> {
		if (!ctx.model || key(ctx.model) !== state.expected) return false;
		try {
			const level = levelToRestore(state, pi.getThinkingLevel());
			if (!await select(ctx, state.original) || key(ctx.model) !== key(state.original)) return false;
			if (request === state && pi.getThinkingLevel() !== level) pi.setThinkingLevel(level);
			return true;
		} catch {
			return false;
		}
	}

	pi.on("agent_start", (_event, ctx) => {
		if (pending) {
			if (request) ctx.ui.notify(pending, "warning");
			pending = undefined;
		}
		if (request === undefined) request = snapshot(ctx, false);
	});

	// Pi can deliver steering and follow-ups inside the same agent run.
	// It awaits message_start before prepareRequest reads the active model.
	pi.on("message_start", async ({ message }, ctx) => {
		const state = request;
		if (message.role !== "user" || !state || unblock) return;
		if (!state.deliveredUser && !state.thinking) {
			state.deliveredUser = true;
			return;
		}
		if (state.thinking && !await restore(state, ctx)) {
			if (request !== state) return;
			// A provider may still be called with an already aborted signal.
			// Withhold the queued prompt from it without editing the session.
			unblock = pi.on("context", () => ({ messages: [] }));
			ctx.abort();
			ctx.ui.notify("Fallback: could not restore the original model. Queued request cancelled.", "error");
			return;
		}
		if (request === state) request = snapshot(ctx, true);
	});

	pi.on("model_select", event => {
		if (event.source === "set" && key(event.model) === switching?.target) return;
		if (switching) switching.manual = event.model;
		if (request) request = null;
	});

	pi.on("message_update", ({ assistantMessageEvent }) => {
		if (request?.targets.length && !request.partial) request.partial = hasOutput(assistantMessageEvent);
	});

	pi.on("message_end", ({ message }) => {
		if (!request || message.role !== "assistant") return;
		// Native retries hide failed messages. Only a completed turn clears
		// their partial output; a successful tool call is not a partial.
		if (message.stopReason === "aborted") request.partial = true;
		else if (message.stopReason === "error") request.partial ||= message.content.length > 0;
		else request.partial = false;
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		const state = request;
		if (!state?.targets.length || state.partial || switching || pending || unblock) return;
		if (!ctx.model || key(ctx.model) !== state.expected) return;
		const failure = finalFailure(event, state.expected);
		if (!failure || interrupted(ctx)) return;

		const messages = event.context.llmMessages.slice(0, -1);
		// Scanned at most once per settle, only if a target reaches the image
		// check; this handler-local memo is never carried into the next settle.
		let image: boolean | undefined;
		const imagePresent = () => image ??= hasImage(messages);
		const tokens = ctx.getContextUsage()?.tokens ?? undefined;
		const restore = levelToRestore(state, pi.getThinkingLevel());
		while (state.next < state.targets.length) {
			const target = state.targets[state.next++];
			const skip = await selectTarget(model => select(ctx, model), ctx, target, imagePresent, tokens);
			if (request !== state || !ctx.model) return;

			// setModel can mutate the model before a persistence error. Even
			// then, restore it at settlement without requesting continuation.
			const selected = key(ctx.model) === target;
			if (selected) {
				state.expected = target;
				state.thinking = { restore, applied: pi.getThinkingLevel() };
			}
			if (skip) {
				ctx.ui.notify(`Fallback: skipping ${target} (${skip}).`, "warning");
				if (selected || key(ctx.model) !== state.expected || interrupted(ctx)) return;
				continue;
			}
			if (!selected || interrupted(ctx)) return;
			// A later handler can veto the continuation even after the edit.
			pending = `Fallback: ${failure.reason}. Trying ${target}.`;
			return {
				entries: [...event.entries, { type: "context_edit", targetId: failure.targetId, replacement: null }],
				continue: true,
			};
		}
		ctx.ui.notify("Fallback: all configured targets exhausted.", "warning");
	});

	pi.on("agent_settled", async (_event, ctx) => {
		unblock?.();
		unblock = undefined;
		if (pending) {
			pending = undefined;
			const warning = "Fallback: continuation did not start. The original request failed.";
			if (ctx.hasUI) ctx.ui.notify(warning, "error");
			else console.error(warning);
		}
		const state = request;
		if (state?.thinking && !await restore(state, ctx) && request === state) {
			ctx.ui.notify("Fallback: could not restore the original model and thinking level.", "warning");
		}
		request = undefined;
	});
}
