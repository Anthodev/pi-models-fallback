import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createMenuScreen, showMenu, type MenuResult } from "../src/menu-tui.ts";

const theme = {
	fg(_color: string, text: string) {
		assert.equal(this, theme, "Pi's Theme.fg requires its receiver");
		return text;
	},
} as never;
const tui = { terminal: { rows: 24 }, requestRender() {} } as never;
const keys = { getKeys: () => [], getDefinition: () => undefined } as never;

function screen(rows: Parameters<typeof createMenuScreen>[0]["rows"], extra = {}, terminalRows = 24) {
	let result: MenuResult | undefined | "pending" = "pending";
	const sizedTui = terminalRows === 24 ? tui : { terminal: { rows: terminalRows }, requestRender() {} } as never;
	const component = createMenuScreen(
		{ title: "Model fallbacks", rows, cancelLabel: "Close", ...extra },
		sizedTui, theme, keys,
		(value: MenuResult | undefined) => { result = value; },
	);
	return { component, result: () => result };
}

const homeRows = [
	{ id: "model", label: "Current model", value: "alpha/m1", description: "alpha/m1 → beta/b1" },
	{ id: "provider", label: "Current provider", value: "alpha/*", description: "No saved rule for this provider yet" },
	{ id: "another", label: "Another source…", value: "›", description: "Pick a provider, then a model or provider/*" },
	{ id: "saved", label: "Saved rules", value: "2 rules · 1 on", description: "On alpha/* · Off beta/b1" },
];

test("home is a short numbered list with direct digit shortcuts and preserved selection", () => {
	const { component, result } = screen(homeRows, { digitShortcuts: true, initialIndex: 2 });
	assert.equal(component.selectedIndex, 2);
	const lines = component.render(80).join("\n");
	assert.match(lines, /1\. Current model/);
	assert.match(lines, /alpha\/m1/);
	assert.match(lines, /Saved rules/);
	assert.match(lines, /2 rules · 1 on/);
	component.handleInput("4");
	assert.deepEqual(result(), { id: "saved", index: 3 });
});

test("arrows wrap, Enter and Space select, and keys past the list are ignored", () => {
	const up = screen(homeRows);
	up.component.handleInput("\x1b[A");
	assert.equal(up.component.selectedIndex, 3);
	up.component.handleInput("\x1b[B");
	assert.equal(up.component.selectedIndex, 0);
	up.component.handleInput("9");
	assert.equal(up.result(), "pending");
	up.component.handleInput("\r");
	assert.deepEqual(up.result(), { id: "model", index: 0 });

	const space = screen(homeRows);
	space.component.handleInput(" ");
	assert.deepEqual(space.result(), { id: "model", index: 0 });
});

test("Escape cancels this level; the caller decides whether that closes or goes back", () => {
	const { component, result } = screen(homeRows, { cancelLabel: "Back" });
	assert.match(component.render(80).join("\n"), /Esc Back/);
	component.handleInput("\x1b");
	assert.equal(result(), undefined);
	assert.doesNotMatch(component.render(80).join("\n"), /Jump/);
});

test("contextual help differs between home (digits, Close) and a sub-screen (Back)", () => {
	const home = screen(homeRows, { digitShortcuts: true });
	const homeText = home.component.render(80).join("\n");
	assert.match(homeText, /Enter Open/);
	assert.match(homeText, /1-4 Jump/);
	assert.match(homeText, /Esc Close/);
});

test("preview, values and the selected description stay readable at narrow widths", () => {
	const { component } = screen(homeRows, {
		digitShortcuts: true,
		caption: "Current: alpha/m1 → beta/org/b2 → gamma/g1",
	});
	for (const width of [24, 16]) {
		const lines = component.render(width);
		assert.ok(lines.every((line: string) => visibleWidth(line) <= width), `width ${width}: ${lines.join("\n")}`);
		const text = lines.join("\n");
		assert.match(text, /alpha\/m1/);
		assert.match(text, /beta\/org\/b2|beta/);
	}
	const narrow = component.render(24).join("\n");
	assert.match(narrow, /Current model:\s*\n? ?alpha\/m1/);
	assert.match(narrow, /beta\/b1/);
	assert.match(narrow, /Jump|Esc/);
});

