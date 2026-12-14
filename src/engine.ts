import { randomBytes } from "node:crypto";

import type {
  Message,
  Run,
  RunMetrics,
  RunStatus,
  Scenario,
  ScenarioResult,
  ScenarioStatus,
  Suite,
  TranscriptEntry,
} from "./types.ts";
import { createTarget } from "./target.ts";
import { createSimulator } from "./simulator.ts";
import { judge } from "./judge.ts";

export interface RunOptions {
  suite: Suite;
  version: string;
  simulator?: "scripted" | "llm";
  /** 场景之间插入的间隔（毫秒），用来规避厂商的 RPM 限流。 */
  delayMs?: number;
  onScenarioDone?: (result: ScenarioResult) => void;
  onScenarioStart?: (scenario: Scenario) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newRunId(): string {
  return `run_${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function computeMetrics(results: ScenarioResult[]): RunMetrics {
  const total = results.length;
  const passed = results.filter((r) => r.status === "passed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const errored = results.filter((r) => r.status === "error").length;
  const allLatencies = results.flatMap((r) =>
    r.transcript.filter((t) => t.role === "assistant").map((t) => t.latencyMs),
  );
  const avgTurns = total === 0 ? 0 : results.reduce((sum, r) => sum + r.turns, 0) / total;
  const avgDurationMs =
    total === 0 ? 0 : Math.round(results.reduce((sum, r) => sum + r.durationMs, 0) / total);
  return {
    passRate: total === 0 ? 0 : passed / total,
    passed,
    failed,
    errored,
    total,
    avgTurns: Math.round(avgTurns * 10) / 10,
    avgDurationMs,
    p95TurnLatencyMs: Math.round(percentile(allLatencies, 95)),
    tokens: results.reduce((sum, r) => sum + r.tokens, 0),
  };
}

function runStatusOf(results: ScenarioResult[]): RunStatus {
  if (results.some((r) => r.status === "error")) return "error";
  if (results.some((r) => r.status === "failed")) return "failed";
  return "passed";
}

async function runScenario(
  scenario: Scenario,
  suite: Suite,
  simulatorMode: "scripted" | "llm",
): Promise<ScenarioResult> {
  const target = createTarget(suite.target);
  const simulator = createSimulator(simulatorMode);
  const history: Message[] = [];
  const transcript: TranscriptEntry[] = [];
  let turns = 0;
  let tokens = 0;
  let error: string | undefined;

  const startedAt = performance.now();
  for (let i = 0; i < scenario.turns.length; i += 1) {
    const lastReply = [...history].reverse().find((m) => m.role === "assistant")?.content ?? "";
    const userTurn = await simulator.next({ scenario, history, turnIndex: i, lastReply });
    if (userTurn === null) break;

    history.push({ role: "user", content: userTurn });
    transcript.push({ role: "user", content: userTurn, latencyMs: 0, toolCalls: [], meta: {} });

    const turnStart = performance.now();
    try {
      const reply = await target.send(history);
      const latencyMs = reply.latencyMs ?? Math.round(performance.now() - turnStart);
      history.push({ role: "assistant", content: reply.reply });
      transcript.push({
        role: "assistant",
        content: reply.reply,
        latencyMs,
        toolCalls: reply.toolCalls ?? [],
        meta: reply.meta ?? {},
      });
      tokens += reply.usage?.total ?? 0;
      turns += 1;
    } catch (err) {
      error = (err as Error).message;
      break;
    }
  }
  const durationMs = Math.round(performance.now() - startedAt);

  if (error) {
    return {
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      status: "error",
      durationMs,
      turns,
      score: 0,
      tokens,
      assertions: [],
      transcript,
      error,
    };
  }

  const ctx = { scenario, transcript, turns, durationMs };
  const assertions = [];
  for (const criterion of scenario.criteria) {
    const outcome = await judge(criterion, ctx);
    assertions.push({
      criterionId: criterion.id,
      kind: criterion.kind,
      passed: outcome.passed,
      required: criterion.required !== false,
      detail: outcome.detail,
    });
  }

  const required = assertions.filter((a) => a.required);
  const passedRequired = required.filter((a) => a.passed).length;
  const status: ScenarioStatus = required.every((a) => a.passed) ? "passed" : "failed";

  return {
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    status,
    durationMs,
    turns,
    score: required.length === 0 ? 1 : passedRequired / required.length,
    tokens,
    assertions,
    transcript,
  };
}

export async function runSuite(options: RunOptions): Promise<Run> {
  const { suite, version, simulator = "scripted", delayMs = 0 } = options;
  const results: ScenarioResult[] = [];

  for (const [index, scenario] of suite.scenarios.entries()) {
    if (index > 0 && delayMs > 0) await sleep(delayMs);
    options.onScenarioStart?.(scenario);
    const result = await runScenario(scenario, suite, simulator);
    results.push(result);
    options.onScenarioDone?.(result);
  }

  const metrics = computeMetrics(results);
  return {
    id: newRunId(),
    suiteId: suite.id,
    version,
    createdAt: new Date().toISOString(),
    status: runStatusOf(results),
    metrics,
    results,
  };
}
