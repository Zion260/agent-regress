/**
 * 基线快照：把一次运行压成可提交到仓库的 JSON。
 *
 * 为什么需要它：数据库在本地（SQLite），CI 每次都是干净的。
 * 若基线只在库里，所谓"门禁"就退化成"同一个 job 内部自洽"。
 * 把基线固化成文件提交进仓库，才能做到"这次提交 vs 上次发布"的跨运行比较。
 */

import type { BaselineSnapshot, Run, ScenarioStatus } from "./types.ts";

const VALID_STATUS = new Set<string>(["passed", "failed", "error"]);

export function toSnapshot(run: Run): BaselineSnapshot {
  return {
    suiteId: run.suiteId,
    version: run.version,
    runId: run.id,
    createdAt: run.createdAt,
    metrics: {
      passRate: run.metrics.passRate,
      passed: run.metrics.passed,
      failed: run.metrics.failed,
      errored: run.metrics.errored,
      total: run.metrics.total,
      avgTurns: run.metrics.avgTurns,
      avgDurationMs: run.metrics.avgDurationMs,
      p95TurnLatencyMs: run.metrics.p95TurnLatencyMs,
      tokens: run.metrics.tokens,
    },
    scenarios: run.results.map((r) => ({
      scenarioId: r.scenarioId,
      scenarioName: r.scenarioName,
      status: r.status,
      turns: r.turns,
      durationMs: r.durationMs,
      score: r.score,
    })),
  };
}

export function parseSnapshot(raw: unknown): BaselineSnapshot {
  const obj = raw as Partial<BaselineSnapshot>;
  if (!obj || typeof obj.suiteId !== "string" || !Array.isArray(obj.scenarios)) {
    throw new Error("基线文件格式不对：缺少 suiteId 或 scenarios");
  }
  for (const [i, s] of obj.scenarios.entries()) {
    if (typeof s?.scenarioId !== "string" || !VALID_STATUS.has(String(s?.status))) {
      throw new Error(`基线文件 scenarios[${i}] 非法（需要 scenarioId 与 passed/failed/error）`);
    }
  }
  return {
    suiteId: obj.suiteId,
    version: typeof obj.version === "string" ? obj.version : "baseline",
    runId: typeof obj.runId === "string" ? obj.runId : `snapshot_${obj.suiteId}`,
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
    metrics: {
      passRate: Number(obj.metrics?.passRate ?? 0),
      passed: Number(obj.metrics?.passed ?? 0),
      failed: Number(obj.metrics?.failed ?? 0),
      errored: Number(obj.metrics?.errored ?? 0),
      total: Number(obj.metrics?.total ?? obj.scenarios.length),
      avgTurns: Number(obj.metrics?.avgTurns ?? 0),
      avgDurationMs: Number(obj.metrics?.avgDurationMs ?? 0),
      p95TurnLatencyMs: Number(obj.metrics?.p95TurnLatencyMs ?? 0),
      tokens: Number(obj.metrics?.tokens ?? 0),
    },
    scenarios: obj.scenarios.map((s) => ({
      scenarioId: s.scenarioId,
      scenarioName: typeof s.scenarioName === "string" ? s.scenarioName : s.scenarioId,
      status: s.status as ScenarioStatus,
      turns: Number(s.turns ?? 0),
      durationMs: Number(s.durationMs ?? 0),
      score: Number(s.score ?? 0),
    })),
  };
}

/** 从快照还原成 Run，供 diff / gate 复用（不含对话明细）。 */
export function fromSnapshot(snapshot: BaselineSnapshot): Run {
  return {
    id: snapshot.runId,
    suiteId: snapshot.suiteId,
    version: snapshot.version,
    createdAt: snapshot.createdAt,
    status: snapshot.metrics.errored > 0 ? "error" : snapshot.metrics.failed > 0 ? "failed" : "passed",
    metrics: snapshot.metrics,
    results: snapshot.scenarios.map((s) => ({
      scenarioId: s.scenarioId,
      scenarioName: s.scenarioName,
      status: s.status,
      durationMs: s.durationMs,
      turns: s.turns,
      score: s.score,
      tokens: 0,
      assertions: [],
      transcript: [],
    })),
  };
}

export function snapshotPath(root: string, suiteId: string): string {
  return `${root}/baselines/${suiteId}.json`;
}
