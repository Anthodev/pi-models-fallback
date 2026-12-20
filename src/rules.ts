import { familyOf, type Families } from "./providers.ts";

export type Rule = {
	source: string;
	targets: string[];
	enabled: boolean;
};

export type Config = {
	version: 1;
	rules: Rule[];
};

export function splitModel(key: string): [string, string] {
	const slash = key.indexOf("/");
	if (slash < 1 || slash === key.length - 1) throw new Error("Invalid model key.");
	return [key.slice(0, slash), key.slice(slash + 1)];
}

export function resolveChain(config: Config, source: string, families?: Families): string[] {
	const [provider] = splitModel(source);
	const family = familyOf(families, provider);
	const wildcards = config.rules.filter(rule => rule.enabled && rule.source.endsWith("/*"));
	const match = config.rules.find(rule => rule.enabled && rule.source === source)
		?? wildcards.find(rule => splitModel(rule.source)[0] === provider)
		?? wildcards.find(rule => familyOf(families, splitModel(rule.source)[0]) === family);

	const targets = new Set(match?.targets);
	targets.delete(source);
	return [...targets];
}
