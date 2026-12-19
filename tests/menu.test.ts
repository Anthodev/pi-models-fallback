import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { readConfig, writeConfig } from "../src/config.ts";
import { configure } from "../src/menu.ts";
import { splitModel } from "../src/rules.ts";

function configFile(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "fallback-menu-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "models-fallback.json");
}

const registry = ["alpha/m1", "alpha/m2", "beta/b1", "beta/org/b2", "gamma/g1"];
type Reply = string | undefined | boolean | { input: string };

async function run(
	file: string, replies: Reply[], available = registry, current: string | null = "alpha/m1", virtual: string[] = [],
) {
	function model(key: string) {
		const [provider, id] = splitModel(key);
		return { provider, id, api: virtual.includes(key) ? "pi-virtual" : "openai-completions" };
	}
	const dialogs: { title: string; options: string[] }[] = [];
	const confirmations: string[] = [];
	const notices: string[] = [];
	const ctx = {
		model: current ? model(current) : undefined,
		modelRegistry: { getAvailable: () => available.map(model) },
		ui: {
			async select(title: string, options: string[]) {
				dialogs.push({ title, options });
				assert.ok(replies.length, `Unexpected menu: ${title}`);
				const reply = replies.shift();
				if (reply === undefined) return;
				assert.ok(typeof reply === "string" && options.includes(reply),
					`Missing choice: ${reply} in ${options.join(", ")}`);
				return reply;
			},
			async input() {
				const reply = replies.shift();
				assert.ok(typeof reply === "object");
				return reply.input;
			},
			async confirm(title: string, message: string) {
				confirmations.push(`${title}\n${message}`);
				const reply = replies.shift();
				assert.equal(typeof reply, "boolean");
				return reply;
			},
			notify(message: string) {
				notices.push(message);
			},
		},
	} as unknown as ExtensionCommandContext;
	await configure(ctx, file);
	assert.deepEqual(replies, []);
	return { dialogs, confirmations, notices };
}

const exact = "Current model · alpha/m1";
const wildcard = "Current provider · alpha/*";

test("saving requests consent for every other provider and writes only on acceptance", async t => {
	const file = configFile(t);
	const steps = [
		exact, "Add target", "beta", "beta/org/b2", "Add target", "gamma", "gamma/g1", "Save rule",
	];
	const { confirmations } = await run(file, [...steps, false]);
	assert.equal(confirmations.length, 1);
	assert.match(confirmations[0], /history/i);
	assert.match(confirmations[0], /context/i);
	assert.match(confirmations[0], /beta/);
	assert.match(confirmations[0], /gamma/);
	assert.equal(existsSync(file), false);

	await run(file, [...steps, true]);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["beta/org/b2", "gamma/g1"], enabled: true },
	]);
	const { dialogs } = await run(file, [undefined]);
	assert.match(dialogs[0].title, /alpha\/m1 → beta\/org\/b2 → gamma\/g1/);
	assert.ok(dialogs[0].options.includes("On · alpha/m1"));
});

