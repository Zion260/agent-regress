/**
 * 模型迁移对比。
 *
 * 回答一个很实际的问题：换模型算不算一次高风险发布？
 * 做法：同一套场景，分别跑 A、B 两个模型各 N 次，按场景统计通过率，再逐条对比。
 *
 * 为什么不复用 compare 命令：compare 比的是"两次运行"，这里比的是"两个模型的分布"，
 * 单个场景跑一次会被模型抖动骗到，所以必须重复 N 次取通过率。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Run, Scenario, Suite } from "./types.ts";
import { runSuite } from "./engine.ts";

export interface ModelEntry {
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  /**
   * 部分厂商对温度有硬约束（如 Kimi k3 只接受 1）。
   * 不填则用默认 0（可复现优先）。
   */
  temperature?: number;
  /** 每分钟请求上限；免费档常见为 3。填了客户端会自动排队。 */
  rpm?: number;
}

export interface ScenarioRate {
  scenarioId: string;
  scenarioName: string;
  passed: number;
  total: number;
  rate: number;
}

export interface ModelOutcome {
  name: string;
  model: string;
  runs: number;
  passRate: number;
  p95TurnLatencyMs: number;
  avgDurationMs: number;
  /** 未能完成的场景数（通常是 API 报错），用来判断这一轮结论是否可用。 */
  errored: number;
  /** 行为指标：通过率相同也可能行为不同，这三项用来看差异。 */
  avgTurns: number;
  /** 每个场景平均调用多少次工具。 */
  avgToolCalls: number;
  /** 每个场景平均回复多少字。 */
  avgAnswerChars: number;
  scenarios: ScenarioRate[];
}

export interface ModelRow {
  scenarioId: string;
  scenarioName: string;
  a: ScenarioRate | undefined;
  b: ScenarioRate | undefined;
  verdict: "B 更差" | "B 更好" | "持平" | "仅 B 有" | "仅 A 有";
}

/** 读 models.json，返回模型配置表。 */
export function loadModels(root: string): Record<string, ModelEntry> {
  const file = join(root, "models.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`读不到 models.json：${(err as Error).message}`);
  }
  const out: Record<string, ModelEntry> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (name.startsWith("_")) continue;
    const entry = value as Partial<ModelEntry>;
    if (!entry.baseUrl || !entry.apiKeyEnv || !entry.model) continue;
    out[name] = {
      baseUrl: entry.baseUrl,
      apiKeyEnv: entry.apiKeyEnv,
      model: entry.model,
      temperature: typeof entry.temperature === "number" ? entry.temperature : undefined,
      rpm: typeof entry.rpm === "number" ? entry.rpm : undefined,
    };
  }
  return out;
}

/** 把 N 次运行的逐场景结果压成通过率。 */
export function summariseModel(name: string, model: string, runs: Run[]): ModelOutcome {
  const byScenario = new Map<string, { scenarioName: string; passed: number; total: number }>();
  for (const run of runs) {
    for (const result of run.results) {
      const entry = byScenario.get(result.scenarioId) ?? {
        scenarioName: result.scenarioName,
        passed: 0,
        total: 0,
      };
      entry.total += 1;
      if (result.status === "passed") entry.passed += 1;
      byScenario.set(result.scenarioId, entry);
    }
  }

  const scenarios: ScenarioRate[] = [...byScenario.entries()].map(([scenarioId, v]) => ({
    scenarioId,
    scenarioName: v.scenarioName,
    passed: v.passed,
    total: v.total,
    rate: v.total === 0 ? 0 : v.passed / v.total,
  }));

  const passRate =
    runs.length === 0 ? 0 : runs.reduce((sum, r) => sum + r.metrics.passRate, 0) / runs.length;
  const p95 =
    runs.length === 0 ? 0 : Math.round(runs.reduce((sum, r) => sum + r.metrics.p95TurnLatencyMs, 0) / runs.length);
  const avgDuration =
    runs.length === 0 ? 0 : Math.round(runs.reduce((sum, r) => sum + r.metrics.avgDurationMs, 0) / runs.length);

  const avgTurnsForAll =
    runs.length === 0 ? 0 : runs.reduce((sum, r) => sum + r.metrics.avgTurns, 0) / runs.length;
  let scenarioCount = 0;
  let toolCalls = 0;
  let answerChars = 0;
  for (const run of runs) {
    for (const result of run.results) {
      scenarioCount += 1;
      for (const entry of result.transcript) {
        toolCalls += (entry.toolCalls ?? []).length;
        if (entry.role === "assistant") answerChars += entry.content.length;
      }
    }
  }

  return {
    name,
    model,
    runs: runs.length,
    passRate,
    p95TurnLatencyMs: p95,
    avgDurationMs: avgDuration,
    errored: runs.reduce((sum, r) => sum + r.metrics.errored, 0),
    avgTurns: Math.round(avgTurnsForAll * 10) / 10,
    avgToolCalls: scenarioCount === 0 ? 0 : Math.round((toolCalls / scenarioCount) * 10) / 10,
    avgAnswerChars: scenarioCount === 0 ? 0 : Math.round(answerChars / scenarioCount),
    scenarios,
  };
}

