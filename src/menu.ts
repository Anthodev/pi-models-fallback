import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { readConfig, writeConfig } from "./config.ts";
import { showMenu, type MenuRow, type MenuScreenSpec } from "./menu-tui.ts";
import { isVirtualModel } from "./policy.ts";
import { resolveChain, splitModel, type Config, type Rule } from "./rules.ts";

type UI = ExtensionCommandContext["ui"];

function preview(config: Config, current: string | undefined) {
	if (!current) return "No current physical model";
	const targets = resolveChain(config, current);
	return `Current: ${current} → ${targets.join(" → ") || "no fallback"}`;
}

// Only concrete, unambiguous registry keys can appear in the model pickers.
function modelKey(model: Model<Api>) {
	if (isVirtualModel(model)) return;
	const { provider, id } = model;
	const key = `${provider}/${id}`;
	if (provider.includes("/") || /[*\s\p{Cc}\p{Cf}\p{Cs}]/u.test(key) || key.split("/").includes("")) return;
	return key;
}

async function pick(ui: UI, title: string, options: string[]) {
	// Pi's native selector shows ten rows and has no type-to-filter.
	if (options.length <= 10) return ui.select(title, options);
	while (true) {
		const filter = await ui.input(`${title} · Filter ${options.length} choices`, "Enter to show all");
		if (filter === undefined) return;
		const query = filter.trim().toLowerCase();
		const matches = options.filter(option => option.toLowerCase().includes(query));
		if (matches.length) return ui.select(title, matches);
		ui.notify("No matches. Try another filter.", "info");
	}
}

async function pickModel(ctx: ExtensionCommandContext, rule?: Rule) {
	const { ui } = ctx;
	const models = new Set<string>();
	for (const model of ctx.modelRegistry.getAvailable()) {
		const key = modelKey(model);
		if (key && key !== rule?.source && !rule?.targets.includes(key)) models.add(key);
	}
	if (!models.size) {
		ui.notify(rule ? "No other models available." : "No source models available.", "warning");
		return;
	}

	const role = rule ? "Target" : "Source";
	const keys = [...models].sort((a, b) => a.localeCompare(b));
	const providers = [...new Set(keys.map(key => splitModel(key)[0]))];
	const provider = await pick(ui, `${role} provider`, providers);
	if (!provider) return;
	const options = keys.filter(key => splitModel(key)[0] === provider);
	const all = `All models · ${provider}/*`;
	if (!rule) options.unshift(all);
	const selected = await pick(ui, `${role} model`, options);
	return selected === all ? `${provider}/*` : selected;
}

function cloneRule(rule: Rule): Rule {
	return { source: rule.source, targets: [...rule.targets], enabled: rule.enabled };
}

// A draft matches its saved snapshot, or (for a rule not saved yet) the empty
// enabled rule it started from: neither state has pending changes to settle.
function isSavedState(rule: Rule, saved: Rule | undefined) {
	if (!saved) return rule.enabled && rule.targets.length === 0;
	return rule.enabled === saved.enabled
		&& rule.targets.length === saved.targets.length
		&& rule.targets.every((target, index) => target === saved.targets[index]);
}

// Providers in the draft that a saved copy does not already send context to.
function newProviders(rule: Rule, saved: Rule | undefined) {
	const [sourceProvider] = splitModel(rule.source);
	const known = new Set(saved?.targets.map(key => splitModel(key)[0]));
	const fresh = new Set<string>();
	for (const target of rule.targets) {
		const provider = splitModel(target)[0];
		if (provider !== sourceProvider && !known.has(provider)) fresh.add(provider);
	}
	return [...fresh];
}

function confirmSharing(ui: UI, title: string, providers: string[]) {
	return ui.confirm(title,
		`On fallback, conversation history and context may be sent to these providers: ${providers.join(", ")}. Allow sharing?`);
}

