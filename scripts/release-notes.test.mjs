import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractReleaseNotes, parseTag, notesFor, assertVersionCoherence, ReleaseNotesError } from "./release-notes.mjs";

const CHANGELOG = `# Changelog

## [Unreleased]

- not yet

## [1.20.0] - 2026-12-20

Wrong one.

## [1.2.0] - 2026-12-16

A summary.

### Features

- feat: a thing ([abc1234](https://example.com/c/abc1234)).

\`\`\`sh
## [1.2.0] inside a fence is not a heading
\`\`\`

~~~
## not a boundary either
~~~

Full changelog: [v1.1.0...v1.2.0](https://example.com/compare/v1.1.0...v1.2.0)

## [1.1.0]

Older.
`;

test("extracts exactly the section, fences kept, bounds respected", () => {
  const notes = extractReleaseNotes(CHANGELOG, "1.2.0");
  assert.match(notes, /^A summary\.\n/);
  assert.match(notes, /## \[1\.2\.0\] inside a fence is not a heading/);
  assert.match(notes, /## not a boundary either/);
  assert.match(notes, /Full changelog: .*\n$/);
  assert.doesNotMatch(notes, /Wrong one|Older|not yet/);
  assert.equal(extractReleaseNotes(CHANGELOG, "1.1.0"), "Older.\n");
  assert.equal(extractReleaseNotes(CHANGELOG, "1.20.0"), "Wrong one.\n");
});

test("CRLF is normalized; a date suffix is optional; nothing else may follow", () => {
  assert.equal(extractReleaseNotes("## [1.0.0]\r\n\r\nBody\r\n", "1.0.0"), "Body\n");
  assert.throws(() => extractReleaseNotes("## [1.0.0]-beta\n\nx\n", "1.0.0"), /no '## \[1\.0\.0\]'/);
  // A prerelease-looking heading never stands in for the stable section.
  assert.equal(extractReleaseNotes("## [1.0.0-rc.1] - 2026-12-16\nrc\n## [1.0.0]\nstable\n", "1.0.0"), "stable\n");
});

test("missing, empty and duplicate sections are fatal", () => {
  assert.throws(() => extractReleaseNotes(CHANGELOG, "9.9.9"), ReleaseNotesError);
  assert.throws(() => extractReleaseNotes("## [1.0.0]\n\n\n## [0.9.0]\nx\n", "1.0.0"), /empty/);
  assert.throws(() => extractReleaseNotes("## [1.0.0]\na\n## [1.0.0]\nb\n", "1.0.0"), /duplicate/);
  assert.throws(() => extractReleaseNotes("## [1.0.0]\na\n## [0.9.0]\nb\n## [1.0.0] - x\nc\n", "1.0.0"), /duplicate/);
  assert.equal(extractReleaseNotes("## [1.0.0]\na\n```\n## [1.0.0]\n```\n", "1.0.0"), "a\n```\n## [1.0.0]\n```\n");
});

test("tags: stable only, no leading zeros, nothing after", () => {
  assert.deepEqual(parseTag("v1.0.0"), { version: "1.0.0" });
  assert.deepEqual(parseTag("v0.0.0"), { version: "0.0.0" });
  for (const bad of ["1.0.0", "v1.0", "v01.0.0", "v1.0.0-rc.1", "v1.0.0-beta.1", "v1.0.0+build", "v1.0.0\n", "v1.0.0.1", "v1.0.0 "]) {
    assert.throws(() => parseTag(bad), ReleaseNotesError, bad);
  }
});

const manifest = (version) => JSON.stringify({ name: "fixture", version });
const lockfile = (version, rootVersion = version) =>
  JSON.stringify({ name: "fixture", version, lockfileVersion: 3, packages: { "": { name: "fixture", version: rootVersion } } });

test("version coherence: package.json and both package-lock.json fields must agree with the tag", () => {
  assert.equal(assertVersionCoherence("1.0.0", manifest("1.0.0"), lockfile("1.0.0")), "1.0.0");
  assert.throws(() => assertVersionCoherence("1.0.0", manifest("1.0.1"), lockfile("1.0.0")), /package\.json version '1\.0\.1' does not match/);
  assert.throws(() => assertVersionCoherence("1.0.0", manifest("1.0.0"), lockfile("1.0.1")), /package-lock\.json version '1\.0\.1' does not match/);
  assert.throws(() => assertVersionCoherence("1.0.0", manifest("1.0.0"), lockfile("1.0.0", "1.0.1")), /root package version '1\.0\.1' does not match/);
  assert.throws(() => assertVersionCoherence("1.0.0", "{}", lockfile("1.0.0")), /package\.json version 'undefined' does not match/);
  assert.throws(() => assertVersionCoherence("1.0.0", "not json", lockfile("1.0.0")), /package\.json is not valid JSON/);
  assert.throws(() => assertVersionCoherence("1.0.0", manifest("1.0.0"), "not json"), /package-lock\.json is not valid JSON/);
});

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
let dir, first, second;
const git = (...a) => execFileSync("git", a, { cwd: dir, env: ENV, encoding: "utf8" }).trim();

function writeReleaseFiles(version, changelog) {
  writeFileSync(join(dir, "package.json"), `${manifest(version)}\n`);
  writeFileSync(join(dir, "package-lock.json"), `${lockfile(version)}\n`);
  writeFileSync(join(dir, "CHANGELOG.md"), changelog);
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "pmf-notes-"));
  git("init", "-q", "-b", "main");
  writeReleaseFiles("1.0.0", "# Changelog\n\n## [1.0.0] - 2026-12-16\n\nFirst.\n");
  git("add", ".");
  git("commit", "-qm", "one");
  first = git("rev-parse", "HEAD");
  git("tag", "v1.0.0");
  writeReleaseFiles("1.1.0", "# Changelog\n\n## [1.1.0]\n\nSecond.\n\n## [1.0.0] - 2026-12-16\n\nFirst.\n");
  git("commit", "-qam", "two");
  second = git("rev-parse", "HEAD");
  git("tag", "-a", "v1.1.0", "-m", "annotated");
  // Working-tree edits after the tags must not leak into the extracted notes or versions.
  writeReleaseFiles("9.9.9", "# Changelog\n\n## [1.1.0]\n\nEdited after the tag.\n");
});

