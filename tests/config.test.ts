import assert from "node:assert/strict";
import {
	closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readConfig, writeConfig } from "../src/config.ts";
import type { Config } from "../src/rules.ts";

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pi-models-fallback-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return { dir, file: join(dir, "models-fallback.json") };
}

const config: Config = {
	version: 1,
	rules: [
		{ source: "alpha/*", targets: ["beta/org/m1", "beta/org/m1"], enabled: false },
		{ source: "alpha/org/m1", targets: ["alpha/m2", "gamma/m3"], enabled: true },
	],
};

test("a missing file returns fresh defaults without creating a file; I/O failures throw", t => {
	const { dir, file } = fixture(t);
	readConfig(file).rules.push(...config.rules);
	assert.deepEqual(readConfig(file), { version: 1, rules: [] });
	assert.deepEqual(readdirSync(dir), []);
	mkdirSync(file);
	assert.throws(() => readConfig(file));
});

test("readConfig accepts version 1 rules and rereads the file on every call", t => {
	const { file } = fixture(t);
	writeFileSync(file, JSON.stringify(config));
	assert.deepEqual(readConfig(file), config);
	writeFileSync(file, '{"version":1,"rules":[]}');
	assert.deepEqual(readConfig(file), { version: 1, rules: [] });
});

test("malformed JSON, invalid UTF-8 and unexpected fields fail without exposing input", t => {
	const { file } = fixture(t);
	for (const content of [
		"",
		"PRIVATE_INPUT",
		'{"version":1,"rules":[],"PRIVATE_INPUT":true}',
		Buffer.from('{"version":1,"rules":[{"source":"p/\xff","targets":["p/m"],"enabled":true}]}', "latin1"),
	]) {
		writeFileSync(file, content);
		assert.throws(() => readConfig(file), (error: Error) => {
			assert.doesNotMatch(error.message, /PRIVATE_INPUT/);
			return true;
		});
	}
});

const rule = config.rules[0];
const invalidKeys = [
	null, 1, "", "*", "*/m", "p", "/m", "p/", "p//m", "p/m*", "p/org/*", " p/m", "p/ ",
	"p/\u0000", "p/\n", "p/\u001b[31m", "p/\u007f", "p/\u009b", "p/\u202e",
];
const invalidRules = [
	null, {}, { source: rule.source, targets: rule.targets },
	{ ...rule, enabled: 1 }, { ...rule, extra: "PRIVATE_INPUT" },
	{ ...rule, targets: [] }, { ...rule, targets: "p/m" }, { ...rule, targets: ["p/*"] },
	...invalidKeys.map(source => ({ ...rule, source })),
	...invalidKeys.map(target => ({ ...rule, targets: ["p/m", target] })),
];
const invalidConfigs: unknown[] = [
	null, [], {}, { rules: [] }, { version: 1 }, { ...config, version: 2 },
	{ ...config, rules: {} }, { ...config, extra: true },
	{ ...config, rules: [rule, { ...rule, enabled: true }] },
	...invalidRules.map(value => ({ version: 1, rules: [value] })),
];

test("all rules must satisfy the closed schema, including disabled ones", t => {
	const { file } = fixture(t);
	for (const invalid of invalidConfigs) {
		writeFileSync(file, JSON.stringify(invalid));
		assert.throws(() => readConfig(file), /Invalid fallback configuration/, JSON.stringify(invalid));
	}
});

test("writeConfig creates private JSON and atomically replaces an existing file", t => {
	const { dir, file } = fixture(t);
	writeConfig(file, config);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), config);
	assert.deepEqual(readConfig(file), config);
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

	const reader = openSync(file, "r");
	try {
		writeConfig(file, { version: 1, rules: [] });
		assert.deepEqual(JSON.parse(readFileSync(reader, "utf8")), config);
	} finally {
		closeSync(reader);
	}
	assert.deepEqual(readConfig(file), { version: 1, rules: [] });
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(dir), ["models-fallback.json"]);
});

test("invalid writes leave the previous file intact", t => {
	const { dir, file } = fixture(t);
	writeConfig(file, config);
	const before = readFileSync(file);
	for (const invalid of invalidConfigs) {
		assert.throws(() => writeConfig(file, invalid as Config), /Invalid fallback configuration/, JSON.stringify(invalid));
	}
	assert.deepEqual(readFileSync(file), before);
	assert.deepEqual(readdirSync(dir), ["models-fallback.json"]);
});

test("failed replacement throws and removes the temporary file", t => {
	const { dir, file } = fixture(t);
	mkdirSync(file);
	assert.throws(() => writeConfig(file, config));
	assert.ok(statSync(file).isDirectory());
	assert.deepEqual(readdirSync(dir), ["models-fallback.json"]);
});