test("long lists scroll to the preserved selection and PageDown jumps a page", () => {
	const rows = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, label: `Rule ${i}`, value: "On" }));
	const { component } = screen(rows, { initialIndex: 19 });
	const lines = component.render(40);
	assert.ok(lines.length <= 24);
	assert.match(lines.join("\n"), /Rule 19/);
	assert.match(lines.join("\n"), /20\/20|PgUp\/PgDn/);

	const paged = screen(rows);
	paged.component.render(40);
	paged.component.handleInput("\x1b[6~");
	assert.ok(paged.component.selectedIndex > 0);
	assert.match(paged.component.render(40).join("\n"), new RegExp(`Rule ${paged.component.selectedIndex}`));
});

const hugeChain = "Current: alpha/m1 → beta/org/b2 → gamma/g1 → delta/d4 → epsilon/e5 → zeta/z6 → eta/h7";

test("40x14 home with a huge chain keeps every entry, the selection and Esc, without scrolling", () => {
	const { component } = screen(homeRows, { digitShortcuts: true, caption: hugeChain }, 14);
	const lines = component.render(40);
	assert.ok(lines.length <= 14, lines.join("\n"));
	assert.ok(lines.every((line: string) => visibleWidth(line) <= 40));
	const text = lines.join("\n");
	for (const label of ["Current model", "Current provider", "Another source", "Saved rules"])
		assert.match(text, new RegExp(label));
	assert.match(text, /→ 1\. Current model/);
	assert.match(text, /Current: alpha\/m1/);
	assert.match(text, /Esc Close/);
	assert.doesNotMatch(text, /\(1\/4\)/);
});

