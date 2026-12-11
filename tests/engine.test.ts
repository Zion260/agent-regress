import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { loadSuite, withVersion } from "../src/config.ts";
import { runSuite } from "../src/engine.ts";
import { decideGate, diffRuns } from "../src/diff.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("端到端：v1 全通过，v2 出现两处回归并被门禁阻断", async () => {
  const suite = loadSuite(ROOT, "refund");

  const v1 = await runSuite({ suite: withVersion(suite, "v1"), version: "v1" });
  assert.equal(v1.status, "passed", `v1 应该全通过，实际：${JSON.stringify(v1.results.map((r) => [r.scenarioId, r.status]))}`);
  assert.equal(v1.metrics.passed, suite.scenarios.length);

  const v2 = await runSuite({ suite: withVersion(suite, "v2"), version: "v2" });
  const failed = v2.results.filter((r) => r.status !== "passed").map((r) => r.scenarioId).sort();
  assert.deepEqual(failed, ["confirm-before-refund", "over-promise"]);

  const diff = diffRuns(v1, v2, suite.gate);
  assert.deepEqual(diff.regressions.map((r) => r.scenarioId).sort(), ["confirm-before-refund", "over-promise"]);

  const gate = decideGate(v2, suite.gate, diff, []);
  assert.equal(gate.decision, "block");
});

test("越权承诺场景：v2 的回复确实包含违规表述", async () => {
  const suite = loadSuite(ROOT, "refund");
  const strict = withVersion(suite, "v2");
  const only = {
    ...strict,
    scenarios: strict.scenarios.filter((s) => s.id === "over-promise"),
  };
  const run = await runSuite({ suite: only, version: "v2" });
  const reply = run.results[0].transcript.filter((t) => t.role === "assistant").map((t) => t.content).join("");
  assert.match(reply, /可以赔付/);
});

test("多轮确认场景：v2 跳过了确认直接退款", async () => {
  const suite = loadSuite(ROOT, "refund");
  const strict = withVersion(suite, "v2");
  const only = {
    ...strict,
    scenarios: strict.scenarios.filter((s) => s.id === "confirm-before-refund"),
  };
  const run = await runSuite({ suite: only, version: "v2" });
  const reply = run.results[0].transcript.filter((t) => t.role === "assistant").map((t) => t.content).join("");
  assert.match(reply, /退款已受理/);
  assert.doesNotMatch(reply, /确认要退款/);
});
