/**
 * 极简 OpenAI 兼容客户端：只做工具调用（function calling）需要的部分。
 *
 * 无依赖，任何 OpenAI 兼容端点都能用：DeepSeek / 通义 / Kimi / vLLM / Ollama。
 * 之所以自己写而不引 SDK：面试时能讲清楚"协议长什么样"，比会调库值钱。
 */

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCallOut {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens?: number;
  timeoutMs: number;
  /** 每分钟最多请求数；厂商免费档常见为 3。填了就在客户端排队，不靠 429 重试硬撞。 */
  rpm?: number;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCallOut[];
  usage: { input: number; output: number; total: number };
  raw: unknown;
}

export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelError";
  }
}

/** 从环境变量读模型配置；缺任何一项返回 null，由调用方决定怎么报错。 */
export function modelConfigFromEnv(params: Record<string, string> = {}): ModelConfig | null {
  const baseUrl = params.baseUrl ?? process.env.REGRESS_LLM_BASE_URL;
  const apiKey = params.apiKey ?? process.env.REGRESS_LLM_API_KEY;
  const model = params.model ?? process.env.REGRESS_LLM_MODEL;
  if (!baseUrl || !apiKey || !model) return null;
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    apiKey,
    model,
    // 回归要可复现：温度默认 0。
    temperature: params.temperature ? Number(params.temperature) : 0,
    maxTokens: params.maxTokens ? Number(params.maxTokens) : undefined,
    timeoutMs: params.timeoutMs ? Number(params.timeoutMs) : 60_000,
    rpm: params.rpm ? Number(params.rpm) : undefined,
  };
}

/** 每个 (baseUrl+model) 一份请求时间戳窗口，用于客户端限速。 */
const requestWindows = new Map<string, number[]>();

async function acquireSlot(config: ModelConfig): Promise<void> {
  if (!config.rpm || config.rpm <= 0) return;
  const key = `${config.baseUrl}|${config.model}`;
  const window = requestWindows.get(key) ?? [];
  requestWindows.set(key, window);

  for (;;) {
    const now = Date.now();
    while (window.length > 0 && now - window[0] >= 60_000) window.shift();
    if (window.length < config.rpm) {
      window.push(now);
      return;
    }
    const waitMs = 60_000 - (now - window[0]) + 100;
    console.error(`  [限速] 已用满 ${config.rpm} 次/分钟，等待 ${Math.round(waitMs / 1000)}s`);
    await sleep(waitMs);
  }
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postOnce(
  config: ModelConfig,
  body: Record<string, unknown>,
): Promise<{ status: number; text: string }> {
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  return { status: res.status, text: await res.text() };
}

/** 发一轮对话，返回助手消息（可能带 tool_calls）。 */
export async function chat(
  config: ModelConfig,
  messages: ChatMessage[],
  tools: ToolSchema[],
): Promise<ChatResult> {
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: config.temperature,
  };
  if (config.maxTokens) body.max_tokens = config.maxTokens;
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = "auto";
  }

  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await acquireSlot(config);
    let status: number;
    let text: string;
    try {
      const res = await postOnce(config, body);
      status = res.status;
      text = res.text;
    } catch (err) {
      lastError = `请求失败：${(err as Error).message}`;
      if (attempt < 3) await sleep(1000 * (attempt + 1));
      continue;
    }
    if (status >= 200 && status < 300) {
      return parseResult(text);
    }
    lastError = `HTTP ${status}：${text.slice(0, 300)}`;
    if (!RETRYABLE.has(status)) break;

    if (attempt < 3) {
      // 429 通常是厂商的分钟级限流（部分免费账号 RPM 只有个位数），
      // 按 2s / 6s / 18s 退避；其它可重试错误用短退避。
      const waitMs = status === 429 ? 2000 * 3 ** attempt : 500 * (attempt + 1);
      console.error(`  [重试] HTTP ${status}，${Math.round(waitMs / 1000)}s 后重试（${attempt + 1}/3）`);
      await sleep(waitMs);
    }
  }
  throw new ModelError(lastError);
}

function parseResult(text: string): ChatResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ModelError(`模型返回不是 JSON：${text.slice(0, 200)}`);
  }
  const choice = (data as { choices?: { message?: Record<string, unknown> }[] }).choices?.[0];
  const message = choice?.message;
  if (!message) throw new ModelError(`模型返回缺少 choices[0].message`);

  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls: ToolCallOut[] = rawCalls.map((call, index) => {
    const c = call as { id?: string; function?: { name?: string; arguments?: string } };
    const name = c.function?.name ?? "";
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(c.function?.arguments ?? "{}") as Record<string, unknown>;
    } catch {
      args = { _raw: c.function?.arguments ?? "" };
    }
    return { id: c.id ?? `call_${index}`, name, args };
  });

  const usageRaw = (data as { usage?: Record<string, number> }).usage ?? {};
  return {
    content: typeof message.content === "string" ? message.content : "",
    toolCalls,
    usage: {
      input: usageRaw.prompt_tokens ?? 0,
      output: usageRaw.completion_tokens ?? 0,
      total: usageRaw.total_tokens ?? 0,
    },
    raw: data,
  };
}
