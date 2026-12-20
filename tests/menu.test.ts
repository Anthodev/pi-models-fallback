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
	bases: Record<string, string> = {},
) {
	function model(key: string) {
		const [provider, id] = splitModel(key);
		return {
			provider, id, api: virtual.includes(key) ? "pi-virtual" : "openai-completions",
			baseUrl: bases[provider] ?? `https://${provider}.invalid/v1`,
		};
	}
	const dialogs: { title: string; options: string[] }[] = [];
	const confirmations: string[] = [];
	const notices: string[] = [];
	const ctx = {
		model: current ? model(current) : undefined,
		modelRegistry: {
			getAvailable: () => available.map(model),
			getAll: () => available.map(model),
		},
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
				// undefined simulates Esc at the consent prompt: nothing is added.
				assert.ok(typeof reply === "boolean" || reply === undefined);
				return reply === true;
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

test("selecting a cross-provider target saves it at once, after consent for that provider", async t => {
	const file = configFile(t);
	const { confirmations, notices } = await run(file, [
		exact, "Add target", "beta", "beta/org/b2", true,
		"Add target", "gamma", "gamma/g1", true, undefined,
	]);
	assert.equal(confirmations.length, 2);
	assert.match(confirmations[0], /history/i);
	assert.match(confirmations[0], /context/i);
	assert.match(confirmations[0], /beta/);
	assert.doesNotMatch(confirmations[0], /gamma/);
	assert.match(confirmations[1], /gamma/);
	assert.match(notices.join(" "), /saved/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["beta/org/b2", "gamma/g1"], enabled: true },
	]);
	const { dialogs } = await run(file, [undefined]);
	assert.match(dialogs[0].title, /alpha\/m1 → beta\/org\/b2 → gamma\/g1/);
	assert.ok(dialogs[0].options.includes("On · alpha/m1"));
});

test("a target on another account of the same provider needs no consent", async t => {
	const file = configFile(t);
	const available = ["alpha/m1", "alpha-work/m2", "beta/b1"];
	const bases = { alpha: "https://alpha.invalid/v1", "alpha-work": "https://alpha.invalid/v1" };
	const { confirmations, notices } = await run(file, [
		exact, "Add target", "alpha-work", "alpha-work/m2", undefined,
	], available, "alpha/m1", [], bases);
	assert.deepEqual(confirmations, []);
	assert.match(notices.join(" "), /saved/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["alpha-work/m2"], enabled: true },
	]);
});

test("consent asks once per provider family, not once per account", async t => {
	const file = configFile(t);
	const available = ["alpha/m1", "beta/b1", "beta-work/m2"];
	const bases = { beta: "https://beta.invalid/v1", "beta-work": "https://beta.invalid/v1" };
	const { confirmations } = await run(file, [
		exact, "Add target", "beta", "beta/b1", true,
		"Add target", "beta-work", "beta-work/m2", undefined,
	], available, "alpha/m1", [], bases);
	assert.equal(confirmations.length, 1);
	assert.match(confirmations[0], /beta/);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["beta/b1", "beta-work/m2"], enabled: true },
	]);
});

test("a provider rule previews targets for a model on another account", async t => {
	const file = configFile(t);
	writeFileSync(file, JSON.stringify({
		version: 1, rules: [{ source: "alpha/*", targets: ["beta/b1"], enabled: true }],
	}));
	const available = ["alpha/m1", "alpha-work/m2", "beta/b1"];
	const bases = { alpha: "https://alpha.invalid/v1", "alpha-work": "https://alpha.invalid/v1" };
	const { dialogs } = await run(file, [undefined], available, "alpha-work/m2", [], bases);
	assert.match(dialogs[0].title, /alpha-work\/m2 → beta\/b1/);
});

test("declining or escaping cross-provider consent does not add the target", async t => {
	const file = configFile(t);
	const refused = await run(file, [exact, "Add target", "beta", "beta/b1", false, "Cancel"]);
	assert.equal(existsSync(file), false);
	assert.ok(!refused.dialogs.at(-1)!.options.some(option => option.includes("beta/b1")));
	assert.ok(!refused.dialogs.at(-1)!.options.includes("Save rule"));

	const escaped = await run(file, [exact, "Add target", "beta", "beta/b1", undefined, undefined]);
	assert.equal(existsSync(file), false);
	assert.match(escaped.confirmations[0], /beta/);
});

test("multiple additions save each target without re-asking for saved providers", async t => {
	const file = configFile(t);
	const { confirmations, notices } = await run(file, [
		exact, "Add target", "beta", "beta/b1", true,
		"Add target", "beta", "beta/org/b2",
		"Add target", "alpha", "alpha/m2", "Cancel",
	]);
	assert.equal(confirmations.length, 1);
	assert.match(notices.join(" "), /Esc/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["beta/b1", "beta/org/b2", "alpha/m2"], enabled: true },
	]);
});

