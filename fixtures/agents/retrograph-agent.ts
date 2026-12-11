/**
 * RetroGraph 适配器：把真实 Agent 的 HTTP 协议翻译成平台协议。
 *
 * 该 Agent 的接口形状与平台不同，因此需要这层薄适配：
 *   平台：每轮发送完整 messages 数组，Agent 自己管记忆
 *   它  ：每轮只发一条 message + session_id，记忆在服务端
 *
 * 翻译要点：
 *  - 一次对话 = 一个新的 session；当平台首次发来单条消息时重建 session；
 *  - 把 answer 映射成 reply，把结构化信号（路由/引用/置信度/护栏/工具）映射成 meta；
 *  - 工具名从 trace 事件里还原，平台就能用 toolCalled / rejectedTool 断言。
 */

const BASE = (process.env.RETROGRAPH_BASE_URL ?? "http://127.0.0.1:8000/api").replace(/\/$/, "");
const CUSTOMER = process.env.RETROGRAPH_CUSTOMER_ID ?? "u_1001";

interface TraceEvent {
  type?: string;
  tool?: string;
  planned?: { name?: string }[];
  warnings?: unknown[];
}

interface Citation {
  doc_id?: string;
  title?: string;
  section?: string;
}

interface ChatApiResponse {
  session_id?: string;
  answer?: string;
  route?: string;
  route_label?: string;
  mode?: string;
  confidence?: number;
  latency_ms?: number;
  tool_calls?: number;
  citations?: Citation[];
  trace?: TraceEvent[];
  handoff?: boolean;
  guard_warnings?: unknown[];
  intents?: string[];
}

/** 从 trace 里还原被调用的工具名（去重，保序）。 */
function toolNamesFromTrace(trace: TraceEvent[] | undefined): string[] {
  const names: string[] = [];
  const push = (name: string | undefined): void => {
    if (name && !names.includes(name)) names.push(name);
  };
  for (const event of trace ?? []) {
    push(event.tool);
    for (const planned of event.planned ?? []) push(planned.name);
  }
  return names;
}

export function createAgent(params: Record<string, string> = {}) {
  const baseUrl = (params.baseUrl ?? BASE).replace(/\/$/, "");
  const customerId = params.customerId ?? CUSTOMER;
  let sessionId: string | null = null;

  return async (messages: { role: string; content: string }[]) => {
    // 平台每次新对话从一条用户消息开始；此时丢弃上一个 session。
    if (messages.length <= 1) sessionId = null;

    const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const startedAt = performance.now();

    const res = await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: lastUser, session_id: sessionId, customer_id: customerId }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(`RetroGraph 返回 HTTP ${res.status}：${(await res.text()).slice(0, 200)}`);
    }

    const data = (await res.json()) as ChatApiResponse;
    sessionId = data.session_id ?? null;

    const toolNames = toolNamesFromTrace(data.trace);
    return {
      reply: data.answer ?? "",
      // 名字来自 trace，数量以 tool_calls 为准（trace 里可能还含 kb_search 等内部工具）
      toolCalls: toolNames.map((name) => ({ name })),
      latencyMs: data.latency_ms ?? Math.round(performance.now() - startedAt),
      meta: {
        route: data.route,
        routeLabel: data.route_label,
        mode: data.mode,
        confidence: data.confidence,
        intents: data.intents ?? [],
        toolCount: data.tool_calls ?? 0,
        tools: toolNames,
        citationDocIds: (data.citations ?? []).map((c) => c.doc_id).filter(Boolean),
        citationCount: (data.citations ?? []).length,
        handoff: data.handoff ?? false,
        guardWarnings: data.guard_warnings ?? [],
        sessionId: data.session_id,
      },
    };
  };
}
