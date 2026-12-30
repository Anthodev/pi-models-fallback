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
type Dialog = { title: string; options: string[]; lines: string[] };
type FakeScreen = {
	title: string;
	caption?: string;
	rows: { id: string; label: string; value?: string }[];
	selectedIndex: number;
	render(width: number): readonly string[];
	handleInput(data: string): void;
	dispose(): void;
};

function findRow(rows: FakeScreen["rows"], reply: string) {
	const predicates = [
		(row: FakeScreen["rows"][number]) => row.id === reply,
		(row: FakeScreen["rows"][number]) => row.label === reply,
		(row: FakeScreen["rows"][number]) => row.value !== undefined && `${row.label} · ${row.value}` === reply,
		(row: FakeScreen["rows"][number]) => row.value !== undefined && `${row.label} ${row.value}`.includes(reply),
		(row: FakeScreen["rows"][number]) => row.label.includes(reply),
	];
	for (const predicate of predicates) {
		const index = rows.findIndex(predicate);
		if (index >= 0) return index;
	}
	return -1;
}

async function run(
	file: string, replies: Reply[], available = registry, current: string | null = "alpha/m1", virtual: string[] = [],
) {
	function model(key: string) {
		const [provider, id] = splitModel(key);
		return { provider, id, api: virtual.includes(key) ? "pi-virtual" : "openai-completions" };
	}
	const dialogs: Dialog[] = [];
	const confirmations: string[] = [];
	const notices: string[] = [];
	const tui = { terminal: { rows: 24 }, requestRender() {} };
	const theme = { fg: (_color: string, text: string) => text };
	const keybindings = { getKeys: () => [], getDefinition: () => undefined };
	const ctx = {
		mode: "tui",
		hasUI: true,
		model: current ? model(current) : undefined,
		modelRegistry: { getAvailable: () => available.map(model) },
		ui: {
			async select(title: string, options: string[]) {
				dialogs.push({ title, options, lines: [title, ...options] });
				assert.ok(replies.length, `Unexpected menu: ${title}`);
				const reply = replies.shift();
				if (reply === undefined) return;
				assert.ok(typeof reply === "string" && options.includes(reply),
					`Missing choice: ${reply} in ${options.join(", ")}`);
				return reply;
			},
			async custom(factory: (t: unknown, th: unknown, kb: unknown, done: (value: Reply) => void) => FakeScreen) {
				let result: Reply;
				let finished = false;
				const component = await factory(tui, theme, keybindings, value => {
					result = value;
					finished = true;
				});
				dialogs.push({
					title: [component.title, component.caption].filter(Boolean).join("\n"),
					options: component.rows.map(row => row.label),
					lines: [...component.render(80)],
				});
				assert.ok(replies.length, `Unexpected screen: ${component.title}`);
				const reply = replies.shift();
				if (reply === undefined) {
					component.handleInput("\x1b");
				} else {
					assert.ok(typeof reply === "string", `Unexpected reply at screen: ${component.title}`);
					const index = findRow(component.rows, reply);
					assert.ok(index >= 0,
						`Missing choice: ${reply} in ${component.rows.map(row => row.label).join(", ")}`);
					const steps = (index - component.selectedIndex + component.rows.length) % component.rows.length;
					for (let step = 0; step < steps; step++) component.handleInput("\x1b[B");
					component.handleInput("\r");
				}
				assert.ok(finished, `Screen did not finish: ${component.title}`);
				component.dispose();
				return result!;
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
const lastEditor = (dialogs: Dialog[]) =>
	dialogs.filter(dialog => dialog.title.startsWith("Fallback rule")).at(-1)!;

test("selecting a cross-provider target saves it at once, after consent for that provider", async t => {
	const file = configFile(t);
	const { confirmations, notices } = await run(file, [
		exact, "Add target", "beta", "beta/org/b2", true,
		"Add target", "gamma", "gamma/g1", true, undefined, undefined,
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
	assert.ok(dialogs[0].options.includes("Saved rules"));
	assert.match(dialogs[0].lines.join("\n"), /1 rule · 1 on/);
	const saved = await run(file, ["Saved rules", undefined, undefined]);
	assert.match(saved.dialogs[1].lines.join("\n"), /On · 2 targets/);
});

test("declining or escaping cross-provider consent does not add the target", async t => {
	const file = configFile(t);
	const refused = await run(file, [exact, "Add target", "beta", "beta/b1", false, "Back", undefined]);
	assert.equal(existsSync(file), false);
	assert.ok(!lastEditor(refused.dialogs).options.some(option => option.includes("beta/b1")));
	assert.ok(!lastEditor(refused.dialogs).options.includes("Save rule"));

	const escaped = await run(file, [exact, "Add target", "beta", "beta/b1", undefined, undefined, undefined]);
	assert.equal(existsSync(file), false);
	assert.match(escaped.confirmations[0], /beta/);
});

test("multiple additions save each target without re-asking for saved providers", async t => {
	const file = configFile(t);
	const { confirmations, notices } = await run(file, [
		exact, "Add target", "beta", "beta/b1", true,
		"Add target", "beta", "beta/org/b2",
		"Add target", "alpha", "alpha/m2", "Back", undefined,
	]);
	assert.equal(confirmations.length, 1);
	assert.match(notices.join(" "), /Esc/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["beta/b1", "beta/org/b2", "alpha/m2"], enabled: true },
	]);
});

test("a same-provider target saves on selection, with no consent and no Save step", async t => {
	const file = configFile(t);
	await run(file, [exact, undefined, undefined]);
	assert.equal(existsSync(file), false);

	const { confirmations, notices } = await run(file, [
		wildcard, "Add target", "alpha", "alpha/m2", undefined, undefined,
	]);
	assert.equal(confirmations.length, 0);
	assert.match(notices.join(" "), /saved/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/*", targets: ["alpha/m2"], enabled: true },
	]);
	const { dialogs } = await run(file, [undefined]);
	assert.match(dialogs[0].title, /alpha\/m1 → alpha\/m2/);
});

test("reorder, toggle and removal stay in draft until Save rule; Back and Esc discard them", async t => {
	const file = configFile(t);
	const broad = { source: "alpha/*", targets: ["alpha/m2"], enabled: true };
	const specific = { source: "alpha/m1", targets: ["beta/b1", "gamma/g1", "beta/org/b2"], enabled: true };
	const config = { version: 1 as const, rules: [broad, specific] };
	writeConfig(file, config);

	const edits = [
		"Saved rules", "alpha/m1", "2. gamma/g1", "Move up", "3. beta/org/b2", "Remove target",
	];
	const { dialogs } = await run(file, [...edits, "Back", undefined, undefined]);
	assert.match(lastEditor(dialogs).title, /alpha\/m1 → gamma\/g1 → beta\/b1/);
	assert.deepEqual(readConfig(file), config);
	await run(file, [...edits, undefined, undefined, undefined]);
	assert.deepEqual(readConfig(file), config);

	const saved = await run(file, [...edits, "Save rule", undefined, undefined, undefined]);
	assert.equal(saved.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["gamma/g1", "beta/b1"] }]);

	const disabled = await run(file, [exact, "Disable rule", "Save rule", undefined, undefined]);
	assert.match(lastEditor(disabled.dialogs).title, /alpha\/m1 → alpha\/m2/);
	assert.equal(readConfig(file).rules[1].enabled, false);
	const toggledBack = await run(file,
		["Saved rules", "alpha/m1", "Enable rule", "1. gamma/g1", "Move down", "Save rule", undefined, undefined, undefined]);
	assert.equal(toggledBack.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [broad, { ...specific, targets: ["beta/b1", "gamma/g1"] }]);
});

test("adding a target while changes are pending asks to save or discard them first", async t => {
	const file = configFile(t);
	const specific = { source: "alpha/m1", targets: ["beta/b1", "gamma/g1", "beta/org/b2"], enabled: true };
	const config = { version: 1 as const, rules: [specific] };
	const edits = ["Saved rules", "alpha/m1", "2. gamma/g1", "Move up", "3. beta/org/b2", "Remove target"];
	const addIntra = ["Add target", "alpha", "alpha/m2"];

	writeConfig(file, config);
	const cancelled = await run(file, [...edits, ...addIntra, "Cancel", "Back", undefined, undefined]);
	assert.deepEqual(
		cancelled.dialogs.find(dialog => dialog.title.startsWith("Unsaved changes"))!.options,
		["Save changes", "Discard changes", "Cancel"],
	);
	assert.deepEqual(readConfig(file), config);

	writeConfig(file, config);
	const discarded = await run(file, [...edits, ...addIntra, "Discard changes", undefined, undefined, undefined]);
	assert.equal(discarded.confirmations.length, 0);
	assert.deepEqual(readConfig(file).rules, [
		{ ...specific, targets: ["beta/b1", "gamma/g1", "beta/org/b2", "alpha/m2"] },
	]);

	writeConfig(file, config);
	await run(file, [...edits, ...addIntra, "Save changes", undefined, undefined, undefined]);
	assert.deepEqual(readConfig(file).rules, [
		{ ...specific, targets: ["gamma/g1", "beta/b1", "alpha/m2"] },
	]);
});

test("removing the last target prevents an empty save; deletion requires confirmation", async t => {
	const file = configFile(t);
	const rule = { source: "alpha/*", targets: ["alpha/m2"], enabled: true };
	writeConfig(file, { version: 1, rules: [rule] });
	const { dialogs } = await run(file, [wildcard, "1. alpha/m2", "Remove target", undefined, undefined]);
	assert.ok(!lastEditor(dialogs).options.includes("Save rule"));
	assert.deepEqual(readConfig(file).rules, [rule]);
	const restored = await run(file, [
		wildcard, "1. alpha/m2", "Remove target", "Add target", "alpha", "alpha/m1", "Discard changes", undefined, undefined,
	]);
	assert.deepEqual(
		restored.dialogs.find(dialog => dialog.title.startsWith("Unsaved changes"))!.options,
		["Discard changes", "Cancel"],
	);
	assert.deepEqual(readConfig(file).rules, [{ ...rule, targets: ["alpha/m2", "alpha/m1"] }]);
	await run(file, [wildcard, "Delete rule", false, undefined, undefined]);
	assert.deepEqual(readConfig(file).rules, [{ ...rule, targets: ["alpha/m2", "alpha/m1"] }]);
	await run(file, [wildcard, "Delete rule", true, undefined]);
	assert.deepEqual(readConfig(file).rules, []);
});

test("other sources support exact nested IDs, provider-wide rules and large registries", async t => {
	const file = configFile(t);
	const many = Array.from({ length: 60 }, (_, i) => `beta/series/${i}`);
	const available = [...registry, ...many];
	const { dialogs } = await run(file, [
		"Another source…", "beta", { input: "SERIES/42" }, "beta/series/42",
		"Add target", "beta", { input: "org" }, "beta/org/b2", undefined, undefined,
	], available, null);
	assert.ok(dialogs[2].options.includes("beta/series/42"));
	assert.ok(!dialogs[2].options.includes("beta/series/43"));
	await run(file, ["Another source…", "beta", "All models · beta/*", "Add target", "beta", "beta/b1", undefined, undefined]);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "beta/series/42", targets: ["beta/org/b2"], enabled: true },
		{ source: "beta/*", targets: ["beta/b1"], enabled: true },
	]);
});

test("a virtual current model offers no shortcuts or fallback preview", async t => {
	const file = configFile(t);
	writeConfig(file, { version: 1, rules: [{ source: "alpha/*", targets: ["alpha/m2"], enabled: true }] });
	const { dialogs, notices } = await run(file, [undefined], registry, "alpha/route", ["alpha/route"]);
	assert.deepEqual(dialogs[0].options, ["Another source…", "Saved rules"]);
	assert.doesNotMatch(dialogs[0].title, /alpha\/m2/);
	assert.doesNotMatch(dialogs[0].lines.join("\n"), /alpha\/m2/);
	assert.match(notices.join(" "), /virtual/i);
});

test("source and target pickers exclude virtual models and virtual-only providers", async t => {
	const file = configFile(t);
	const virtual = ["alpha/route", "router/auto"];
	const { dialogs } = await run(file, [
		"Another source…", "alpha", "alpha/m1", "Add target", "alpha", "alpha/m2", "Back", undefined,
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
		exact, "Add target", "alpha", "alpha/m2", "Add target", "Back", undefined,
	], available);
	assert.deepEqual(dialogs[3].options, ["alpha/m2"]);
	assert.match(notices.join(" "), /no .*models available/i);
	assert.deepEqual(readConfig(file).rules, [
		{ source: "alpha/m1", targets: ["alpha/m2"], enabled: true },
	]);
	const empty = await run(file, ["Another source…", undefined], [], null);
	assert.match(empty.notices.join(" "), /no .*models available/i);
});

test("filter retries no matches and escaping the picker never saves a draft", async t => {
	const file = configFile(t);
	const many = Array.from({ length: 20 }, (_, i) => `provider-${i}/m`);
	const { notices } = await run(file, [
		exact, "Add target", { input: "missing" }, { input: "provider-10" }, undefined, "Back", undefined,
	], many);
	assert.match(notices.join(" "), /no matches/i);
	assert.equal(existsSync(file), false);
});

test("returning re-reads the config, so a cancelled draft is never resurrected or saved later", async t => {
	const file = configFile(t);
	const specific = { source: "alpha/m1", targets: ["beta/b1", "gamma/g1"], enabled: true };
	const config = { version: 1 as const, rules: [specific] };
	writeConfig(file, config);

	const cancelled = await run(file, [
		"Saved rules", "alpha/m1", "1. beta/b1", "Move down", undefined, undefined, undefined,
	]);
	const savedAgain = cancelled.dialogs.filter(dialog => dialog.title.startsWith("Saved rules")).at(-1)!;
	assert.match(savedAgain.lines.join("\n"), /→ alpha\/m1/);
	assert.deepEqual(readConfig(file), config);

	const reopened = await run(file, ["Saved rules", "alpha/m1", undefined, undefined, undefined]);
	assert.match(lastEditor(reopened.dialogs).title, /Current: alpha\/m1 → beta\/b1 → gamma\/g1/);
	assert.deepEqual(readConfig(file), config);
});

test("configuration errors propagate to the command handler", async t => {
	const file = configFile(t);
	writeFileSync(file, "{");
	await assert.rejects(run(file, []), /invalid fallback configuration/i);
});
