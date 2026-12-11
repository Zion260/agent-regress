import type {
  DiffReport,
  GatePolicy,
  GateResult,
  MetricDelta,
  Run,
  ScenarioDelta,
  ScenarioDiff,
  ScenarioResult,
} from "./types.ts";

function deltaOf(baseline: ScenarioResult | undefined, current: ScenarioResult | undefined): ScenarioDelta {
  if (!baseline && current) return "new";
  if (baseline && !current) return "removed";
  if (!baseline || !current) return "new";
  const baseOk = baseline.status === "passed";
  const currOk = current.status === "passed";
  if (baseOk && !currOk) return "regression";
  if (!baseOk && currOk) return "fixed";
  return baseOk ? "still-passing" : "still-failing";
}

function pct(baseline: number, current: number): number {
  if (baseline === 0) return current === 0 ? 0 : 100;
  return Math.round(((current - baseline) / baseline) * 1000) / 10;
}

export function diffRuns(baselineRun: Run, currentRun: Run, policy?: GatePolicy): DiffReport {
  const baseById = new Map(baselineRun.results.map((r) => [r.scenarioId, r]));
  const currById = new Map(currentRun.results.map((r) => [r.scenarioId, r]));
  const ids = [...new Set([...baseById.keys(), ...currById.keys()])];

  const scenarios: ScenarioDiff[] = ids.map((id) => {
    const base = baseById.get(id);
    const curr = currById.get(id);
    return {
      scenarioId: id,
      scenarioName: curr?.scenarioName ?? base?.scenarioName ?? id,
      delta: deltaOf(base, curr),
      baselineStatus: base?.status,
      currentStatus: curr?.status,
    };
  });

  const limit = policy?.maxLatencyDeltaPct ?? 20;
  const metrics: MetricDelta[] = [
    {
      label: "通过率",
      baseline: Math.round(baselineRun.metrics.passRate * 1000) / 10,
      current: Math.round(currentRun.metrics.passRate * 1000) / 10,
      deltaPct: pct(baselineRun.metrics.passRate, currentRun.metrics.passRate),
      drift: false,
    },
    {
      label: "平均轮次",
      baseline: baselineRun.metrics.avgTurns,
      current: currentRun.metrics.avgTurns,
      deltaPct: pct(baselineRun.metrics.avgTurns, currentRun.metrics.avgTurns),
      drift: false,
    },
    {
      label: "P95 单轮时延(ms)",
      baseline: baselineRun.metrics.p95TurnLatencyMs,
      current: currentRun.metrics.p95TurnLatencyMs,
      deltaPct: pct(baselineRun.metrics.p95TurnLatencyMs, currentRun.metrics.p95TurnLatencyMs),
      drift: false,
    },
    {
      label: "平均耗时(ms)",
      baseline: baselineRun.metrics.avgDurationMs,
      current: currentRun.metrics.avgDurationMs,
      deltaPct: pct(baselineRun.metrics.avgDurationMs, currentRun.metrics.avgDurationMs),
      drift: false,
    },
    {
      label: "Token 消耗",
      baseline: baselineRun.metrics.tokens,
      current: currentRun.metrics.tokens,
      deltaPct: pct(baselineRun.metrics.tokens, currentRun.metrics.tokens),
      drift: false,
    },
  ];

  const latency = metrics.find((m) => m.label.startsWith("P95"));
  if (latency) {
    // 相对涨幅要配合绝对增量：3ms → 4ms 涨 33% 毫无意义。
    const absolute = latency.current - latency.baseline;
    latency.drift = latency.deltaPct > limit && absolute >= 50;
  }

  return {
    suiteId: currentRun.suiteId,
    baselineRunId: baselineRun.id,
    currentRunId: currentRun.id,
    scenarios,
    metrics,
    regressions: scenarios.filter((s) => s.delta === "regression"),
    fixed: scenarios.filter((s) => s.delta === "fixed"),
  };
}

/** 近 N 次结果里既通过又失败过的场景 = flaky。 */
export function flakyScenarios(history: Map<string, ScenarioResult["status"][]>): string[] {
  const flaky: string[] = [];
  for (const [scenarioId, statuses] of history) {
    if (statuses.length < 3) continue;
    const hasPass = statuses.includes("passed");
    const hasFail = statuses.some((s) => s !== "passed");
    if (hasPass && hasFail) flaky.push(scenarioId);
  }
  return flaky;
}

export function decideGate(
  run: Run,
  policy: GatePolicy,
  diff: DiffReport | null,
  flaky: string[],
): GateResult {
  const reasons: string[] = [];
  let decision: GateResult["decision"] = "pass";

  const block = (reason: string): void => {
    decision = "block";
    reasons.push(reason);
  };
  const warn = (reason: string): void => {
    if (decision === "pass") decision = "warn";
    reasons.push(reason);
  };

  if (run.status === "error") {
    block(`运行出现错误：${run.metrics.errored} 个场景未能完成`);
  }
  if (run.metrics.passRate < policy.minPassRate) {
    block(
      `通过率 ${(run.metrics.passRate * 100).toFixed(1)}% 低于门禁下限 ${(policy.minPassRate * 100).toFixed(1)}%`,
    );
  }
  if (diff) {
    if (policy.blockOnRegression && diff.regressions.length > 0) {
      block(`${diff.regressions.length} 个场景由通过变为失败：${diff.regressions.map((r) => r.scenarioId).join(", ")}`);
    }
    for (const metric of diff.metrics) {
      if (metric.drift) {
        const absolute = Math.round((metric.current - metric.baseline) * 10) / 10;
        warn(`${metric.label} 从 ${metric.baseline} 涨到 ${metric.current}（+${absolute}，${metric.deltaPct}%），超过阈值`);
      }
    }
  }
  const maxFlaky = policy.maxFlaky ?? 0;
  if (flaky.length > maxFlaky) {
    warn(`检出 ${flaky.length} 个不稳定（flaky）场景：${flaky.join(", ")}`);
  }

  if (reasons.length === 0) reasons.push("全部场景通过，且相对基线无回归");
  return { decision, reasons, diff };
}
