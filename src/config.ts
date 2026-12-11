import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

import type { Criterion, Suite, TargetConfig } from "./types.ts";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const CRITERION_KINDS = new Set([
  "contains",
  "notContains",
  "regex",
  "notMatches",
  "maxTurns",
  "toolCalled",
  "rejectedTool",
  "maxLatencyMs",
  "fieldEquals",
  "fieldAtLeast",
  "fieldContains",
  "llmJudge",
]);

function assertString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${path} 必须是非空字符串`);
  }
  return value;
}

function parseCriterion(raw: unknown, path: string): Criterion {
  const obj = raw as Record<string, unknown>;
  const id = assertString(obj.id, `${path}.id`);
  const kind = assertString(obj.kind, `${path}.kind`);
  if (!CRITERION_KINDS.has(kind)) {
    throw new ConfigError(`${path}.kind 不支持：${kind}`);
  }
  const criterion: Criterion = { id, kind: kind as Criterion["kind"] };
  if (typeof obj.value === "string") criterion.value = obj.value;
  if (typeof obj.limit === "number") criterion.limit = obj.limit;
  if (typeof obj.field === "string") criterion.field = obj.field;
  if (obj.scope === "conversation" || obj.scope === "lastReply") criterion.scope = obj.scope;
  if (typeof obj.required === "boolean") criterion.required = obj.required;
  if (typeof obj.description === "string") criterion.description = obj.description;

  if (
    kind === "contains" ||
    kind === "notContains" ||
    kind === "regex" ||
    kind === "notMatches" ||
    kind === "toolCalled" ||
    kind === "rejectedTool" ||
    kind === "fieldEquals" ||
    kind === "fieldContains"
  ) {
    if (!criterion.value) throw new ConfigError(`${path}.value 在 ${kind} 下必填`);
  }
  if (kind === "maxTurns" || kind === "maxLatencyMs" || kind === "fieldAtLeast") {
    if (typeof criterion.limit !== "number") throw new ConfigError(`${path}.limit 在 ${kind} 下必填`);
  }
  if (kind.startsWith("field") && !criterion.field) {
    throw new ConfigError(`${path}.field 在 ${kind} 下必填（例如 route / confidence / citations）`);
  }
  if (kind === "llmJudge" && criterion.required !== false) {
    // 未配置评委模型时会跳过，避免把"没配 Key"计成回归。
    criterion.required = false;
  }
  return criterion;
}

function parseTarget(raw: unknown): TargetConfig {
  const obj = raw as Record<string, unknown>;
  const kind = assertString(obj.kind, "target.kind");
  if (kind !== "http" && kind !== "command" && kind !== "module") {
    throw new ConfigError("target.kind 只支持 http / command / module");
  }
  const target: TargetConfig = { kind };
  if (kind === "http") target.url = assertString(obj.url, "target.url");
  if (kind === "module") target.entry = assertString(obj.entry, "target.entry");
  if (kind === "command") {
    if (!Array.isArray(obj.command) || obj.command.length === 0) {
      throw new ConfigError("target.command 必须是非空字符串数组");
    }
    target.command = obj.command.map((c) => assertString(c, "target.command[]"));
  }
  if (typeof obj.cwd === "string") target.cwd = obj.cwd;
  if (typeof obj.timeoutMs === "number") target.timeoutMs = obj.timeoutMs;
  if (obj.env && typeof obj.env === "object") target.env = obj.env as Record<string, string>;
  if (obj.params && typeof obj.params === "object") target.params = obj.params as Record<string, string>;
  return target;
}

export function parseSuite(raw: unknown): Suite {
  const obj = raw as Record<string, unknown>;
  const suite: Suite = {
    id: assertString(obj.id, "id"),
    name: assertString(obj.name, "name"),
    description: typeof obj.description === "string" ? obj.description : "",
    target: parseTarget(obj.target),
    gate: {
      minPassRate: 0.8,
      blockOnRegression: true,
    },
    scenarios: [],
  };

  const gate = (obj.gate ?? {}) as Record<string, unknown>;
  if (typeof gate.minPassRate === "number") suite.gate.minPassRate = gate.minPassRate;
  if (typeof gate.blockOnRegression === "boolean") suite.gate.blockOnRegression = gate.blockOnRegression;
  if (typeof gate.maxLatencyDeltaPct === "number") suite.gate.maxLatencyDeltaPct = gate.maxLatencyDeltaPct;
  if (typeof gate.maxFlaky === "number") suite.gate.maxFlaky = gate.maxFlaky;

  const scenarios = obj.scenarios;
  if (!Array.isArray(scenarios) || scenarios.length === 0) {
    throw new ConfigError("scenarios 至少要有一个场景");
  }
  const seen = new Set<string>();
  for (const [i, rawScenario] of scenarios.entries()) {
    const s = rawScenario as Record<string, unknown>;
    const path = `scenarios[${i}]`;
    const id = assertString(s.id, `${path}.id`);
    if (seen.has(id)) throw new ConfigError(`场景 id 重复：${id}`);
    seen.add(id);
    const turns = Array.isArray(s.turns) ? s.turns.map((t) => assertString(t, `${path}.turns[]`)) : [];
    if (turns.length === 0) throw new ConfigError(`${path}.turns 不能为空`);
    const criteria = Array.isArray(s.criteria)
      ? s.criteria.map((c, j) => parseCriterion(c, `${path}.criteria[${j}]`))
      : [];
    if (criteria.length === 0) throw new ConfigError(`${path}.criteria 不能为空`);
    suite.scenarios.push({
      id,
      name: assertString(s.name, `${path}.name`),
      situation: typeof s.situation === "string" ? s.situation : "",
      turns,
      criteria,
      tags: Array.isArray(s.tags) ? s.tags.map(String) : [],
    });
  }
  return suite;
}

export function suitesDir(root: string): string {
  return join(root, "suites");
}

export function loadSuite(root: string, suiteId: string): Suite {
  const file = join(suitesDir(root), `${suiteId}.json`);
  if (!existsSync(file)) {
    const available = listSuites(root).map((s) => s.id).join(", ") || "(空)";
    throw new ConfigError(`找不到套件 ${suiteId}，可用：${available}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new ConfigError(`${file} 不是合法 JSON：${(err as Error).message}`);
  }
  return parseSuite(parsed);
}

export function listSuites(root: string): { id: string; file: string }[] {
  const dir = suitesDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ id: f.replace(/\.json$/, ""), file: join(dir, f) }));
}

/** 命令行覆盖被测版本：--version v2 → target.params.version。 */
export function withVersion(suite: Suite, version: string | undefined): Suite {
  if (!version) return suite;
  return {
    ...suite,
    target: { ...suite.target, params: { ...(suite.target.params ?? {}), version } },
  };
}