test("a same-provider target saves on selection, with no consent and no Save step", async t => {
	const file = configFile(t);
	await run(file, [exact, undefined]);
	assert.equal(existsSync(file), false);

	const { confirmations, notices } = await run(file, [
		wildcard, "Add target", "alpha", "alpha/m2", undefined,
	]);
	assert.equal(confirmations.length, 0);
	assert.match(notices.join(" "), /saved/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/*", targets: ["alpha/m2"], enabled: true },
	]);
	const { dialogs } = await run(file, [undefined]);
	assert.match(dialogs[0].title, /alpha\/m1 → alpha\/m2/);
});

test("reorder, toggle and removal stay in draft until Save rule; Cancel and Esc discard them", async t => {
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

	const saved = await run(file, [...edits, "Save rule", undefined]);
	assert.equal(saved.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["gamma/g1", "beta/b1"] }]);

	const disabled = await run(file, [exact, "Disable rule", "Save rule", undefined]);
	assert.match(disabled.dialogs.at(-1)!.title, /alpha\/m1 → alpha\/m2$/);
	assert.equal(readConfig(file).rules[1].enabled, false);
	const toggledBack = await run(file, ["Off · alpha/m1", "Enable rule", "1. gamma/g1", "Move down", "Save rule", undefined]);
	assert.equal(toggledBack.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["beta/b1", "gamma/g1"] }]);
});

test("adding a target while changes are pending asks to save or discard them first", async t => {
	const file = configFile(t);
	const specific = { source: "alpha/m1", targets: ["beta/b1", "gamma/g1", "beta/org/b2"], enabled: true };
	const config = { version: 1 as const, rules: [specific] };
	const edits = [exact, "2. gamma/g1", "Move up", "3. beta/org/b2", "Remove target"];
	const addIntra = ["Add target", "alpha", "alpha/m2"];

	writeConfig(file, config);
	const cancelled = await run(file, [...edits, ...addIntra, "Cancel", "Cancel"]);
	assert.deepEqual(cancelled.dialogs.at(-2)!.options, ["Save changes", "Discard changes", "Cancel"]);
	assert.deepEqual(readConfig(file), config);

	writeConfig(file, config);
	const discarded = await run(file, [...edits, ...addIntra, "Discard changes", undefined]);
	assert.equal(discarded.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [
		{ ...specific, targets: ["beta/b1", "gamma/g1", "beta/org/b2", "alpha/m2"] },
	]);

	writeConfig(file, config);
	await run(file, [...edits, ...addIntra, "Save changes", undefined]);
	assert.deepEqual(readConfig(file).rules, [
		{ ...specific, targets: ["gamma/g1", "beta/b1", "alpha/m2"] },
	]);
});

test("removing the last target prevents an empty save; deletion requires confirmation", async t => {
	const file = configFile(t);
	const rule = { source: "alpha/*", targets: ["alpha/m2"], enabled: true };
	writeConfig(file, { version: 1, rules: [rule] });
	const { dialogs } = await run(file, [wildcard, "1. alpha/m2", "Remove target", undefined]);
	assert.ok(!dialogs.at(-1)!.options.includes("Save rule"));
	assert.deepEqual(readConfig(file).rules, [rule]);
	const restored = await run(file, [
		wildcard, "1. alpha/m2", "Remove target", "Add target", "alpha", "alpha/m1", "Discard changes", undefined,
	]);
	assert.deepEqual(restored.dialogs.at(-2)!.options, ["Discard changes", "Cancel"]);
	assert.deepEqual(readConfig(file).rules, [{ ...rule, targets: ["alpha/m2", "alpha/m1"] }]);
	await run(file, [wildcard, "Delete rule", false]);
	assert.deepEqual(readConfig(file).rules, [{ ...rule, targets: ["alpha/m2", "alpha/m1"] }]);
	await run(file, [wildcard, "Delete rule", true]);
	assert.deepEqual(readConfig(file).rules, []);
});

test("other sources support exact nested IDs, provider-wide rules and large registries", async t => {
	const file = configFile(t);
	const many = Array.from({ length: 60 }, (_, i) => `beta/series/${i}`);
	const available = [...registry, ...many];
	const { dialogs } = await run(file, [
		"Another source…", "beta", { input: "SERIES/42" }, "beta/series/42",
		"Add target", "beta", { input: "org" }, "beta/org/b2", undefined,
	], available, null);
	assert.ok(dialogs[2].options.includes("beta/series/42"));
	assert.ok(!dialogs[2].options.includes("beta/series/43"));
	await run(file, ["Another source…", "beta", "All models · beta/*", "Add target", "beta", "beta/b1", undefined]);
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
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["alpha/m2"], enabled: true },
	]);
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
