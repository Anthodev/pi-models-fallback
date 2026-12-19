#!/usr/bin/env node
// Extracts the GitHub Release notes for one stable version from CHANGELOG.md, and checks that
// package.json and package-lock.json carry that same version. Everything is read from the
// candidate commit with `git show`, never from the working tree.
// Usage: node scripts/release-notes.mjs --tag v1.0.0 --commit <sha> --output notes.md [--untagged]

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const TAG_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export class ReleaseNotesError extends Error {}

// `## [<version>]`, alone or followed by ` - <date>`. Compared as text: no pattern built from input.
function isHeading(line, version) {
  const head = `## [${version}]`;
  if (!line.startsWith(head)) return false;
  const rest = line.slice(head.length);
  return rest === "" || rest.startsWith(" - ");
}

// A CommonMark opening fence: 0-3 spaces, then 3+ backticks or tildes. A backtick fence's info
// string may not hold a backtick. Returns [char, length] or null.
function fenceOpen(line) {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const char = m[1][0];
  if (char === "`" && m[2].includes("`")) return null;
  return [char, m[1].length];
}

function fenceClose(line, [char, length]) {
  const s = line.replace(/^ {0,3}/, "").trimEnd();
  return s.length >= length && [...s].every((c) => c === char);
}

// Walks the lines, calling visit(line, index, inFence) with inFence already updated for a line
// that closes a fence (a closing line counts as inside).
function walk(lines, visit) {
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (fenceClose(line, fence)) fence = null;
      if (visit(line, i, true) === false) return;
      continue;
    }
    if (visit(line, i, false) === false) return;
    fence = fenceOpen(line);
  }
}

export function extractReleaseNotes(changelog, version) {
  const lines = String(changelog).replace(/\r\n?/g, "\n").split("\n");
  const found = [];
  walk(lines, (line, i, inFence) => { if (!inFence && isHeading(line, version)) found.push(i); });
  if (!found.length) throw new ReleaseNotesError(`no '## [${version}]' section in the tagged CHANGELOG.md`);
  if (found.length > 1) throw new ReleaseNotesError(`duplicate '## [${version}]' sections in the tagged CHANGELOG.md`);
  const rest = lines.slice(found[0] + 1), body = [];
  walk(rest, (line, _i, inFence) => {
    if (!inFence && /^## /.test(line)) return false;
    body.push(line);
    return true;
  });
  const text = body.join("\n").replace(/^\n+|\n+$/g, "");
  if (!text.trim()) throw new ReleaseNotesError(`the '## [${version}]' section of the tagged CHANGELOG.md is empty`);
  return `${text}\n`;
}

export function parseTag(tag) {
  const m = TAG_RE.exec(String(tag));
  if (!m) throw new ReleaseNotesError(`'${tag}' is not a stable release tag (vX.Y.Z, no leading zeros)`);
  return { version: tag.slice(1) };
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ReleaseNotesError(`${label} is not valid JSON: ${e.message}`);
  }
}

// The tag, package.json and both version fields of package-lock.json must carry one version.
export function assertVersionCoherence(version, packageJsonText, packageLockText) {
  const pkg = parseJson(packageJsonText, "package.json");
  if (pkg?.version !== version) {
    throw new ReleaseNotesError(`package.json version '${pkg?.version}' does not match tag version '${version}'`);
  }
  const lock = parseJson(packageLockText, "package-lock.json");
  if (lock?.version !== version) {
    throw new ReleaseNotesError(`package-lock.json version '${lock?.version}' does not match tag version '${version}'`);
  }
  if (lock?.packages?.[""]?.version !== version) {
    throw new ReleaseNotesError(
      `package-lock.json root package version '${lock?.packages?.[""]?.version}' does not match tag version '${version}'`,
    );
  }
  return version;
}

function git(cwd, ...args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).replace(/\n$/, "");
  } catch (e) {
    throw new ReleaseNotesError(`git ${args.join(" ")} failed: ${String(e.stderr ?? e.message).trim()}`);
  }
}

// The commit the notes come from: the tag's, which must be `commit`; or `commit` itself when
// untagged (a dry run), which must be a full SHA naming a commit.
export function resolveCommit({ tag, commit, untagged = false, cwd }) {
  parseTag(tag);
  if (untagged) {
    if (!SHA_RE.test(commit) || git(cwd, "rev-parse", "--verify", "--quiet", `${commit}^{commit}`) !== commit) {
      throw new ReleaseNotesError("an untagged candidate must be a full commit SHA");
    }
    return commit;
  }
  const peeled = git(cwd, "rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
  if (!SHA_RE.test(peeled)) throw new ReleaseNotesError(`refs/tags/${tag} did not resolve to a commit`);
  if (peeled !== commit) throw new ReleaseNotesError(`tag '${tag}' points at ${peeled}, expected ${commit}`);
  return peeled;
}

export function notesFor({ tag, commit, untagged = false, changelog = "CHANGELOG.md", cwd }) {
  const sha = resolveCommit({ tag, commit, untagged, cwd });
  const { version } = parseTag(tag);
  assertVersionCoherence(
    version,
    git(cwd, "show", `${sha}:package.json`),
    git(cwd, "show", `${sha}:package-lock.json`),
  );
  const text = git(cwd, "show", `${sha}:${changelog}`);
  if (!text) throw new ReleaseNotesError(`${changelog} is empty in ${sha}`);
  return extractReleaseNotes(text, version);
}

function args(argv) {
  const out = { untagged: false, changelog: "CHANGELOG.md" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--untagged") out.untagged = true;
    else if (["--tag", "--commit", "--output", "--changelog-path"].includes(a) && i + 1 < argv.length) {
      out[a === "--changelog-path" ? "changelog" : a.slice(2)] = argv[++i];
    } else throw new ReleaseNotesError(`unknown argument '${a}'`);
  }
  for (const k of ["tag", "commit", "output"]) if (!out[k]) throw new ReleaseNotesError(`--${k} is required`);
  return out;
}

export function main(argv = process.argv.slice(2)) {
  try {
    const a = args(argv);
    writeFileSync(a.output, notesFor(a));
    console.log(`wrote ${a.output} from ${a.tag} (${a.commit})`);
    return 0;
  } catch (e) {
    if (!(e instanceof ReleaseNotesError)) throw e;
    console.error(`release notes: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main();
