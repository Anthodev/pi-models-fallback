import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRuns, checkReleaseCI, validateInputs, ReleaseCIError } from "./check-release-ci.mjs";

const SHA = "a".repeat(40);
const run = (extra = {}) => JSON.stringify([{ headSha: SHA, headBranch: "develop", event: "push", status: "completed", conclusion: "success", url: "https://ci/1", ...extra }]);

test("a successful develop push run of the commit passes", () => {
  assert.equal(checkRuns(run(), SHA), "https://ci/1");
  assert.equal(checkRuns(run({ headSha: SHA.toUpperCase() }), SHA), "https://ci/1");
});

test("anything else fails closed", () => {
  const cases = [
    ["not json", /invalid JSON/],
    ["{}", /non-list/],
    ["[]", /no push CI run/],
    [JSON.stringify([JSON.parse(run())[0], JSON.parse(run())[0]]), /expected one/],
    [JSON.stringify([{ headSha: SHA }]), /missing/],
    [run({ headSha: "b".repeat(40) }), /is for commit/],
    [run({ headBranch: "main" }), /expected develop/],
    [run({ event: "pull_request" }), /expected push/],
    [run({ status: "in_progress", conclusion: null }), /not completed/],
    [run({ conclusion: "failure" }), /did not succeed: conclusion=failure/],
    [run({ conclusion: null }), /conclusion=none/],
    [run({ url: "" }), /no URL/],
    [run({ status: 3 }), /wrong type/],
  ];
  for (const [output, re] of cases) assert.throws(() => checkRuns(output, SHA), re, output);
});

test("inputs are validated before gh runs, and gh is asked for exactly that run", () => {
  assert.throws(() => validateInputs("owner", SHA), ReleaseCIError);
  assert.throws(() => validateInputs("o/r", "abc"), /full 40-hex/);
  let asked;
  const res = checkReleaseCI("Anthodev/pi-models-fallback", SHA.toUpperCase(), (args) => { asked = args; return run(); });
  assert.deepEqual(res, { commit: SHA, url: "https://ci/1" });
  assert.deepEqual(asked.slice(0, 11), ["run", "list", "--repo", "Anthodev/pi-models-fallback", "--workflow", "ci.yml", "--branch", "develop", "--event", "push", "--commit"]);
  assert.equal(asked[11], SHA);
});
