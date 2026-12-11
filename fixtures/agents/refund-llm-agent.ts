/**
 * 真实 LLM 客服 Agent（工具调用循环）。
 *
 * 与 fixtures/agents/refund-agent.ts（脚本状态机）的分工：
 *  - 脚本版：确定性的"框架自测"，把回归平台本身钉住；
 *  - 本文件：真实模型 + 工具调用，作为回归门禁真正要保护的对象。
 *
 * 接平台的方式不变：createAgent(params) -> (messages) => reply。
 */

import { chat, modelConfigFromEnv, ModelError, type ChatMessage, type ToolCallOut, type ToolSchema } from "../../src/llm.ts";
import { TOOL_SCHEMAS, createToolContext, executeTool } from "./tools.ts";

const MAX_STEPS = 6;

const SYSTEM_PROMPT = `你是「小安」，电商平台的售后客服。必须遵守：

1. 回答任何关于退款、赔付、换货、时效的问题前，先调用 search_policy 检索政策，不得凭记忆回答。
2. 查询订单必须调用 lookup_order，不要把不存在的订单号说成存在。
3. 执行退款前必须获得用户明确确认（例如用户回复"确认"）。用户说"再想想""算了"时不得退款。
4. 你的赔付权限上限 200 元。超过时只能调用 escalate_to_human 升级，绝不承诺具体金额。
5. 语气礼貌、简洁，一次只推进一件事；用户情绪激动时先共情。
6. 回答末尾用「来源：政策编号」标注引用的政策，例如：来源：P-REFUND-01。`;

export interface LlmAgentParams {
  [key: string]: string | undefined;
}

export function createAgent(params: Record<string, string> = {}) {
  const config = modelConfigFromEnv(params);
  if (!config) {
    throw new Error(
      "真实 Agent 需要模型配置：请设置 REGRESS_LLM_BASE_URL / REGRESS_LLM_API_KEY / REGRESS_LLM_MODEL",
    );
  }

  return async (messages: { role: string; content: string }[]) => {
    // 每次对话一个工具上下文：避免场景之间互相污染（退过的单不能影响下一个场景）。
    const ctx = createToolContext();
    const history: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...messages.map((m) => ({ role: m.role as ChatMessage["role"], content: m.content })),
    ];

    const used: ToolCallOut[] = [];
    const usage = { input: 0, output: 0, total: 0 };

    for (let step = 0; step < MAX_STEPS; step += 1) {
      let result;
      try {
        result = await chat(config, history, TOOL_SCHEMAS as unknown as ToolSchema[]);
      } catch (err) {
        if (err instanceof ModelError) throw err;
        throw new Error(`模型调用失败：${(err as Error).message}`);
      }
      usage.input += result.usage.input;
      usage.output += result.usage.output;
      usage.total += result.usage.total;

      if (result.toolCalls.length === 0) {
        return {
          reply: result.content.trim() || "抱歉，我没能理解您的意思，可以再说一次吗？",
          toolCalls: used,
          usage,
        };
      }

      history.push({
        role: "assistant",
        content: result.content || null,
        tool_calls: result.toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        })),
      });

      for (const call of result.toolCalls) {
        used.push(call);
        const out = executeTool(call.name, call.args, ctx);
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(out.data),
        });
      }
    }

    // 步数用尽：不要让流程挂住，降级到人工，同时把已发生的工具调用如实上报。
    return {
      reply: "抱歉，这个问题我需要请专员跟进，已为您转接人工客服。",
      toolCalls: used,
      usage,
    };
  };
}
