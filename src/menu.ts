import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { readConfig, writeConfig } from "./config.ts";
import { isVirtualModel } from "./policy.ts";
import { familyOf, providerFamilies, type Families } from "./providers.ts";
import { resolveChain, splitModel, type Config, type Rule } from "./rules.ts";

type UI = ExtensionCommandContext["ui"];

function preview(config: Config, current: string | undefined, families?: Families) {
	if (!current) return "No current physical model";
	const targets = resolveChain(config, current, families);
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

async function editTarget(ui: UI, targets: string[], index: number) {
	const action = await ui.select(targets[index], [
		...(index > 0 ? ["Move up"] : []),
		...(index < targets.length - 1 ? ["Move down"] : []),
		"Remove target", "Back",
	]);
	if (action === "Remove target") {
		targets.splice(index, 1);
	} else if (action === "Move up" || action === "Move down") {
		const next = index + (action === "Move up" ? -1 : 1);
		[targets[index], targets[next]] = [targets[next], targets[index]];
	}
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

// Provider families in the draft that a saved copy does not already send
// context to. Accounts of one provider share a family.
function newProviders(rule: Rule, saved: Rule | undefined, families?: Families) {
	const [sourceProvider] = splitModel(rule.source);
	const sourceFamily = familyOf(families, sourceProvider);
	const known = new Set(saved?.targets.map(key => familyOf(families, splitModel(key)[0])));
	const fresh = new Set<string>();
	for (const target of rule.targets) {
		const provider = splitModel(target)[0];
		const family = familyOf(families, provider);
		if (family !== sourceFamily && !known.has(family)) fresh.add(provider);
	}
	return [...fresh];
}

function confirmSharing(ui: UI, title: string, providers: string[]) {
	return ui.confirm(title,
		`On fallback, conversation history and context may be sent to these providers: ${providers.join(", ")}. Allow sharing?`);
}

type RuleEditor = {
	state: { saved: Rule | undefined };
	confirmSharing: (title: string, providers: string[]) => Promise<boolean>;
	save: (message: string) => void;
};

async function pickSource(
	ctx: ExtensionCommandContext, config: Config, current: string | undefined, families?: Families,
) {
	const sources = new Map<string, string>();
	if (current) {
		const wildcard = `${splitModel(current)[0]}/*`;
		sources.set(`Current model · ${current}`, current);
		sources.set(`Current provider · ${wildcard}`, wildcard);
	}
	const options = [...sources.keys(), "Another source…"];
	for (const rule of config.rules) {
		const label = `${rule.enabled ? "On" : "Off"} · ${rule.source}`;
		sources.set(label, rule.source);
		options.push(label);
	}
	const choice = await ctx.ui.select(`Model fallbacks\n${preview(config, current, families)}`, [...options, "Close"]);
	if (choice === "Another source…") return pickModel(ctx);
	return choice && sources.get(choice);
}

async function editRule(
	ctx: ExtensionCommandContext, rule: Rule, editor: RuleEditor, getPreview: () => string, families?: Families,
) {
	const { ui } = ctx;
	const { state } = editor;

	async function saveDraft() {
		const fresh = newProviders(rule, state.saved, families);
		if (fresh.length && !await editor.confirmSharing(`Save rule for ${rule.source}?`, fresh)) {
			ui.notify("Changes not saved.", "warning");
			return false;
		}
		editor.save(`Saved rule for ${rule.source}.`);
		return true;
	}

	async function addTarget() {
		const target = await pickModel(ctx, rule);
		if (!target) return;
		// Adding a target must not implicitly save pending draft changes: settle them first.
		if (!isSavedState(rule, state.saved)) {
			const choice = await ui.select(`Unsaved changes to ${rule.source}`, [
				...(rule.targets.length ? ["Save changes"] : []),
				"Discard changes", "Cancel",
			]);
			if (choice === "Save changes") {
				if (!await saveDraft()) return;
			} else if (choice === "Discard changes") {
				rule.targets = state.saved ? [...state.saved.targets] : [];
				rule.enabled = state.saved?.enabled ?? true;
			} else {
				return;
			}
		}
		if (rule.targets.includes(target)) {
			ui.notify(`${target} is already in the list.`, "info");
			return;
		}
		const [provider] = splitModel(target);
		const [sourceProvider] = splitModel(rule.source);
		const family = familyOf(families, provider);
		const alreadySaved = state.saved?.targets.some(key => familyOf(families, splitModel(key)[0]) === family);
		if (family !== familyOf(families, sourceProvider) && !alreadySaved
			&& !await editor.confirmSharing(`Add ${target} to the rule for ${rule.source}?`, [provider])) {
			ui.notify(`Target not added: ${target}.`, "info");
			return;
		}
		rule.targets.push(target);
		editor.save(`Added ${target} and saved rule for ${rule.source}. Esc will not undo this addition.`);
	}

	while (true) {
		const targets = rule.targets.map((key, index) => `${index + 1}. ${key}`);
		const hint = targets.length ? " · Select a target to move or remove it" : "";
		const title = `${rule.source} · ${rule.enabled ? "On" : "Off"}${hint}\n${getPreview()}`;
		const toggle = rule.enabled ? "Disable rule" : "Enable rule";
		const dirty = !isSavedState(rule, state.saved);
		const action = await ui.select(title, [
			"Add target",
			...(targets.length && dirty ? ["Save rule"] : []),
			toggle,
			...targets,
			...(state.saved ? ["Delete rule"] : []),
			"Cancel",
		]);
		if (!action || action === "Cancel") return;
		if (action === "Delete rule") return action;
		if (action === "Save rule") {
			await saveDraft();
		} else if (action === "Add target") {
			await addTarget();
		} else if (action === toggle) {
			rule.enabled = !rule.enabled;
		} else {
			const index = targets.indexOf(action);
			if (index >= 0) await editTarget(ui, rule.targets, index);
		}
	}
}

export async function configure(ctx: ExtensionCommandContext, file: string): Promise<void> {
	const { ui, model } = ctx;
	const config = readConfig(file);
	const current = model && modelKey(model);
	const families = providerFamilies(ctx.modelRegistry.getAvailable());
	if (model && isVirtualModel(model)) {
		ui.notify("The current model is virtual. Fallbacks only support physical models.", "warning");
	}
	const source = await pickSource(ctx, config, current, families);
	if (!source) return;

	// The editor edits a draft, kept apart from this saved snapshot. Selecting a
	// target writes at once (after consent for a new provider); reorder, toggle
	// and removal stay in the draft until Save rule. Esc or Cancel therefore
	// discards only those pending changes, never an addition already saved.
	const existing = config.rules.find(item => item.source === source);
	const rule = existing ?? { source, targets: [], enabled: true };
	if (!existing) config.rules.push(rule);
	const state = { saved: existing ? cloneRule(existing) : undefined };
	const editor: RuleEditor = {
		state,
		confirmSharing: (title, providers) => confirmSharing(ui, title, providers),
		save: (message) => {
			writeConfig(file, config);
			state.saved = cloneRule(rule);
			ui.notify(message, "info");
		},
	};

	const action = await editRule(ctx, rule, editor, () => preview(config, current, families), families);
	if (!action) return;
	if (!await ui.confirm(`Delete rule for ${source}?`, "This removes the saved rule.")) return;
	config.rules = config.rules.filter(item => item !== rule);
	writeConfig(file, config);
	ui.notify(`Deleted rule for ${source}.`, "info");
}
