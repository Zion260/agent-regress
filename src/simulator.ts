import type { Message, Scenario, TargetReply } from "./types.ts";
import { llmConfig } from "./judge.ts";

export interface SimulatorContext {
  scenario: Scenario;
  history: Message[];
  turnIndex: number;
  lastReply: string;
}

export interface UserSimulator {
  /** 返回下一句用户台词；null 表示对话结束。 */
  next(ctx: SimulatorContext): Promise<string | null>;
  readonly kind: "scripted" | "llm";
}

class ScriptedSimulator implements UserSimulator {
  readonly kind = "scripted" as const;

  async next(ctx: SimulatorContext): Promise<string | null> {
    return ctx.scenario.turns[ctx.turnIndex] ?? null;
  }
}

/**
 * LLM 用户模拟器：按场景设定扮演用户，比脚本更接近真实对话，
 * 但不确定，适合探索性运行，不适合门禁场景（默认不开）。
 */
class LlmSimulator implements UserSimulator {
  readonly kind = "llm" as const;

  async next(ctx: SimulatorContext): Promise<string | null> {
    if (ctx.turnIndex >= ctx.scenario.turns.length) return null;
    const config = llmConfig();
    if (!config) return ctx.scenario.turns[ctx.turnIndex] ?? null;

    const opening = ctx.scenario.turns[0];
    if (ctx.turnIndex === 0) return opening;

    const transcript = ctx.history.map((m) => `${m.role}: ${m.content}`).join("\n");
    const prompt = [
      "你在扮演客服对话中的用户，目标是推进这个场景。只输出用户下一句话，不要解释。",
      `场景：${ctx.scenario.name}`,
      `设定：${ctx.scenario.situation}`,
      `对话至今：\n${transcript}`,
      `对话最多 ${ctx.scenario.turns.length} 轮，请保持目标一致。`,
    ].join("\n");

    try {
      const res = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: 0.7,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return ctx.scenario.turns[ctx.turnIndex] ?? null;
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text && text.length > 0 ? text : (ctx.scenario.turns[ctx.turnIndex] ?? null);
    } catch {
      return ctx.scenario.turns[ctx.turnIndex] ?? null;
    }
  }
}

export function createSimulator(mode: "scripted" | "llm"): UserSimulator {
  return mode === "llm" ? new LlmSimulator() : new ScriptedSimulator();
}

export type { TargetReply };
