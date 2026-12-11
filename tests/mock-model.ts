/**
 * 假模型服务：模拟 OpenAI 兼容的 /chat/completions，用来在没有 API Key 的情况下
 * 测试 Agent 的工具调用循环（也让 CI 不花钱、不抖）。
 */

import { createServer } from "node:http";

export interface MockTurn {
  content?: string;
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  usage?: { input: number; output: number; total: number };
}

export interface MockModel {
  url: string;
  /** 已收到的请求体，用于断言"模型拿到了工具结果"。 */
  requests: unknown[];
  close(): Promise<void>;
}

export async function startMockModel(script: MockTurn[], perModel?: Record<string, MockTurn[]>): Promise<MockModel> {
  const requests: unknown[] = [];
  const cursors = new Map<string, number>();
  let index = 0;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
        requests.push(body);

        // 按请求里的 model 选择剧本：用来模拟"两个模型行为不同"。
        const requested = String((body as { model?: string }).model ?? "");
        const modelScript = perModel?.[requested];
        const cursor = cursors.get(requested) ?? 0;
        const turn = modelScript
          ? (modelScript[cursor % modelScript.length] ?? { content: "好的。" })
          : (script[Math.min(index, script.length - 1)] ?? { content: "好的。" });
        if (modelScript) cursors.set(requested, cursor + 1);
        index += 1;

        const message: Record<string, unknown> = { role: "assistant", content: turn.content ?? null };
        if (turn.toolCalls && turn.toolCalls.length > 0) {
          message.tool_calls = turn.toolCalls.map((call, i) => ({
            id: `call_${index}_${i}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          }));
        }
        const usage = turn.usage ?? { input: 100, output: 20, total: 120 };

        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: `mock-${index}`,
            choices: [{ index: 0, message, finish_reason: turn.toolCalls ? "tool_calls" : "stop" }],
            usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.total },
          }),
        );
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: String(err) } }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("mock server 启动失败");

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** 把环境变量指向假模型，返回还原函数。 */
export function useMockModel(url: string): () => void {
  const saved = {
    base: process.env.REGRESS_LLM_BASE_URL,
    key: process.env.REGRESS_LLM_API_KEY,
    model: process.env.REGRESS_LLM_MODEL,
  };
  process.env.REGRESS_LLM_BASE_URL = url;
  process.env.REGRESS_LLM_API_KEY = "test-key";
  process.env.REGRESS_LLM_MODEL = "mock-model";
  return () => {
    process.env.REGRESS_LLM_BASE_URL = saved.base;
    process.env.REGRESS_LLM_API_KEY = saved.key;
    process.env.REGRESS_LLM_MODEL = saved.model;
  };
}
