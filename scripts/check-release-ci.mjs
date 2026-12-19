#!/usr/bin/env node
// Usage: node scripts/check-release-ci.mjs --repository OWNER/REPO --commit <sha>

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const WORKFLOW = "ci.yml";
export const BRANCH = "develop";
const FIELDS = ["headSha", "headBranch", "event", "status", "conclusion", "url"];

export class ReleaseCIError extends Error {}

export function validateInputs(repository, commit) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repository))) throw new ReleaseCIError(`repository '${repository}' is not OWNER/REPO`);
  if (!/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(String(commit))) throw new ReleaseCIError(`commit '${commit}' is not a full 40- or 64-hex SHA`);
  return commit.toLowerCase();
}

export function checkRuns(output, expected) {
  let runs;
  try { runs = JSON.parse(output); } catch (e) { throw new ReleaseCIError(`gh returned invalid JSON: ${e.message}`); }
  if (!Array.isArray(runs)) throw new ReleaseCIError("gh returned a non-list run response");
  if (!runs.length) throw new ReleaseCIError(`no push CI run found for ${expected} on ${BRANCH}`);
  if (runs.length !== 1) throw new ReleaseCIError(`expected one CI run for ${expected}, got ${runs.length}`);
  const run = runs[0];
  if (!run || typeof run !== "object") throw new ReleaseCIError("gh returned a malformed CI run entry");
  for (const f of FIELDS) if (!(f in run)) throw new ReleaseCIError(`gh run entry is missing '${f}'`);
  const { headSha, headBranch, event, status, conclusion, url } = run;
  if (![headSha, headBranch, event, status, url].every((v) => typeof v === "string") || (conclusion !== null && typeof conclusion !== "string")) {
    throw new ReleaseCIError("gh run entry has fields of the wrong type");
  }
  if (!url) throw new ReleaseCIError("gh run entry has no URL");
  if (headSha.toLowerCase() !== expected) throw new ReleaseCIError(`CI run is for commit ${headSha}, expected ${expected} (${url})`);
  if (headBranch !== BRANCH) throw new ReleaseCIError(`CI run for ${expected} ran on ${headBranch}, expected ${BRANCH} (${url})`);
  if (event !== "push") throw new ReleaseCIError(`CI run for ${expected} was triggered by ${event}, expected push (${url})`);
  if (status !== "completed") throw new ReleaseCIError(`CI run for ${expected} is not completed: status=${status} (${url})`);
  if (conclusion !== "success") throw new ReleaseCIError(`CI run for ${expected} did not succeed: conclusion=${conclusion || "none"} (${url})`);
  return url;
}

function gh(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.code === "ENOENT") throw new ReleaseCIError("gh executable not found");
    throw new ReleaseCIError(`gh ${args.slice(0, 2).join(" ")} failed: ${String(e.stderr || e.stdout || e.message).trim()}`);
  }
}

export function checkReleaseCI(repository, commit, run = gh) {
  const expected = validateInputs(repository, commit);
  const output = run(["run", "list", "--repo", repository, "--workflow", WORKFLOW, "--branch", BRANCH, "--event", "push",
    "--commit", expected, "--limit", "1", "--json", FIELDS.join(",")]);
  return { commit: expected, url: checkRuns(output, expected) };
}

export function main(argv = process.argv.slice(2)) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i]] = argv[i + 1];
  try {
    if (!opt["--repository"] || !opt["--commit"]) throw new ReleaseCIError("usage: --repository OWNER/REPO --commit FULL_SHA");
    const { commit, url } = checkReleaseCI(opt["--repository"], opt["--commit"]);
    console.log(`release CI passed for ${commit}: ${url}`);
    return 0;
  } catch (e) {
    if (!(e instanceof ReleaseCIError)) throw e;
    console.error(`release CI gate failed: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main();
