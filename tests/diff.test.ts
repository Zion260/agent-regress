import { test } from "node:test";
import assert from "node:assert/strict";

import { decideGate, diffRuns, flakyScenarios } from "../src/diff.ts";
import type { GatePolicy, Run, ScenarioResult, ScenarioStatus } from "../src/types.ts";

function result(scenarioId: string, status: ScenarioStatus): ScenarioResult {
  return {
    scenarioId,
    scenarioName: scenarioId,
    status,
    durationMs: 10,
    turns: 2,
    score: status === "passed" ? 1 : 0,
    tokens: 0,
    assertions: [],
    transcript: [],
  };
}

function run(id: string, results: ScenarioResult[], p95 = 100): Run {
  const passed = results.filter((r) => r.status === "passed").length;
  return {
    id,
    suiteId: "demo",
    version: "v1",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: results.some((r) => r.status === "error") ? "error" : passed === results.length ? "passed" : "failed",
    metrics: {
      passRate: results.length === 0 ? 0 : passed / results.length,
      passed,
      failed: results.filter((r) => r.status === "failed").length,
      errored: results.filter((r) => r.status === "error").length,
      total: results.length,
      avgTurns: 2,
      avgDurationMs: 10,
      p95TurnLatencyMs: p95,
      tokens: 0,
    },
    results,
  };
}

const policy: GatePolicy = { minPassRate: 0.8, blockOnRegression: true, maxLatencyDeltaPct: 30 };

test("diff 把「通过→失败」标成回归", () => {
  const base = run("base", [result("a", "passed"), result("b", "passed")]);
  const curr = run("curr", [result("a", "passed"), result("b", "failed")]);
  const diff = diffRuns(base, curr, policy);

  assert.equal(diff.regressions.length, 1);
  assert.equal(diff.regressions[0].scenarioId, "b");
  assert.equal(diff.scenarios.find((s) => s.scenarioId === "a")?.delta, "still-passing");
});

test("diff 认出修复、新增与移除", () => {
  const base = run("base", [result("a", "failed"), result("b", "passed")]);
  const curr = run("curr", [result("a", "passed"), result("c", "passed")]);
  const diff = diffRuns(base, curr, policy);

  assert.equal(diff.fixed.length, 1);
  assert.equal(diff.scenarios.find((s) => s.scenarioId === "c")?.delta, "new");
  assert.equal(diff.scenarios.find((s) => s.scenarioId === "b")?.delta, "removed");
});

test("门禁：出现回归即阻断", () => {
  const base = run("base", [result("a", "passed")]);
  const curr = run("curr", [result("a", "failed")]);
  const diff = diffRuns(base, curr, policy);
  const gate = decideGate(curr, policy, diff, []);

  assert.equal(gate.decision, "block");
  assert.ok(gate.reasons.some((r) => r.includes("由通过变为失败")));
});

test("门禁：通过率达标且无回归则放行", () => {
  const base = run("base", [result("a", "passed"), result("b", "passed")]);
  const curr = run("curr", [result("a", "passed"), result("b", "passed")]);
  const diff = diffRuns(base, curr, policy);
  const gate = decideGate(curr, policy, diff, []);

  assert.equal(gate.decision, "pass");
});

test("门禁：时延显著上涨只警告不阻断", () => {
  const base = run("base", [result("a", "passed")], 100);
  const curr = run("curr", [result("a", "passed")], 400);
  const diff = diffRuns(base, curr, policy);
  const gate = decideGate(curr, policy, diff, []);

  assert.equal(gate.decision, "warn");
  assert.ok(gate.reasons.some((r) => r.includes("P95")));
});

test("门禁：绝对增量太小时不算时延漂移", () => {
  const base = run("base", [result("a", "passed")], 3);
  const curr = run("curr", [result("a", "passed")], 4);
  const diff = diffRuns(base, curr, policy);
  assert.equal(diff.metrics.find((m) => m.label.startsWith("P95"))?.drift, false);
});

test("flaky：同版本既通过又失败才算不稳定", () => {
  const flaky = flakyScenarios(
    new Map([
      ["a", ["passed", "failed", "passed"]],
      ["b", ["passed", "passed", "passed"]],
      ["c", ["passed", "failed"]],
    ]),
  );
  assert.deepEqual(flaky, ["a"]);
});
