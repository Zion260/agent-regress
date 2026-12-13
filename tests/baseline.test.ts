import { test } from "node:test";
import assert from "node:assert/strict";

import { fromSnapshot, parseSnapshot, toSnapshot } from "../src/baseline.ts";
import { diffRuns } from "../src/diff.ts";
import type { Run, ScenarioResult, ScenarioStatus } from "../src/types.ts";

function result(scenarioId: string, status: ScenarioStatus): ScenarioResult {
  return {
    scenarioId,
    scenarioName: scenarioId,
    status,
    durationMs: 10,
    turns: 2,
    score: status === "passed" ? 1 : 0,
    tokens: 5,
    assertions: [],
    transcript: [],
  };
}

function run(id: string, results: ScenarioResult[]): Run {
  const passed = results.filter((r) => r.status === "passed").length;
  return {
    id,
    suiteId: "demo",
    version: "v1",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: passed === results.length ? "passed" : "failed",
    metrics: {
      passRate: passed / results.length,
      passed,
      failed: results.length - passed,
      errored: 0,
      total: results.length,
      avgTurns: 2,
      avgDurationMs: 10,
      p95TurnLatencyMs: 100,
      tokens: 10,
    },
    results,
  };
}

test("快照往返：导出再导入后，与自身比较全部「仍通过」", () => {
  const original = run("run_1", [result("a", "passed"), result("b", "passed")]);
  const restored = fromSnapshot(parseSnapshot(JSON.parse(JSON.stringify(toSnapshot(original)))));

  assert.equal(restored.id, original.id);
  assert.equal(restored.results.length, original.results.length);
  assert.equal(restored.metrics.passRate, original.metrics.passRate);

  const diff = diffRuns(restored, original);
  assert.equal(diff.regressions.length, 0);
  assert.ok(diff.scenarios.every((s) => s.delta === "still-passing"));
});

test("快照不包含对话明细（体积可控，可提交仓库）", () => {
  const original = run("run_1", [result("a", "passed")]);
  const snapshot = toSnapshot(original);
  const json = JSON.stringify(snapshot);
  assert.equal(json.includes("transcript"), false);
  assert.equal(json.includes("assertions"), false);
  assert.ok(json.length < 1000, `快照应很小，实际 ${json.length} 字节`);
});

test("用文件基线能检出回归", () => {
  const baseline = run("base", [result("a", "passed"), result("b", "passed")]);
  const current = run("curr", [result("a", "passed"), result("b", "failed")]);

  const diff = diffRuns(fromSnapshot(toSnapshot(baseline)), current);
  assert.deepEqual(
    diff.regressions.map((r) => r.scenarioId),
    ["b"],
  );
});

test("非法快照给出可读报错", () => {
  assert.throws(() => parseSnapshot({ scenarios: [] }), /suiteId/);
  assert.throws(
    () => parseSnapshot({ suiteId: "s", scenarios: [{ scenarioId: "a", status: "unknown" }] }),
    /scenarios\[0\]/,
  );
});
