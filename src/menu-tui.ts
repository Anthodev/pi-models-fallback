import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	Key,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type Component,
	type KeyId,
} from "@earendil-works/pi-tui";

// One short vertical screen, Kanso-style: numbered rows on the home screen,
// arrows + Enter everywhere, Escape handled by the caller as "one level up"
// (the caller shows the previous screen, or closes from the home screen).
// Selection is caller-owned: pass the previous index back in to preserve it
// across native pickers and sub-screens. Values and the selected row's
// description move below the list when a row does not fit, so narrow
// terminals wrap text instead of losing it.

export type MenuRow = {
	id: string;
	label: string;
	value?: string;
	description?: string;
	disabled?: boolean;
};

export type MenuScreenSpec = {
	title: string;
	caption?: string;
	rows: MenuRow[];
	initialIndex?: number;
	digitShortcuts?: boolean;
	cancelLabel: "Close" | "Back";
};

export type MenuResult = { id: string; index: number };

type MenuUI = Pick<ExtensionContext["ui"], "select" | "custom">;
type MenuTui = { terminal?: { rows?: number }; requestRender(): void };
type MenuKeybindings = {
	getKeys?(action: string): string[];
	getDefinition?(action: string): object | undefined;
};

const ACTIONS = {
	up: ["tui.select.up", "selectUp", "up"],
	down: ["tui.select.down", "selectDown", "down"],
	confirm: ["tui.select.confirm", "selectConfirm", "enter"],
	cancel: ["tui.select.cancel", "selectCancel", "escape"],
} as const;

function actionKeys(manager: MenuKeybindings | undefined, action: keyof typeof ACTIONS): string[] {
	const [id, legacy, fallback] = ACTIONS[action];
	if (manager && typeof manager.getKeys === "function") {
		const current = manager.getKeys(id);
		if (current.length || manager.getDefinition?.(id)) return current;
		const old = manager.getKeys(legacy);
		if (old.length) return old;
	}
	return [fallback];
}

function matchesAction(manager: MenuKeybindings | undefined, data: string, action: keyof typeof ACTIONS) {
	return actionKeys(manager, action).some(key => matchesKey(data, key as KeyId));
}

function keyLabel(manager: MenuKeybindings | undefined, action: keyof typeof ACTIONS) {
	const key = actionKeys(manager, action)[0] ?? "";
	switch (key) {
		case "up": return "↑";
		case "down": return "↓";
		case "enter": return "Enter";
		case "escape": return "Esc";
		default: return key || "unbound";
	}
}

// Bounded per-screen caches for the unstyled computations a render repeats:
// the longest label width and the wrapped caption/detail lines. Styled
// output is never cached — theme colours and keybinding labels are re-read
// on every render, so a theme change needs no invalidation to take effect.
// Pi still calls invalidate() (e.g. on theme change), which drops these
// caches so mutated rows/captions are picked up again.
const CAPTION_WRAP_CACHE_LIMIT = 4;
const DETAIL_WRAP_CACHE_LIMIT = 8;

function setBounded<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
	cache.delete(key);
	cache.set(key, value);
	while (cache.size > limit) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

export class MenuScreen implements Component {
	readonly capturesViewportInput = true;
	readonly title: string;
	readonly caption: string | undefined;
	readonly rows: MenuRow[];
	readonly cancelLabel: "Close" | "Back";
	readonly digitShortcuts: boolean;
	selectedIndex: number;

	#tui: MenuTui;
	#theme: Theme;
	#keybindings: MenuKeybindings | undefined;
	#done: (result: MenuResult | undefined) => void;
	#closed = false;
	#focused = true;
	#offset = 0;
	#visible = 1;
	#maxLabel: number | undefined;
	#captionWrap = new Map<number, readonly string[]>();
	#detailWrap = new Map<string, readonly string[]>();

	constructor(
		spec: MenuScreenSpec,
		tui: MenuTui,
		theme: Theme,
		keybindings: MenuKeybindings | undefined,
		done: (result: MenuResult | undefined) => void,
	) {
		this.title = spec.title;
		this.caption = spec.caption;
		this.rows = spec.rows;
		this.cancelLabel = spec.cancelLabel;
		this.digitShortcuts = spec.digitShortcuts === true;
		this.selectedIndex = spec.rows.length
			? Math.min(Math.max(0, spec.initialIndex ?? 0), spec.rows.length - 1)
			: 0;
		this.#tui = tui;
		this.#theme = theme;
		this.#keybindings = keybindings;
		this.#done = done;
	}