// ui.custom only drives a real screen in TUI mode; RPC exposes a no-op
// custom that resolves undefined without invoking the factory, so screens
// there must go through the native selector instead.
function show(ctx: ExtensionCommandContext, spec: MenuScreenSpec) {
	return showMenu(ctx.ui, spec, { custom: ctx.mode === "tui" });
}

function rowIndex(rows: MenuRow[], id: string, fallback: number) {
	const index = rows.findIndex(row => row.id === id);
	return index >= 0 ? index : Math.min(Math.max(0, fallback), Math.max(0, rows.length - 1));
}

function countLabel(count: number, word: string) {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function homeSpec(config: Config, current: string | undefined, initialIndex: number): MenuScreenSpec {
	const rows: MenuRow[] = [];
	if (current) {
		const exactRule = config.rules.find(rule => rule.source === current);
		rows.push({
			id: "current-model",
			label: "Current model",
			value: current,
			// The caption above already shows the resolved chain; do not repeat it here.
			description: exactRule
				? `Saved rule · ${exactRule.enabled ? "On" : "Off"} · ${countLabel(exactRule.targets.length, "target")}`
				: "No saved rule for this model yet",
		});
		const wildcard = `${splitModel(current)[0]}/*`;
		const providerRule = config.rules.find(rule => rule.source === wildcard);
		rows.push({
			id: "current-provider",
			label: "Current provider",
			value: wildcard,
			description: providerRule
				? `Saved rule · ${providerRule.enabled ? "On" : "Off"} · ${countLabel(providerRule.targets.length, "target")}`
				: "No saved rule for this provider yet",
		});
	}
	rows.push({
		id: "another",
		label: "Another source…",
		value: "›",
		description: "Pick a provider, then a model or All models · provider/*",
	});
	const onCount = config.rules.filter(rule => rule.enabled).length;
	rows.push({
		id: "saved",
		label: "Saved rules",
		value: `${countLabel(config.rules.length, "rule")} · ${onCount} on`,
		description: config.rules.length ? "Edit or delete saved rules" : "No saved rules yet",
	});
	return {
		title: "Model fallbacks",
		caption: preview(config, current),
		rows,
		initialIndex,
		digitShortcuts: true,
		cancelLabel: "Close",
	};
}

function savedSpec(config: Config, initialIndex: number): MenuScreenSpec {
	const onCount = config.rules.filter(rule => rule.enabled).length;
	return {
		title: "Saved rules",
		caption: config.rules.length
			? `${config.rules.length} saved · ${onCount} on · ${config.rules.length - onCount} off`
			: "No saved rules yet — pick Another source… on the home screen",
		rows: [
			...config.rules.map(rule => ({
				id: rule.source,
				label: rule.source,
				value: `${rule.enabled ? "On" : "Off"} · ${countLabel(rule.targets.length, "target")}`,
				description: rule.targets.join(" → ") || "No targets",
			})),
			{
				id: "back",
				label: "Back",
				value: "›",
				description: "Return to Model fallbacks",
			},
		],
		initialIndex,
		cancelLabel: "Back",
	};
}

type EditorOutcome = "back" | "deleted";

async function openEditor(
	ctx: ExtensionCommandContext,
	file: string,
	config: Config,
	source: string,
	current: string | undefined,
): Promise<EditorOutcome> {
	const { ui } = ctx;

	// The editor edits a draft, kept apart from this saved snapshot. Selecting a
	// target writes at once (after consent for a new provider); reorder, toggle
	// and removal stay in the draft until Save rule. Esc or Back therefore
	// discards only those pending changes, never an addition already saved.
	// Callers re-read the config when this returns, so a cancelled draft is
	// never written back later.
	const existing = config.rules.find(item => item.source === source);
	const rule = existing ?? { source, targets: [], enabled: true };
	if (!existing) config.rules.push(rule);
	const state = { saved: existing ? cloneRule(existing) : undefined };

	async function saveDraft(): Promise<boolean> {
		const fresh = newProviders(rule, state.saved);
		if (fresh.length && !await confirmSharing(ui, `Save rule for ${rule.source}?`, fresh)) {
			ui.notify("Changes not saved.", "warning");
			return false;
		}
		writeConfig(file, config);
		state.saved = cloneRule(rule);
		ui.notify(`Saved rule for ${rule.source}.`, "info");
		return true;
	}

	function editorRows(): MenuRow[] {
		const dirty = !isSavedState(rule, state.saved);
		return [
			{
				id: "add",
				label: "Add target",
				value: "Auto-saves",
				description: dirty
					? "Asks what to do with unsaved changes first, then saves the new target immediately."
					: "Pick a model. A target from a new provider asks for consent first; the target is then saved immediately.",
			},
			...(rule.targets.length && dirty ? [{
				id: "save",
				label: "Save rule",
				value: "Draft",
				description: "Save pending changes (order, On/Off, removals). Sharing with a new provider asks for consent first.",
			}] : []),
			{
				id: "toggle",
				label: rule.enabled ? "Disable rule" : "Enable rule",
				value: rule.enabled ? "On" : "Off",
				description: "Draft change — not part of the saved rule until Save rule.",
			},
			...rule.targets.map((key, index) => ({
				id: `target:${key}`,
				label: `${index + 1}. ${key}`,
				value: dirty ? "Draft" : "Saved",
				description: `Target ${index + 1} of ${rule.targets.length} · Enter to move or remove it`,
			})),
			...(state.saved ? [{
				id: "delete",
				label: "Delete rule",
				value: "Saved rule",
				description: "Removes the saved rule after confirmation.",
			}] : []),
			{
				id: "back",
				label: "Back",
				value: "›",
				description: "Discard unsaved draft changes and return. Targets already saved stay saved.",
			},
		];
	}

	function editorCaption() {
		// Draft state rides on the first line so a capped caption can never
		// push it out of view; the preview that follows may be truncated.
		const dirty = !isSavedState(rule, state.saved);
		let stateLine = "Not saved yet";
		if (dirty) stateLine = "Unsaved draft";
		else if (state.saved) stateLine = "Saved";
		return `${rule.source} · ${rule.enabled ? "On" : "Off"} · ${stateLine}\n${preview(config, current)}`;
	}

	// Returns the row to select when the editor reopens.
	async function addTarget(): Promise<number> {
		const target = await pickModel(ctx, rule);
		if (!target) return rowIndex(editorRows(), "add", 0);
		// Adding a target must not implicitly save pending draft changes: settle them first.
		if (!isSavedState(rule, state.saved)) {
			const choice = await ui.select(`Unsaved changes to ${rule.source}`, [
				...(rule.targets.length ? ["Save changes"] : []),
				"Discard changes", "Cancel",
			]);
			if (choice === "Save changes") {
				if (!await saveDraft()) return rowIndex(editorRows(), "add", 0);
			} else if (choice === "Discard changes") {
				rule.targets = state.saved ? [...state.saved.targets] : [];
				rule.enabled = state.saved?.enabled ?? true;
			} else {
				return rowIndex(editorRows(), "add", 0);
			}
		}
		if (rule.targets.includes(target)) {
			ui.notify(`${target} is already in the list.`, "info");
			return rowIndex(editorRows(), "add", 0);
		}
		const [provider] = splitModel(target);
		const [sourceProvider] = splitModel(rule.source);
		const alreadySaved = state.saved?.targets.some(key => splitModel(key)[0] === provider);
		if (provider !== sourceProvider && !alreadySaved
			&& !await confirmSharing(ui, `Add ${target} to the rule for ${rule.source}?`, [provider])) {
			ui.notify(`Target not added: ${target}.`, "info");
			return rowIndex(editorRows(), "add", 0);
		}
		rule.targets.push(target);
		writeConfig(file, config);
		state.saved = cloneRule(rule);
		ui.notify(`Added ${target} and saved rule for ${rule.source}. Esc will not undo this addition.`, "info");
		return rowIndex(editorRows(), `target:${target}`, 0);
	}

	async function editTarget(index: number): Promise<number> {
		const key = rule.targets[index]!;
		const dirty = !isSavedState(rule, state.saved);
		const result = await show(ctx, {
			title: "Target",
			caption: `${index + 1}. ${key}\n${dirty ? "Draft target — Save rule to keep changes" : "Saved target"}`,
			rows: [
				...(index > 0 ? [{ id: "up", label: "Move up" }] : []),
				...(index < rule.targets.length - 1 ? [{ id: "down", label: "Move down" }] : []),
				{ id: "remove", label: "Remove target", description: "Draft change — Save rule to keep it." },
				{ id: "back", label: "Back", value: "›" },
			],
			cancelLabel: "Back",
		});
		if (!result || result.id === "back") return rowIndex(editorRows(), `target:${key}`, index);
		if (result.id === "remove") {
			rule.targets.splice(index, 1);
			const next = rule.targets[Math.min(index, rule.targets.length - 1)];
			return next ? rowIndex(editorRows(), `target:${next}`, 0) : rowIndex(editorRows(), "add", 0);
		}
		const next = index + (result.id === "up" ? -1 : 1);
		[rule.targets[index], rule.targets[next]] = [rule.targets[next], rule.targets[index]!];
		return rowIndex(editorRows(), `target:${key}`, index);
	}

	let editorIndex = 0;
	while (true) {
		const result = await show(ctx, {
			title: "Fallback rule",
			caption: editorCaption(),
			rows: editorRows(),
			initialIndex: editorIndex,
			cancelLabel: "Back",
		});
		if (!result) return "back";
		editorIndex = result.index;
		if (result.id === "back") return "back";
		if (result.id === "delete") {
			if (!await ui.confirm(`Delete rule for ${source}?`, "This removes the saved rule.")) continue;
			const fresh = readConfig(file);
			fresh.rules = fresh.rules.filter(item => item.source !== source);
			writeConfig(file, fresh);
			ui.notify(`Deleted rule for ${source}.`, "info");
			return "deleted";
		}
		if (result.id === "save") {
			// On success the Save row disappears; land on the toggle row below it.
			editorIndex = await saveDraft()
				? rowIndex(editorRows(), "toggle", result.index)
				: result.index;
		} else if (result.id === "add") {
			editorIndex = await addTarget();
		} else if (result.id === "toggle") {
			rule.enabled = !rule.enabled;
			editorIndex = rowIndex(editorRows(), "toggle", result.index);
		} else if (result.id.startsWith("target:")) {
			const index = rule.targets.indexOf(result.id.slice("target:".length));
			if (index >= 0) editorIndex = await editTarget(index);
		}
	}
}

export async function configure(ctx: ExtensionCommandContext, file: string): Promise<void> {
	const { ui, model } = ctx;
	const current = model && modelKey(model);
	if (model && isVirtualModel(model)) {
		ui.notify("The current model is virtual. Fallbacks only support physical models.", "warning");
	}

	// Every arrival at the home or saved-rules screen re-reads the file, so a
	// cancelled draft (mutated in memory only) can never be saved afterwards.
	let homeIndex = 0;
	let savedIndex = 0;
	while (true) {
		const config = readConfig(file);
		const home = await show(ctx, homeSpec(config, current, homeIndex));
		if (!home) return;
		homeIndex = home.index;

		if (home.id === "saved") {
			while (true) {
				const fresh = readConfig(file);
				const picked = await show(ctx, savedSpec(fresh, savedIndex));
				if (!picked || picked.id === "back") break;
				savedIndex = picked.index;
				await openEditor(ctx, file, fresh, picked.id, current);
			}
			continue;
		}

		let source: string | undefined;
		if (home.id === "current-model") source = current;
		else if (home.id === "current-provider" && current) source = `${splitModel(current)[0]}/*`;
		else if (home.id === "another") {
			source = await pickModel(ctx);
			if (!source) continue;
		}
		if (!source) continue;
		await openEditor(ctx, file, config, source, current);
	}
}
