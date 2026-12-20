import type { Api, Model } from "@earendil-works/pi-ai";

/** Provider ID → the first provider ID that shares its API and base URL. */
export type Families = ReadonlyMap<string, string>;

function signature(model: Model<Api>): string | undefined {
	const provider = model.provider;
	// Provider IDs with a slash are ambiguous in a `provider/model` key.
	if (!provider || provider.includes("/")) return undefined;
	const baseUrl = model.baseUrl?.trim().replace(/\/+$/, "");
	if (!baseUrl) return undefined;
	return `${model.api}\u0000${baseUrl}`;
}

// Pi keeps one credential per provider ID, so extra accounts of a provider
// register as separate provider IDs that reuse its API, base URL and catalog.
// Such providers are one provider for rule matching and sharing consent.
export function providerFamilies(models: readonly Model<Api>[]): Families {
	const families = new Map<string, string>();
	const representatives = new Map<string, string>();
	for (const model of models) {
		if (families.has(model.provider)) continue;
		const key = signature(model);
		if (!key) continue;
		const family = representatives.get(key) ?? model.provider;
		representatives.set(key, family);
		families.set(model.provider, family);
	}
	return families;
}

export function familyOf(families: Families | undefined, provider: string): string {
	return families?.get(provider) ?? provider;
}
