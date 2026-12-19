import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { readConfig, writeConfig } from "./config.ts";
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

function consent(ui: UI, rule: Rule) {
	const [source] = splitModel(rule.source);
	const others = new Set(rule.targets.map(key => splitModel(key)[0]));
	others.delete(source);
	if (!others.size) return true;
	return ui.confirm(`Save rule for ${rule.source}?`,
		`On fallback, conversation history and context may be sent to these providers: ${[...others].join(", ")}. Allow sharing?`);
}

async function pickSource(ctx: ExtensionCommandContext, config: Config, current: string | undefined) {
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
	const choice = await ctx.ui.select(`Model fallbacks\n${preview(config, current)}`, [...options, "Close"]);
	if (choice === "Another source…") return pickModel(ctx);
	return choice && sources.get(choice);
}

async function editRule(ctx: ExtensionCommandContext, rule: Rule, saved: boolean, getPreview: () => string) {
	while (true) {
		const targets = rule.targets.map((key, index) => `${index + 1}. ${key}`);
		const hint = targets.length ? " · Select a target to move or remove it" : "";
		const title = `${rule.source} · ${rule.enabled ? "On" : "Off"}${hint}\n${getPreview()}`;
		const toggle = rule.enabled ? "Disable rule" : "Enable rule";
		const action = await ctx.ui.select(title, [
			"Add target",
			...(targets.length ? ["Save rule"] : []),
			toggle,
			...targets,
			...(saved ? ["Delete rule"] : []),
			"Cancel",
		]);
		if (!action || action === "Cancel") return;
		if (action === "Save rule" || action === "Delete rule") return action;
		if (action === "Add target") {
			const target = await pickModel(ctx, rule);
			if (target) rule.targets.push(target);
		} else if (action === toggle) {
			rule.enabled = !rule.enabled;
		} else {
			const index = targets.indexOf(action);
			if (index >= 0) await editTarget(ctx.ui, rule.targets, index);
		}
	}
}

export async function configure(ctx: ExtensionCommandContext, file: string): Promise<void> {
	const { ui, model } = ctx;
	const config = readConfig(file);
	const current = model && modelKey(model);
	if (model && isVirtualModel(model)) {
		ui.notify("The current model is virtual. Fallbacks only support physical models.", "warning");
	}
	const source = await pickSource(ctx, config, current);
	if (!source) return;

	// readConfig gave this menu a private draft. Only an explicit save or deletion writes it.
	const existing = config.rules.find(item => item.source === source);
	const rule = existing ?? { source, targets: [], enabled: true };
	if (!existing) config.rules.push(rule);

	const action = await editRule(ctx, rule, existing !== undefined, () => preview(config, current));
	if (!action) return;
	if (action === "Delete rule") {
		if (!await ui.confirm(`Delete rule for ${source}?`, "This removes the saved rule.")) return;
		config.rules = config.rules.filter(item => item !== rule);
	} else if (!await consent(ui, rule)) {
		return;
	}
	writeConfig(file, config);
	ui.notify(`${action === "Delete rule" ? "Deleted" : "Saved"} rule for ${source}.`, "info");
}