test("same-provider wildcard needs no consent and Esc discards a new draft", async t => {
	const file = configFile(t);
	const steps = [wildcard, "Add target", "alpha", "alpha/m2"];
	await run(file, [...steps, undefined]);
	assert.equal(existsSync(file), false);
	await run(file, [...steps, "Save rule"]);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/*", targets: ["alpha/m2"], enabled: true },
	]);
});

test("edits preview priority and order; Cancel, Esc and refusal preserve saved rules", async t => {
	const file = configFile(t);
	const broad = { source: "alpha/*", targets: ["alpha/m2"], enabled: true };
	const specific = { source: "alpha/m1", targets: ["beta/b1", "gamma/g1", "beta/org/b2"], enabled: true };
	const config = { version: 1 as const, rules: [broad, specific] };
	writeConfig(file, config);

	const edits = [
		"On · alpha/m1", "2. gamma/g1", "Move up", "3. beta/org/b2", "Remove target",
	];
	const { dialogs } = await run(file, [...edits, "Cancel"]);
	assert.match(dialogs.at(-1)!.title, /alpha\/m1 → gamma\/g1 → beta\/b1$/);
	assert.deepEqual(readConfig(file), config);
	await run(file, [...edits, undefined]);
	assert.deepEqual(readConfig(file), config);
	await run(file, [...edits, "Save rule", false]);
	assert.deepEqual(readConfig(file), config);
	await run(file, [...edits, "Save rule", true]);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["gamma/g1", "beta/b1"] }]);

	const disabled = await run(file, [exact, "Disable rule", "Save rule", true]);
	assert.match(disabled.dialogs.at(-1)!.title, /alpha\/m1 → alpha\/m2$/);
	assert.equal(readConfig(file).rules[1].enabled, false);
	await run(file, ["Off · alpha/m1", "Enable rule", "1. gamma/g1", "Move down", "Save rule", true]);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["beta/b1", "gamma/g1"] }]);
});

test("removing the last target prevents an empty save; deletion requires confirmation", async t => {
	const file = configFile(t);
	const rule = { source: "alpha/*", targets: ["alpha/m2"], enabled: true };
	writeConfig(file, { version: 1, rules: [rule] });
	const { dialogs } = await run(file, [wildcard, "1. alpha/m2", "Remove target", undefined]);
	assert.ok(!dialogs.at(-1)!.options.includes("Save rule"));
	await run(file, [wildcard, "Delete rule", false]);
	assert.deepEqual(readConfig(file).rules, [rule]);
	await run(file, [wildcard, "Delete rule", true]);
	assert.deepEqual(readConfig(file).rules, []);
});

test("other sources support exact nested IDs, provider-wide rules and large registries", async t => {
	const file = configFile(t);
	const many = Array.from({ length: 60 }, (_, i) => `beta/series/${i}`);
	const available = [...registry, ...many];
	const { dialogs } = await run(file, [
		"Another source…", "beta", { input: "SERIES/42" }, "beta/series/42",
		"Add target", "beta", { input: "org" }, "beta/org/b2", "Save rule",
	], available, null);
	assert.ok(dialogs[2].options.includes("beta/series/42"));
	assert.ok(!dialogs[2].options.includes("beta/series/43"));
	await run(file, ["Another source…", "beta", "All models · beta/*", "Add target", "beta", "beta/b1", "Save rule"]);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "beta/series/42", targets: ["beta/org/b2"], enabled: true },
		{ source: "beta/*", targets: ["beta/b1"], enabled: true },
	]);
});

test("a virtual current model offers no shortcuts or fallback preview", async t => {
	const file = configFile(t);
	writeConfig(file, { version: 1, rules: [{ source: "alpha/*", targets: ["alpha/m2"], enabled: true }] });
	const { dialogs, notices } = await run(file, [undefined], registry, "alpha/route", ["alpha/route"]);
	assert.deepEqual(dialogs[0].options, ["Another source…", "On · alpha/*", "Close"]);
	assert.doesNotMatch(dialogs[0].title, /alpha\/m2/);
	assert.match(notices.join(" "), /virtual/i);
});

test("source and target pickers exclude virtual models and virtual-only providers", async t => {
	const file = configFile(t);
	const virtual = ["alpha/route", "router/auto"];
	const { dialogs } = await run(file, [
		"Another source…", "alpha", "alpha/m1", "Add target", "alpha", "alpha/m2", "Cancel",
	], ["alpha/m1", "alpha/m2", ...virtual], "alpha/m1", virtual);
	assert.deepEqual(dialogs[1].options, ["alpha"]);
	assert.deepEqual(dialogs[2].options, ["All models · alpha/*", "alpha/m1", "alpha/m2"]);
	assert.deepEqual(dialogs[4].options, ["alpha"]);
	assert.deepEqual(dialogs[5].options, ["alpha/m2"]);
});

test("pickers omit self, duplicates and wildcards, and report when no target is available", async t => {
	const file = configFile(t);
	const available = ["alpha/m1", "alpha/m2", "alpha/*", "alpha/m2"];
	const { dialogs, notices } = await run(file, [
		exact, "Add target", "alpha", "alpha/m2", "Add target", "Cancel",
	], available);
	assert.deepEqual(dialogs[3].options, ["alpha/m2"]);
	assert.match(notices.join(" "), /no .*models available/i);
	assert.equal(existsSync(file), false);
	const empty = await run(file, ["Another source…"], [], null);
	assert.match(empty.notices.join(" "), /no .*models available/i);
});

test("filter retries no matches and escaping the picker never saves a draft", async t => {
	const file = configFile(t);
	const many = Array.from({ length: 20 }, (_, i) => `provider-${i}/m`);
	const { notices } = await run(file, [
		exact, "Add target", { input: "missing" }, { input: "provider-10" }, undefined, "Cancel",
	], many);
	assert.match(notices.join(" "), /no matches/i);
	assert.equal(existsSync(file), false);
});

test("configuration errors propagate to the command handler", async t => {
	const file = configFile(t);
	writeFileSync(file, "{");
	await assert.rejects(run(file, []), /invalid fallback configuration/i);
});