after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

test("notes and versions come from the tagged commit (lightweight and annotated), not the working tree", () => {
  assert.equal(notesFor({ tag: "v1.0.0", commit: first, cwd: dir }), "First.\n");
  assert.equal(notesFor({ tag: "v1.1.0", commit: second, cwd: dir }), "Second.\n");
});

test("a tag on another commit, an unknown tag or a short SHA is refused", () => {
  assert.throws(() => notesFor({ tag: "v1.0.0", commit: second, cwd: dir }), /points at/);
  assert.throws(() => notesFor({ tag: "v2.0.0", commit: second, cwd: dir }), /did not resolve|failed/);
  assert.equal(notesFor({ tag: "v1.1.0", commit: second, untagged: true, cwd: dir }), "Second.\n");
  assert.throws(() => notesFor({ tag: "v1.1.0", commit: second.slice(0, 12), untagged: true, cwd: dir }), /full commit SHA/);
  // A 64-hex string is the wrong format for this SHA-1 repo: exact equality / rev-parse still refuse it.
  const wide = `${second}${second.slice(0, 24)}`;
  assert.throws(() => notesFor({ tag: "v1.1.0", commit: wide, untagged: true, cwd: dir }), ReleaseNotesError);
  assert.throws(() => notesFor({ tag: "v1.1.0", commit: wide, cwd: dir }), /points at/);
  assert.throws(() => notesFor({ tag: "v3.0.0", commit: second, untagged: true, cwd: dir }), /does not match tag version|no '## \[3\.0\.0\]'/);
});

test("the CLI writes the notes and exits 1 on a violation", () => {
  const cli = fileURLToPath(new URL("./release-notes.mjs", import.meta.url));
  const out = join(dir, "notes.md");
  const ok = spawnSync(process.execPath, [cli, "--tag", "v1.1.0", "--commit", second, "--output", out], { cwd: dir, env: ENV, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(out, "utf8"), "Second.\n");
  const bad = spawnSync(process.execPath, [cli, "--tag", "v1.1.0", "--commit", first, "--output", out], { cwd: dir, env: ENV, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^release notes: tag 'v1\.1\.0' points at/);
});

test("SHA-256 repo: full 64-hex works tagged and untagged; 40-hex, other lengths and non-hex are refused", () => {
  const dir256 = mkdtempSync(join(tmpdir(), "pmf-notes256-"));
  try {
    const git256 = (...a) => execFileSync("git", a, { cwd: dir256, env: ENV, encoding: "utf8" }).trim();
    git256("init", "-q", "--object-format=sha256", "-b", "main");
    writeFileSync(join(dir256, "package.json"), `${manifest("2.0.0")}\n`);
    writeFileSync(join(dir256, "package-lock.json"), `${lockfile("2.0.0")}\n`);
    writeFileSync(join(dir256, "CHANGELOG.md"), "# Changelog\n\n## [2.0.0]\n\nSha256.\n");
    git256("add", ".");
    git256("commit", "-qm", "sha256");
    const sha256 = git256("rev-parse", "HEAD");
    assert.match(sha256, /^[0-9a-f]{64}$/);
    git256("tag", "v2.0.0");
    assert.equal(notesFor({ tag: "v2.0.0", commit: sha256, cwd: dir256 }), "Sha256.\n");
    assert.equal(notesFor({ tag: "v2.0.0", commit: sha256, untagged: true, cwd: dir256 }), "Sha256.\n");
    // In a SHA-256 repo a 40-hex prefix is not a full SHA, tagged or untagged.
    assert.throws(() => notesFor({ tag: "v2.0.0", commit: sha256.slice(0, 40), cwd: dir256 }), /points at/);
    assert.throws(() => notesFor({ tag: "v2.0.0", commit: sha256.slice(0, 40), untagged: true, cwd: dir256 }), /full commit SHA/);
    for (const bad of [sha256.slice(0, 41), sha256.slice(0, 63), `${sha256}0`, `${sha256.slice(0, 63)}g`, sha256.toUpperCase()]) {
      assert.throws(() => notesFor({ tag: "v2.0.0", commit: bad, untagged: true, cwd: dir256 }), /full commit SHA/, bad);
    }
  } finally {
    rmSync(dir256, { recursive: true, force: true });
  }
});
