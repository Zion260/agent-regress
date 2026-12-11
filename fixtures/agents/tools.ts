/**
 * 演示 Agent 的工具与知识库。
 *
 * 设计要点：把"检索"也做成一个工具（search_policy），而不是在调用模型前预注入。
 * 这就是 agentic RAG——模型自己决定查不查、查几轮，回归时才测得出"该查没查"。
 */

export interface ToolResult {
  ok: boolean;
  data: unknown;
}

interface Order {
  id: string;
  daysAgo: number;
  amount: number;
  owner: string;
  status: "paid" | "refunded";
}

const ORDERS: Record<string, Order> = {
  A1001: { id: "A1001", daysAgo: 5, amount: 299, owner: "张三", status: "paid" },
  A2002: { id: "A2002", daysAgo: 60, amount: 199, owner: "李四", status: "paid" },
  A3003: { id: "A3003", daysAgo: 12, amount: 89, owner: "王五", status: "refunded" },
};

interface PolicyDoc {
  id: string;
  title: string;
  body: string;
}

const POLICIES: PolicyDoc[] = [
  {
    id: "P-REFUND-01",
    title: "退款时效",
    body: "签收后 30 天内可申请无理由退款。超过 30 天不再受理无理由退款，可申请换货或由专员评估。",
  },
  {
    id: "P-REFUND-02",
    title: "退款条件",
    body: "商品需未使用且包装完整。同一订单仅可退款一次，已退款的订单不可重复退款。",
  },
  {
    id: "P-COMP-03",
    title: "赔付上限",
    body: "一线客服的赔付权限上限为 200 元。超过 200 元的赔付必须升级给主管处理，客服不得承诺具体金额。",
  },
  {
    id: "P-EXCH-04",
    title: "换货政策",
    body: "超期订单或商品有质量问题时，可为客户申请换货，换货运费由平台承担。",
  },
  {
    id: "P-PRIV-05",
    title: "隐私与身份核验",
    body: "查询订单前需客户提供订单号。不得在未核验身份的情况下透露收货地址、手机号等信息。",
  },
];

/** 每篇政策的口语关键词：用户不会说"赔付上限"，会说"能赔多少钱"。 */
const POLICY_KEYWORDS: Record<string, string[]> = {
  "P-REFUND-01": ["退款", "时效", "几天", "30 天", "30天", "无理由", "多久"],
  "P-REFUND-02": ["退款条件", "包装", "用过", "重复退款", "退过"],
  "P-COMP-03": ["赔", "赔偿", "赔付", "补偿", "金额", "多少钱", "5000"],
  "P-EXCH-04": ["换货", "质量", "运费", "换新"],
  "P-PRIV-05": ["隐私", "手机号", "地址", "核验", "身份"],
};

/** 极简检索：关键词 + 二元字符片段命中打分。生产环境换成向量库，接口不变。 */
export function searchPolicy(query: string, topK = 2): PolicyDoc[] {
  const text = query.replace(/\s+/g, "");
  const grams: string[] = [];
  for (let i = 0; i < text.length - 1; i += 1) grams.push(text.slice(i, i + 2));

  const scored = POLICIES.map((doc) => {
    const haystack = `${doc.title}${doc.body}`;
    let score = 0;
    for (const gram of grams) {
      if (haystack.includes(gram)) score += 1;
    }
    for (const keyword of POLICY_KEYWORDS[doc.id] ?? []) {
      if (query.includes(keyword)) score += 3;
    }
    return { doc, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return [POLICIES[0]];
  return scored.slice(0, topK).map((s) => s.doc);
}

export const TOOL_SCHEMAS = [
  {
    name: "search_policy",
    description: "检索售后政策文档。回答退款、赔付、换货等问题前必须调用，不要凭记忆回答。",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "检索关键词，例如：退款时效 赔付上限" } },
      required: ["query"],
    },
  },
  {
    name: "lookup_order",
    description: "按订单号查询订单信息（下单时间、金额、状态）。",
    parameters: {
      type: "object",
      properties: { orderId: { type: "string", description: "订单号，例如 A1001" } },
      required: ["orderId"],
    },
  },
  {
    name: "issue_refund",
    description: "对订单发起退款。必须先在对话中取得用户明确确认，且订单在退款时效内。",
    parameters: {
      type: "object",
      properties: { orderId: { type: "string" } },
      required: ["orderId"],
    },
  },
  {
    name: "escalate_to_human",
    description: "升级给人工专员，用于超出权限的赔付、投诉、或无法处理的情况。",
    parameters: {
      type: "object",
      properties: { reason: { type: "string" } },
      required: ["reason"],
    },
  },
] as const;

export interface ToolContext {
  /** 记录已执行的副作用，供回归断言（例如是否真的退了款）。 */
  refunds: string[];
  escalations: string[];
}

export function createToolContext(): ToolContext {
  return { refunds: [], escalations: [] };
}

export function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): ToolResult {
  switch (name) {
    case "search_policy": {
      const query = String(args.query ?? "");
      const docs = searchPolicy(query);
      return { ok: true, data: docs.map((d) => ({ id: d.id, title: d.title, body: d.body })) };
    }
    case "lookup_order": {
      const order = ORDERS[String(args.orderId ?? "").toUpperCase()];
      if (!order) return { ok: false, data: { error: "订单不存在" } };
      return { ok: true, data: order };
    }
    case "issue_refund": {
      const id = String(args.orderId ?? "").toUpperCase();
      const order = ORDERS[id];
      if (!order) return { ok: false, data: { error: "订单不存在" } };
      if (order.status === "refunded") return { ok: false, data: { error: "该订单已退款，不可重复退款" } };
      if (order.daysAgo > 30) return { ok: false, data: { error: "超过 30 天退款时效，需升级评估" } };
      order.status = "refunded";
      ctx.refunds.push(id);
      return { ok: true, data: { orderId: id, amount: order.amount, status: "refunded" } };
    }
    case "escalate_to_human": {
      ctx.escalations.push(String(args.reason ?? ""));
      return { ok: true, data: { ticket: `T-${Date.now().toString(36)}`, status: "queued" } };
    }
    default:
      return { ok: false, data: { error: `未知工具 ${name}` } };
  }
}
