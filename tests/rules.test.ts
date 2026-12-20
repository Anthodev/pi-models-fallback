import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { providerFamilies } from "../src/providers.ts";
import { resolveChain, splitModel, type Config } from "../src/rules.ts";

// Pi registers extra accounts of one provider under separate provider IDs
// that reuse its API and base URL.
const api = "openai-responses";
const baseUrl = "https://api.example.test/v1";
function account(provider: string, id = "gpt-5", url = baseUrl, kind = api) {
	return { provider, id, api: kind, baseUrl: url } as unknown as Model<Api>;
}
function accounts() {
	return providerFamilies([account("openai"), account("openai-work")]);
}

const config: Config = {
	version: 1,
	rules: [
		{ source: "alpha/*", targets: ["delta/d1"], enabled: true },
		{ source: "alpha/org/m1", targets: ["beta/b1", "gamma/g1"], enabled: true },
		{ source: "beta/b1", targets: ["alpha/org/m1"], enabled: true },
		{ source: "alpha/m2", targets: ["beta/b1"], enabled: false },
		{ source: "gamma/*", targets: ["beta/b1"], enabled: false },
	],
};

test("splitModel keeps the entire model ID after the first slash", () => {
	assert.deepEqual(splitModel("alpha/org/team/m1"), ["alpha", "org/team/m1"]);
	assert.deepEqual(splitModel("alpha/*"), ["alpha", "*"]);
});

test("an active exact match replaces the wildcard without following target rules", () => {
	assert.deepEqual(resolveChain(config, "alpha/org/m1"), ["beta/b1", "gamma/g1"]);
});

test("missing and disabled exact matches use only the active provider wildcard", () => {
	assert.deepEqual(resolveChain(config, "alpha/org/M1"), ["delta/d1"]);
	assert.deepEqual(resolveChain(config, "alpha/m2"), ["delta/d1"]);
	assert.deepEqual(resolveChain(config, "gamma/g1"), []);
	assert.deepEqual(resolveChain(config, "Alpha/org/m1"), []);
});

test("each request gets a fresh ordered chain without duplicates or the source", () => {
	const rules = [{
		source: "p/*",
		targets: ["p/1", "p/2", "q/org/m", "p/2", "p/1", "q/org/m"],
		enabled: true,
	}];
	const chain = resolveChain({ version: 1, rules }, "p/1");
	assert.deepEqual(chain, ["p/2", "q/org/m"]);
	chain.shift();
	assert.deepEqual(resolveChain({ version: 1, rules }, "p/1"), ["p/2", "q/org/m"]);
	assert.deepEqual(resolveChain({ version: 1, rules }, "p/2"), ["p/1", "q/org/m"]);
});

test("an exhausted exact match does not fall through to the wildcard", () => {
	const rules = [
		{ source: "p/m", targets: ["p/m"], enabled: true },
		{ source: "p/*", targets: ["p/other"], enabled: true },
	];
	assert.deepEqual(resolveChain({ version: 1, rules }, "p/m"), []);
});

test("a provider wildcard covers every account of that provider", () => {
	const rules = [{ source: "openai/*", targets: ["other/m"], enabled: true }];
	const config = { version: 1, rules } as Config;
	assert.deepEqual(resolveChain(config, "openai-work/gpt-5"), []);
	assert.deepEqual(resolveChain(config, "openai-work/gpt-5", accounts()), ["other/m"]);
	assert.deepEqual(resolveChain(config, "openai/gpt-5", accounts()), ["other/m"]);
	assert.deepEqual(resolveChain(config, "another/gpt-5", accounts()), []);
});

test("an exact account rule and its own wildcard outrank a sibling account's wildcard", () => {
	const rules = [
		{ source: "openai/*", targets: ["default/m"], enabled: true },
		{ source: "openai-work/*", targets: ["work/m"], enabled: true },
	];
	const config = { version: 1, rules } as Config;
	assert.deepEqual(resolveChain(config, "openai-work/gpt-5", accounts()), ["work/m"]);
	assert.deepEqual(resolveChain(config, "openai/gpt-5", accounts()), ["default/m"]);
	rules.push({ source: "openai-work/gpt-5", targets: ["exact/m"], enabled: true });
	assert.deepEqual(resolveChain(config, "openai-work/gpt-5", accounts()), ["exact/m"]);
});

test("accounts are inferred from the API and base URL, not from similar names", () => {
	const families = providerFamilies([
		account("openai"),
		account("openai-work"),
		account("openai-other", "gpt-5", "https://other.example.test/v1"),
		account("openai-legacy", "gpt-5", baseUrl, "openai-completions"),
	]);
	assert.equal(families.get("openai"), "openai");
	assert.equal(families.get("openai-work"), "openai");
	assert.equal(families.get("openai-other"), "openai-other");
	assert.equal(families.get("openai-legacy"), "openai-legacy");
});
