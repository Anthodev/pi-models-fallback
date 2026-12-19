import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Config, Rule } from "./rules.ts";

function hasOnly(value: unknown, keys: string[]): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		&& Object.keys(value).length === keys.length
		&& keys.every(key => Object.hasOwn(value, key));
}

function validKey(key: unknown, allowWildcard: boolean): key is string {
	if (typeof key !== "string" || /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(key)) return false;
	const parts = key.split("/");
	if (parts.length < 2 || parts.includes("") || parts[0].includes("*")) return false;
	return !key.includes("*") || (allowWildcard && parts.length === 2 && parts[1] === "*");
}

function invalid(): never {
	throw new Error("Invalid fallback configuration.");
}

function validate(value: unknown): Config {
	if (!hasOnly(value, ["version", "rules"]) || value.version !== 1 || !Array.isArray(value.rules)) invalid();

	const sources = new Set<string>();
	const rules: Rule[] = [];
	for (const rule of value.rules) {
		if (!hasOnly(rule, ["source", "targets", "enabled"])) invalid();
		const { source, targets, enabled } = rule;
		if (!validKey(source, true) || sources.has(source) || typeof enabled !== "boolean") invalid();
		if (!Array.isArray(targets) || targets.length === 0) invalid();

		const models: string[] = [];
		for (const target of targets) {
			if (!validKey(target, false)) invalid();
			models.push(target);
		}
		sources.add(source);
		rules.push({ source, targets: models, enabled });
	}
	return { version: 1, rules };
}

export function readConfig(file: string): Config {
	let bytes: Buffer;
	try {
		bytes = readFileSync(file);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return { version: 1, rules: [] };
		}
		throw new Error("Could not read fallback configuration.");
	}

	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		// JSON.parse errors can include excerpts of the file.
		invalid();
	}
	return validate(value);
}

export function writeConfig(file: string, config: Config): void {
	const json = JSON.stringify(validate(config), null, 2) + "\n";
	const temporary = `${file}.${randomUUID()}.tmp`;
	let created = false;
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		const fd = openSync(temporary, "wx", 0o600);
		created = true;
		try {
			writeFileSync(fd, json, { flush: true });
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, file);
	} catch {
		if (created) rmSync(temporary, { force: true });
		throw new Error("Could not save fallback configuration.");
	}
}
