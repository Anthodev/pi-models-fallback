import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveChain, splitModel, type Config } from "../src/rules.ts";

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
