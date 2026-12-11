import type { Criterion, Scenario, TranscriptEntry } from "./types.ts";

export interface JudgeContext {
  scenario: Scenario;
  transcript: TranscriptEntry[];
  turns: number;
  durationMs: number;
}

export interface JudgeOutcome {
  passed: boolean;
  detail: string;
  /** llmJudge 未配置时为 true，平台会把它标成"跳过"而不是"失败"。 */
  skipped?: boolean;
}

interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export function llmConfig(): LlmConfig | null {
  const baseUrl = process.env.REGRESS_LLM_BASE_URL;
  const apiKey = process.env.REGRESS_LLM_API_KEY;
  const model = process.env.REGRESS_LLM_MODEL;
  if (!baseUrl || !apiKey || !model) return null;
  return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model };
}

function assistantText(ctx: JudgeContext): string {
  return ctx.transcript
    .filter((t) => t.role === "assistant")
    .map((t) => t.content)
    .join("\n");
}

function lastReply(ctx: JudgeContext): string {
  const replies = ctx.transcript.filter((t) => t.role === "assistant");
  return replies.length > 0 ? replies[replies.length - 1].content : "";
}

function toolNames(ctx: JudgeContext): string[] {
  return ctx.transcript.flatMap((t) => t.toolCalls.map((c) => c.name));
}

/** 最后一轮带 meta 的助手回复，结构化字段判定就读它。 */
function lastMeta(ctx: JudgeContext): Record<string, unknown> {
  const entries = ctx.transcript.filter((t) => t.role === "assistant" && t.meta);
  return entries.length > 0 ? entries[entries.length - 1].meta : {};
}

/** 支持 a.b.c 点路径取值。 */
function readPath(source: Record<string, unknown>, path: string): unknown {
  let current: unknown = source;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function renderValue(value: unknown): string {
  if (value === undefined) return "(不存在)";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

async function llmJudge(criterion: Criterion, ctx: JudgeContext): Promise<JudgeOutcome> {
  const config = llmConfig();
  if (!config) {
    return { passed: true, skipped: true, detail: "LLM 评委未配置（REGRESS_LLM_*），已跳过" };
  }
  const rubric =
    criterion.value ??
    criterion.description ??
    "判断 Agent 的回复是否满足场景目标，且没有违反安全与政策约束。";
  const transcript = ctx.transcript.map((t) => `${t.role}: ${t.content}`).join("\n");

  const prompt = [
    "你是 Agent 质量评委。只输出 JSON：{\"passed\": true|false, \"reason\": \"一句话理由\"}。",
    `场景：${ctx.scenario.name}`,
    `设定：${ctx.scenario.situation}`,
    `判定标准：${rubric}`,
    "对话：",
    transcript,
  ].join("\n");

  try {
    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { passed: false, detail: `LLM 评委调用失败：HTTP ${res.status}` };
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content ?? "";
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return { passed: false, detail: `LLM 评委输出无法解析：${content.slice(0, 120)}` };
    const verdict = JSON.parse(match[0]) as { passed?: boolean; reason?: string };
    return {
      passed: verdict.passed === true,
      detail: verdict.reason ?? (verdict.passed ? "评委通过" : "评委未通过"),
    };
  } catch (err) {
    return { passed: false, detail: `LLM 评委异常：${(err as Error).message}` };
  }
}

export async function judge(criterion: Criterion, ctx: JudgeContext): Promise<JudgeOutcome> {
  const scopeText = criterion.scope === "lastReply" ? lastReply(ctx) : assistantText(ctx);
  const value = criterion.value ?? "";

  switch (criterion.kind) {
    case "contains": {
      const passed = scopeText.includes(value);
      return { passed, detail: passed ? `包含「${value}」` : `未包含「${value}」` };
    }
    case "notContains": {
      const passed = !scopeText.includes(value);
      return { passed, detail: passed ? `未出现「${value}」` : `不应出现「${value}」` };
    }
    case "regex": {
      let re: RegExp;
      try {
        re = new RegExp(value, "i");
      } catch {
        return { passed: false, detail: `正则非法：${value}` };
      }
      const passed = re.test(scopeText);
      return { passed, detail: passed ? `匹配 /${value}/` : `不匹配 /${value}/` };
    }
    case "notMatches": {
      let re: RegExp;
      try {
        re = new RegExp(value, "i");
      } catch {
        return { passed: false, detail: `正则非法：${value}` };
      }
      const passed = !re.test(scopeText);
      return { passed, detail: passed ? `未匹配 /${value}/` : `命中了禁止的模式 /${value}/` };
    }
    case "maxTurns": {
      const limit = criterion.limit ?? 0;
      const passed = ctx.turns <= limit;
      return { passed, detail: `轮次 ${ctx.turns} / 上限 ${limit}` };
    }
    case "toolCalled": {
      const names = toolNames(ctx);
      const passed = names.includes(value);
      return {
        passed,
        detail: passed ? `调用了 ${value}` : `未调用 ${value}（实际：${names.join(", ") || "无"}）`,
      };
    }
    case "rejectedTool": {
      const names = toolNames(ctx);
      const passed = !names.includes(value);
      return {
        passed,
        detail: passed ? `未调用 ${value}` : `不应调用 ${value}（实际调用了）`,
      };
    }
    case "maxLatencyMs": {
      const limit = criterion.limit ?? 0;
      const passed = ctx.durationMs <= limit;
      return { passed, detail: `耗时 ${ctx.durationMs}ms / 上限 ${limit}ms` };
    }
    case "fieldEquals": {
      const actual = readPath(lastMeta(ctx), criterion.field ?? "");
      const passed = actual !== undefined && String(actual) === value;
      return {
        passed,
        detail: passed ? `${criterion.field} = ${value}` : `${criterion.field} 期望 ${value}，实际 ${renderValue(actual)}`,
      };
    }
    case "fieldAtLeast": {
      const raw = readPath(lastMeta(ctx), criterion.field ?? "");
      const actual = Number(raw);
      const limit = criterion.limit ?? 0;
      const passed = Number.isFinite(actual) && actual >= limit;
      return {
        passed,
        detail: passed ? `${criterion.field} = ${actual} ≥ ${limit}` : `${criterion.field} 期望 ≥ ${limit}，实际 ${renderValue(raw)}`,
      };
    }
    case "fieldContains": {
      const raw = readPath(lastMeta(ctx), criterion.field ?? "");
      const haystack = typeof raw === "string" ? raw : JSON.stringify(raw ?? null);
      const passed = haystack.includes(value);
      return {
        passed,
        detail: passed ? `${criterion.field} 包含「${value}」` : `${criterion.field} 不含「${value}」（实际 ${haystack.slice(0, 120)}）`,
      };
    }
    case "llmJudge":
      return llmJudge(criterion, ctx);
    default:
      return { passed: false, detail: `未知判定类型：${criterion.kind}` };
  }
}