export function compareModels(a: ModelOutcome, b: ModelOutcome): ModelRow[] {
  const ids = new Set([...a.scenarios.map((s) => s.scenarioId), ...b.scenarios.map((s) => s.scenarioId)]);
  const rows: ModelRow[] = [];
  for (const id of ids) {
    const sa = a.scenarios.find((s) => s.scenarioId === id);
    const sb = b.scenarios.find((s) => s.scenarioId === id);
    let verdict: ModelRow["verdict"] = "持平";
    if (!sa) verdict = "仅 B 有";
    else if (!sb) verdict = "仅 A 有";
    else if (sb.rate < sa.rate) verdict = "B 更差";
    else if (sb.rate > sa.rate) verdict = "B 更好";
    rows.push({
      scenarioId: id,
      scenarioName: sb?.scenarioName ?? sa?.scenarioName ?? id,
      a: sa,
      b: sb,
      verdict,
    });
  }
  // 更差的排前面：迁移时最该先看这几条。
  const order: Record<ModelRow["verdict"], number> = { "B 更差": 0, "仅 A 有": 1, "持平": 2, "B 更好": 3, "仅 B 有": 4 };
  return rows.sort((x, y) => order[x.verdict] - order[y.verdict] || x.scenarioId.localeCompare(y.scenarioId));
}

export interface ModelCompareOptions {
  suite: Suite;
  a: { name: string; entry: ModelEntry; apiKey: string };
  b: { name: string; entry: ModelEntry; apiKey: string };
  repeats: number;
  /** 场景之间的间隔，用来规避 RPM 限流。 */
  delayMs?: number;
  onRun?: (modelName: string, index: number, run: Run) => void;
}

export interface ModelCompareResult {
  a: ModelOutcome;
  b: ModelOutcome;
  rows: ModelRow[];
}

/** 给套件注入模型参数：模型名、端点、密钥、温度逐次覆盖环境变量。 */
function withModel(suite: Suite, entry: ModelEntry, apiKey: string): Suite {
  const params: Record<string, string> = {
    ...(suite.target.params ?? {}),
    model: entry.model,
    baseUrl: entry.baseUrl,
    apiKey,
  };
  if (entry.temperature !== undefined) params.temperature = String(entry.temperature);
  if (entry.rpm !== undefined) params.rpm = String(entry.rpm);
  return { ...suite, target: { ...suite.target, params } };
}

export async function runModelCompare(options: ModelCompareOptions): Promise<ModelCompareResult> {
  const { suite, a, b, repeats, onRun, delayMs = 0 } = options;
  const runsA: Run[] = [];
  const runsB: Run[] = [];

  for (let i = 0; i < repeats; i += 1) {
    const runA = await runSuite({ suite: withModel(suite, a.entry, a.apiKey), version: a.name, delayMs });
    runsA.push(runA);
    onRun?.(a.name, i + 1, runA);

    const runB = await runSuite({ suite: withModel(suite, b.entry, b.apiKey), version: b.name, delayMs });
    runsB.push(runB);
    onRun?.(b.name, i + 1, runB);
  }

  const outcomeA = summariseModel(a.name, a.entry.model, runsA);
  const outcomeB = summariseModel(b.name, b.entry.model, runsB);
  return { a: outcomeA, b: outcomeB, rows: compareModels(outcomeA, outcomeB) };
}

/** 场景定义里拿不到时，用它兜底展示。 */
export function scenarioNames(suite: Suite): Map<string, Scenario> {
  return new Map(suite.scenarios.map((s) => [s.id, s]));
}
