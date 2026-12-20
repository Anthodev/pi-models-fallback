import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./fixture.ts";

// Load the extension only after the fixture has isolated Pi's environment.
const { default: fallback } = await import("../src/index.ts");
const rules = [{ source: "local/A", targets: ["local/B"], enabled: true }];

for (const retry of [false, true]) {
	const attempts = retry ? 3 : 1;
	for (const code of [429, 503] as const) {
		for (const tool of [false, true]) {
			test(`Pi ${code}, retry=${retry}, tool=${tool}: continue on B once, then restore A`, async () => {
				const failures = Array.from({ length: attempts }, () => code);
				const result = await run(fallback, tool ? ["tool", ...failures, "ok"] : [...failures, "ok"], { rules, retry });
				const { calls, contexts, retries, executions, raw, visible, last } = result;

				assert.deepEqual(calls, [...Array(attempts + Number(tool)).fill("A"), "B"]);
				assert.deepEqual(retries, retry ? [false] : []);
				assert.equal(executions, Number(tool));
				for (const messages of [raw, visible]) {
					assert.equal(messages.filter(m => m.role === "toolResult").length, Number(tool));
				}
				assert.equal(raw.filter(m => m.role === "assistant" && m.stopReason === "error").length, attempts);
				assert(!visible.some(m => m.role === "assistant" && m.stopReason === "error"));
				for (const context of contexts) {
					assert(!context.some(m => m.role === "assistant" && m.stopReason === "error"));
				}
				const continued = contexts.at(-1)!.filter(m => m.role !== "system");
				assert.deepEqual(continued.map(m => m.role), tool ? ["user", "assistant", "toolResult"] : ["user"]);
				assert.deepEqual(continued[0].content, [{ type: "text", text: "one request" }]);
				if (tool) {
					assert.partialDeepStrictEqual(continued[1], { content: [{ type: "toolCall", id: "once" }] });
					assert.partialDeepStrictEqual(continued[2], { toolCallId: "once", content: [{ text: "count=1" }] });
				}
				assert.partialDeepStrictEqual(last, { model: "B", stopReason: "stop", content: [{ text: "ok-B" }] });
			});
		}
	}

	test(`Pi retry=${retry}: partial output blocks fallback even if later attempts are empty`, async () => {
		const { calls, partial, last } = await run(fallback, retry ? ["partial", 429, 429] : ["partial"], { rules, retry });
		assert.equal(partial, true);
		assert.deepEqual(calls, Array(attempts).fill("A"));
		assert(last?.role === "assistant");
		assert.equal(last.stopReason, "error");
		assert.deepEqual(last.content, retry ? [] : [{ type: "text", text: "unfinished" }]);
	});

	test(`Pi retry=${retry}: abort during streaming stops the chain`, async () => {
		const { calls, last } = await run(fallback, ["abort"], { rules, retry });
		assert.deepEqual(calls, ["A"]);
		assert.partialDeepStrictEqual(last, { stopReason: "aborted" });
	});
}

test("Pi abort during native retry delay prevents both retry and fallback", async () => {
	const { calls, retries, raw, last } = await run(fallback, ["tool", 429], { rules, retry: true, abortBackoff: true });
	assert.deepEqual(calls, ["A", "A"]);
	assert.deepEqual(retries, [false]);
	assert.partialDeepStrictEqual(raw.at(-1), { stopReason: "error" });
	assert.equal(last?.role, "toolResult");
});

test("Pi native recovery needs no fallback", async () => {
	const { calls, retries, last } = await run(fallback, [503, "ok"], { rules, retry: true });
	assert.deepEqual(calls, ["A", "A"]);
	assert.deepEqual(retries, [true]);
	assert.partialDeepStrictEqual(last, { model: "A", stopReason: "stop" });
});

test("Pi preserves the native failure when no rule matches", async () => {
	const { calls, last } = await run(fallback, [429], { rules: [] });
	assert.deepEqual(calls, ["A"]);
	assert.partialDeepStrictEqual(last, { model: "A", stopReason: "error" });
});

test("Pi continues A → B → C and starts the next request on A", async () => {
	const { calls, last } = await run(fallback, [503, 429, "ok", "ok"], {
		rules: [{ ...rules[0], targets: ["local/B", "local/C"] }],
		secondPrompt: true,
	});
	assert.deepEqual(calls, ["A", "B", "C", "A"]);
	assert.partialDeepStrictEqual(last, { model: "C", content: [{ text: "ok-C" }] });
});

test("a provider rule falls back to another account of the same provider", async () => {
	const { calls, providers, last } = await run(fallback, [429, "ok"], {
		rules: [{ source: "local/*", targets: ["local-work/B"], enabled: true }],
		accounts: true,
	});
	assert.deepEqual(calls, ["A", "B"]);
	assert.deepEqual(providers, ["local", "local-work"]);
	assert.partialDeepStrictEqual(last, { provider: "local-work", model: "B", stopReason: "stop" });
});

test("Pi exhausts A's chain at B without following B's rule to C", async () => {
	const { calls, last } = await run(fallback, [429, 503], {
		rules: [...rules, { source: "local/B", targets: ["local/C"], enabled: true }],
	});
	assert.deepEqual(calls, ["A", "B"]);
	assert.partialDeepStrictEqual(last, { model: "B", stopReason: "error" });
});