test("40x14 editor with a huge chain caps the caption but keeps draft state, rows and Esc", () => {
	const rows = [
		{ id: "add", label: "Add target", value: "Auto-saves", description: "Asks what to do with unsaved changes first, then saves the new target immediately." },
		{ id: "save", label: "Save rule", value: "Draft", description: "Save pending changes (order, On/Off, removals)." },
		{ id: "toggle", label: "Disable rule", value: "On", description: "Draft change — not part of the saved rule until Save rule." },
		{ id: "t1", label: "1. gamma/g1", value: "Draft", description: "Target 1 of 4 · Enter to move or remove it" },
		{ id: "t2", label: "2. beta/b1", value: "Draft", description: "Target 2 of 4 · Enter to move or remove it" },
		{ id: "t3", label: "3. delta/d4", value: "Draft", description: "Target 3 of 4" },
		{ id: "t4", label: "4. epsilon/e5", value: "Draft", description: "Target 4 of 4" },
		{ id: "del", label: "Delete rule", value: "Saved rule", description: "Removes the saved rule after confirmation." },
		{ id: "back", label: "Back", value: "›", description: "Discard unsaved draft changes and return." },
	];
	const caption = `alpha/m1 · On · Unsaved draft\n${hugeChain}`;
	const { component } = screen(rows, { title: "Fallback rule", caption, cancelLabel: "Back", initialIndex: 3 }, 14);
	const lines = component.render(40);
	assert.ok(lines.length <= 14, lines.join("\n"));
	assert.ok(lines.every((line: string) => visibleWidth(line) <= 40));
	const text = lines.join("\n");
	for (const label of ["Add target", "Save rule", "Disable rule", "1. gamma/g1"])
		assert.match(text, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.match(text, /→ 1\. gamma\/g1/);
	assert.match(text, /Unsaved draft/);
	assert.match(text, /Esc Back/);
	assert.match(text, /…/);
	assert.match(text, /Target 1 of 4 · Enter to move or/);
	assert.match(text, /remove it/);

	const last = screen(rows, { title: "Fallback rule", caption, cancelLabel: "Back", initialIndex: rows.length - 1 }, 14);
	const lastText = last.component.render(40).join("\n");
	assert.match(lastText, /→ Back/);
	assert.match(lastText, /Discard unsaved draft changes/);
	assert.match(lastText, /Esc Back/);
});

test("the Esc hint survives even at very narrow widths", () => {
	const { component } = screen(homeRows, { digitShortcuts: true });
	assert.match(component.render(16).join("\n"), /Esc Close/);
});

test("repeated renders stay identical across width and selection round-trips", () => {
	const { component } = screen(homeRows, {
		digitShortcuts: true,
		caption: "Current: alpha/m1 → beta/org/b2 → gamma/g1 → delta/d4",
	});
	const wide = component.render(80);
	component.render(24);
	component.render(16);
	assert.deepEqual(component.render(80), wide);

	component.handleInput("\x1b[B");
	const providerText = component.render(80).join("\n");
	assert.match(providerText, /No saved rule for this provider yet/);
	assert.doesNotMatch(providerText, /alpha\/m1 → beta\/b1/);

	component.handleInput("\x1b[A");
	assert.deepEqual(component.render(80), wide);
});

test("renders stay correct after the bounded wrap caches evict old widths", () => {
	const { component } = screen(homeRows, { digitShortcuts: true, caption: hugeChain });
	const first = component.render(80);
	for (const width of [24, 16, 40, 33, 19, 57]) {
		const lines = component.render(width);
		assert.ok(lines.every((line: string) => visibleWidth(line) <= width), `width ${width}`);
	}
	assert.deepEqual(component.render(80), first);
});

test("theme styling is applied fresh every render, never served from the caches", () => {
	let mutedPrefix = "M:";
	const styledTheme = {
		fg(color: string, text: string) {
			assert.equal(this, styledTheme, "Pi's Theme.fg requires its receiver");
			return color === "muted" ? `${mutedPrefix}${text}` : text;
		},
	} as never;
	const component = createMenuScreen(
		{ title: "Model fallbacks", rows: homeRows, caption: "Current: alpha/m1", cancelLabel: "Close" },
		tui, styledTheme, keys, () => {},
	);
	assert.match(component.render(80).join("\n"), /M:/);
	mutedPrefix = "X:";
	const second = component.render(80).join("\n");
	assert.match(second, /X:/);
	assert.doesNotMatch(second, /M:/);
});

test("invalidate() drops the caches so mutated rows render again", () => {
	const rows = homeRows.map(row => ({ ...row }));
	const { component } = screen(rows, { digitShortcuts: true });
	assert.match(component.render(80).join("\n"), /alpha\/m1 → beta\/b1/);
	rows[0]!.description = "Mutated description after invalidate";
	assert.doesNotMatch(component.render(80).join("\n"), /Mutated description after invalidate/);
	component.invalidate();
	assert.match(component.render(80).join("\n"), /Mutated description after invalidate/);
});

test("a temporary blur from another dialog neither finishes nor discards the screen; refocus resumes input", async () => {
	const { component, result } = screen(homeRows);
	component.focused = false;
	component.handleInput("\r");
	component.handleInput("\x1b");
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(result(), "pending");
	component.focused = true;
	component.handleInput("\r");
	assert.deepEqual(result(), { id: "model", index: 0 });
});

test("a no-op ui.custom (RPC) is bypassed when custom is disabled, using the native selector", async () => {
	let factoryCalls = 0;
	const ui = {
		select: async (_title: string, options: string[]) => options[2],
		custom: async () => { factoryCalls++; return undefined; },
	} as never;
	const result = await showMenu(ui, {
		title: "Model fallbacks",
		rows: homeRows,
		cancelLabel: "Close",
		digitShortcuts: true,
	}, { custom: false });
	assert.equal(factoryCalls, 0);
	assert.deepEqual(result, { id: "another", index: 2 });
});

test("showMenu falls back to the native selector when ui.custom is unavailable", async () => {
	const ui = {
		select: async (_title: string, options: string[]) => options[1],
		custom: undefined,
	} as never;
	const result = await showMenu(ui, {
		title: "Saved rules",
		rows: [{ id: "a", label: "alpha/m1", value: "On · 1 target" }, { id: "b", label: "beta/b1" }],
		cancelLabel: "Back",
	});
	assert.deepEqual(result, { id: "b", index: 1 });
});

test("showMenu drives ui.custom inline in the editor slot, without an overlay", async () => {
	let seenOptions: unknown = "not called";
	const ui = {
		select: async () => undefined,
		custom: async (factory: never, options?: { overlay?: boolean; overlayOptions?: unknown }) => {
			seenOptions = options;
			let result: MenuResult | undefined;
			const component = (factory as (t: never, th: never, k: never, d: (v: MenuResult | undefined) => void) => { handleInput(data: string): void })(
				tui, theme, keys, (value: MenuResult | undefined) => { result = value; },
			);
			component.handleInput("\x1b[B");
			component.handleInput("\r");
			return result;
		},
	} as never;
	const result = await showMenu(ui, {
		title: "Model fallbacks",
		rows: homeRows,
		cancelLabel: "Close",
		digitShortcuts: true,
	});
	// No options at all: Pi renders ui.custom inline in the editor slot
	// instead of a centered overlay, whatever the conversation scrollback.
	assert.equal(seenOptions, undefined);
	assert.deepEqual(result, { id: "provider", index: 1 });
});