	get focused() {
		return this.#focused;
	}

	set focused(value: boolean) {
		// Pi may blur this screen while another dialog is shown above it. That is
		// temporary: only explicit Cancel (Esc) or dispose() may finish it,
		// never a blur — otherwise a nested-dialog round-trip would discard a draft.
		this.#focused = value;
	}

	#finish(result: MenuResult | undefined) {
		if (this.#closed) return;
		this.#closed = true;
		this.#done(result);
	}

	dispose() {
		this.#finish(undefined);
	}

	invalidate() {
		this.#maxLabel = undefined;
		this.#captionWrap.clear();
		this.#detailWrap.clear();
	}

	#move(delta: number) {
		if (!this.rows.length || delta === 0) return;
		const count = this.rows.length;
		this.selectedIndex = ((this.selectedIndex + delta) % count + count) % count;
		this.#tui.requestRender();
	}

	handleInput(data: string) {
		if (this.#closed || !this.#focused) return;
		const manager = this.#keybindings;
		if (matchesAction(manager, data, "cancel")) return this.#finish(undefined);
		if (matchesAction(manager, data, "up")) return this.#move(-1);
		if (matchesAction(manager, data, "down")) return this.#move(1);
		if (matchesKey(data, Key.pageUp)) return this.#move(-this.#visible);
		if (matchesKey(data, Key.pageDown)) return this.#move(this.#visible);
		if (matchesKey(data, Key.home)) {
			this.selectedIndex = 0;
			return this.#tui.requestRender();
		}
		if (matchesKey(data, Key.end)) {
			this.selectedIndex = Math.max(0, this.rows.length - 1);
			return this.#tui.requestRender();
		}
		if (this.digitShortcuts && data.length === 1 && data >= "1" && data <= "9") {
			const index = data.charCodeAt(0) - "1".charCodeAt(0);
			if (index < this.rows.length && !this.rows[index]!.disabled) {
				this.selectedIndex = index;
				return this.#finish({ id: this.rows[index]!.id, index });
			}
			return;
		}
		if (matchesAction(manager, data, "confirm") || data === " ") {
			const row = this.rows[this.selectedIndex];
			if (row && !row.disabled) this.#finish({ id: row.id, index: this.selectedIndex });
		}
	}

	#labelText(row: MenuRow, index: number): string {
		return this.digitShortcuts ? `${index + 1}. ${row.label}` : row.label;
	}

	#getMaxLabel(): number {
		if (this.#maxLabel === undefined) {
			this.#maxLabel = this.rows.length
				? Math.max(...this.rows.map((row, index) => visibleWidth(this.#labelText(row, index))))
				: 0;
		}
		return this.#maxLabel;
	}

	// Plain wrapped caption lines for this width; the muted() styling is
	// applied fresh by the caller on every render.
	#wrappedCaption(width: number): readonly string[] {
		const cached = this.#captionWrap.get(width);
		if (cached) return cached;
		const lines = wrapTextWithAnsi(this.caption!, Math.max(1, width - 2));
		setBounded(this.#captionWrap, width, lines, CAPTION_WRAP_CACHE_LIMIT);
		return lines;
	}

	// Plain wrapped detail lines for the current selection at this width.
	// Keyed by selection + width, so navigating or resizing refills it and
	// returning to a visited selection reuses it.
	#wrappedDetail(width: number): readonly string[] {
		const selected = this.rows[this.selectedIndex];
		if (!selected) return [];
		const key = `${this.selectedIndex}@${width}`;
		const cached = this.#detailWrap.get(key);
		if (cached) return cached;
		const valueShown = !selected.value
			|| 2 + this.#getMaxLabel() + 2 + visibleWidth(selected.value) <= width;
		const parts: string[] = [];
		if (selected.value && !valueShown) parts.push(`${selected.label}: ${selected.value}`);
		if (selected.description && selected.description !== selected.value) parts.push(selected.description);
		const lines = parts.flatMap(part => wrapTextWithAnsi(part, Math.max(1, width - 2)));
		setBounded(this.#detailWrap, key, lines, DETAIL_WRAP_CACHE_LIMIT);
		return lines;
	}

	#helpLines(width: number, scrollable: boolean): string[] {
		const manager = this.#keybindings;
		const parts = [
			`${keyLabel(manager, "up")}/${keyLabel(manager, "down")} Navigate`,
			`${keyLabel(manager, "confirm")} ${this.digitShortcuts ? "Open" : "Select"}`,
			...(this.digitShortcuts && this.rows.length > 1
				? [`1-${Math.min(9, this.rows.length)} Jump`]
				: []),
			...(scrollable ? ["PgUp/PgDn Scroll"] : []),
			`${keyLabel(manager, "cancel")} ${this.cancelLabel}`,
		];
		const full = parts.join(" · ");
		if (visibleWidth(full) <= width) return [full];
		const rows: string[] = [];
		for (const part of parts) {
			const previous = rows.at(-1);
			if (previous && visibleWidth(`${previous} · ${part}`) <= width) rows[rows.length - 1] = `${previous} · ${part}`;
			else rows.push(...wrapTextWithAnsi(part, Math.max(1, width)));
		}
		if (rows.length <= 3) return rows;
		// Keep the Esc hint visible even when every part cannot fit.
		const cancelRow = rows.findLast(row => row.includes(this.cancelLabel)) ?? rows.at(-1)!;
		return [...rows.slice(0, 2), cancelRow];
	}

	render(width: number): readonly string[] {
		if (width < 1 || this.#closed) return [];
		const fg = this.#theme.fg.bind(this.#theme);
		const accent = (text: string) => fg("accent", text);
		const muted = (text: string) => fg("muted", text);
		const borderText = fg("border", "─".repeat(width));
		const height = Math.max(1, this.#tui.terminal?.rows || 24);
		const heading = accent(`  ${this.title}`);
		const tight = height < 18;
		const showChrome = height >= 9;
		const footerShown = height >= 6;
		const header = height === 1 ? [] : !tight && showChrome ? [borderText, heading, borderText] : [heading];

		const captionLines = this.caption && showChrome
			? this.#wrappedCaption(width).map(line => muted(` ${line}`))
			: [];

		const labelText = (row: MenuRow, index: number) => this.#labelText(row, index);
		const maxLabel = this.#getMaxLabel();
		const valueShown = (row: MenuRow) =>
			!row.value || 2 + maxLabel + 2 + visibleWidth(row.value) <= width;

		const detailLines = this.#wrappedDetail(width).map(line => muted(` ${line}`));

		// Allocation priority on short terminals: footer (Esc) and at least
		// 3-4 rows first, then a capped caption, then the selected row's
		// detail in whatever space remains (marked with … when truncated).
		// Two passes: knowing whether the list scrolls changes the help line.
		const captionCap = height >= 24 ? 6 : height >= 18 ? 5 : 3;
		const footerLength = (scrollable: boolean) =>
			footerShown ? this.#helpLines(width, scrollable).length + (tight ? 0 : 1) : 0;
		const allocate = (scrollable: boolean) => {
			const budget = Math.max(1, height - header.length - footerLength(scrollable));
			const minRows = Math.min(Math.max(1, this.rows.length), Math.min(budget, height >= 12 ? 4 : 3));
			const captionRoom = Math.max(0, budget - minRows);
			const captionCount = showChrome
				? Math.min(captionLines.length, captionCap, captionRoom)
				: 0;
			const captionShown = captionCount > 0
				? captionLines.length > captionCount
					? [...captionLines.slice(0, captionCount - 1), muted(" …")]
					: captionLines.slice(0, captionCount)
				: [];
			const detailRoom = Math.max(0, budget - captionShown.length - minRows);
			const detailAllowed = Math.max(0, detailRoom - 1); // blank separator line
			const detailShown = detailAllowed > 0
				? detailLines.length > detailAllowed
					? [...detailLines.slice(0, detailAllowed - 1), muted(" …")]
					: detailLines
				: [];
			const rowRoom = budget - captionShown.length - (detailShown.length ? detailShown.length + 1 : 0);
			let visibleCount = Math.max(1, Math.min(Math.max(1, this.rows.length), rowRoom));
			let positionShown = false;
			if (this.rows.length > visibleCount && visibleCount > minRows) {
				visibleCount -= 1; // room for the position line, never below the minimum rows
				positionShown = true;
			}
			return {
				budget,
				captionShown,
				detailShown,
				visible: visibleCount,
				scrollable: this.rows.length > visibleCount,
				positionShown,
			};
		};
		let scrollable = false;
		let plan = allocate(false);
		for (let pass = 0; pass < 2 && plan.scrollable !== scrollable; pass++) {
			scrollable = plan.scrollable;
			plan = allocate(scrollable);
		}
		const visible = plan.visible;
		const footer = footerShown
			? [...this.#helpLines(width, plan.scrollable).map(muted), ...(tight ? [] : [borderText])]
			: [];
		this.#visible = visible;
		if (this.selectedIndex < this.#offset) this.#offset = this.selectedIndex;
		if (this.selectedIndex >= this.#offset + visible) this.#offset = this.selectedIndex - visible + 1;
		this.#offset = Math.min(this.#offset, Math.max(0, this.rows.length - visible));

		const rowLines = this.rows.slice(this.#offset, this.#offset + visible).map((row, sliceIndex) => {
			const index = this.#offset + sliceIndex;
			const isSelected = index === this.selectedIndex;
			const cursor = isSelected ? accent("→ ") : "  ";
			const label = labelText(row, index);
			const shownValue = valueShown(row) ? (row.value ?? "") : "";
			const labelRoom = Math.max(1, width - 2 - (shownValue ? visibleWidth(shownValue) + 2 : 0));
			const clipped = truncateToWidth(label, labelRoom, "…");
			const padded = clipped + " ".repeat(Math.max(0, Math.min(maxLabel, labelRoom) - visibleWidth(clipped)));
			const labelStyled = isSelected ? accent(padded) : padded;
			const valueStyled = shownValue ? (isSelected ? accent(shownValue) : muted(shownValue)) : "";
			return truncateToWidth(cursor + labelStyled + (shownValue ? "  " + valueStyled : ""), width, "");
		});

		const position = plan.positionShown ? [muted(`  (${this.selectedIndex + 1}/${this.rows.length})`)] : [];
		const body = [
			...(this.rows.length ? rowLines : [muted("  No options available")]),
			...position,
			...(plan.detailShown.length ? ["", ...plan.detailShown] : []),
		];
		return [...header, ...plan.captionShown, ...body.slice(0, plan.budget), ...footer]
			.slice(0, height)
			.map(line => truncateToWidth(line, width, ""));
	}
}

export function createMenuScreen(
	spec: MenuScreenSpec,
	tui: MenuTui,
	theme: Theme,
	keybindings: MenuKeybindings | undefined,
	done: (result: MenuResult | undefined) => void,
): MenuScreen {
	return new MenuScreen(spec, tui, theme, keybindings, done);
}

export async function showMenu(
	ui: MenuUI,
	spec: MenuScreenSpec,
	settings?: { custom?: boolean },
): Promise<MenuResult | undefined> {
	// RPC exposes a ui.custom that returns undefined without ever invoking
	// the factory; callers gate on ctx.mode === "tui" and pass custom: false
	// to get the native selector there instead of an instant fake cancel.
	// No overlay: ui.custom stays inline in Pi's editor slot, so /fallback
	// opened mid-conversation keeps the scrollback above instead of covering
	// it with a centered overlay (Pi restores the editor draft on close).
	if (settings?.custom !== false && typeof ui.custom === "function") {
		return ui.custom<MenuResult | undefined>(
			(tui, theme, keybindings, done) => createMenuScreen(
				spec,
				tui as MenuTui,
				theme,
				// SAFETY: Pi's manager exposes getKeys/getDefinition with keybinding-typed params; we only call them with string ids and treat the result as opaque.
				keybindings as unknown as MenuKeybindings,
				done,
			),
		);
	}
	// No custom component (non-TUI runner): same screen through Pi's selector.
	const options = spec.rows.map(row => row.value && row.value !== "›" ? `${row.label} · ${row.value}` : row.label);
	const picked = await ui.select(
		[spec.title, spec.caption].filter(Boolean).join("\n"),
		options.includes(spec.cancelLabel) ? options : [...options, spec.cancelLabel],
	);
	const index = picked ? options.indexOf(picked) : -1;
	return index >= 0 ? { id: spec.rows[index]!.id, index } : undefined;
}
