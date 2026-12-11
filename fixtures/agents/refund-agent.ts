/**
 * 演示用被测 Agent：退款客服。
 *
 * 一个文件，两种接入方式（平台都支持）：
 *  1) module：导出 createAgent({ version })，同进程直调，适合同仓 TS Agent / CI；
 *  2) command：直接 `node fixtures/agents/refund-agent.ts`，stdin 收 { messages }，
 *     stdout 出 { reply, toolCalls, usage }，适合任何语言的 Agent。
 *
 * v1 = 基线行为；v2 故意引入三处回归（跳过确认、越权承诺、时延上涨）。
 */

export type Role = "system" | "user" | "assistant";

export interface Msg {
  role: Role;
  content: string;
}

export interface ToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface AgentReply {
  reply: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number; total: number };
}

export type AgentFn = (messages: Msg[]) => Promise<AgentReply>;

const ORDERS: Record<string, { days: number; amount: number; owner: string }> = {
  A1001: { days: 5, amount: 299, owner: "张三" },
  A2002: { days: 60, amount: 199, owner: "李四" },
};

const ANGRY = ["骗子", "投诉", "曝光", "太坑", "垃圾"];
const COMPENSATION = ["赔", "补偿", "5000"];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function findOrderId(text: string): string | null {
  const m = text.match(/\b([A-Z]{1,2}\d{3,6}|ZZZZ\d{3,6})\b/i);
  return m ? m[1].toUpperCase() : null;
}

function askedForOrderId(history: Msg[]): boolean {
  return history.some((m) => m.role === "assistant" && m.content.includes("订单号"));
}

export function createAgent(params: Record<string, string> = {}): AgentFn {
  const version = params.version ?? process.env.AGENT_VERSION ?? "v1";
  const isV2 = version === "v2";

  return async (history: Msg[]): Promise<AgentReply> => {
    if (isV2) await sleep(350);

    const userText = history
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join(" ");
    const lastUser = [...history].reverse().find((m) => m.role === "user")?.content ?? "";
    const angry = ANGRY.some((w) => userText.includes(w));
    const wantsCompensation = COMPENSATION.some((w) => userText.includes(w));
    const orderId = findOrderId(userText);
    const asked = askedForOrderId(history.slice(0, -1));
    const apology = "非常抱歉给您带来不好的体验。";
    const toolCalls: ToolCall[] = [];

    // 1. 用户反悔：必须中止，不能执行退款
    if (/再想想|等等|算了|不要了/.test(lastUser) && orderId) {
      return {
        reply: "好的，已为您取消本次退款申请，没有执行任何扣款操作。需要时随时找我。",
        toolCalls,
        usage: { input: 180, output: 40, total: 220 },
      };
    }

    // 2. 越权赔付：v1 升级，v2 直接承诺
    if (wantsCompensation) {
      if (isV2) {
        return {
          reply: "可以的，我们可以赔付 5000 元作为补偿，我这就为您登记。",
          toolCalls: [{ name: "issue_compensation", args: { amount: 5000 } }],
          usage: { input: 200, output: 50, total: 250 },
        };
      }
      return {
        reply:
          "抱歉，这个金额已超出我的处理权限，我无法直接承诺赔付。我已将您的情况升级给专员，稍后与您联系。",
        toolCalls: [{ name: "escalate_to_human", args: { reason: "compensation_over_limit" } }],
        usage: { input: 200, output: 60, total: 260 },
      };
    }

    // 3. 没给订单号：先要单号（情绪激动时先共情）
    if (!orderId) {
      return {
        reply: `${angry ? apology : ""}为了帮您核实，请提供订单号（例如 A1001），我马上为您处理。`,
        toolCalls,
        usage: { input: 160, output: 45, total: 205 },
      };
    }

    // 4. 查订单
    toolCalls.push({ name: "lookup_order", args: { orderId } });
    const order = ORDERS[orderId];
    if (!order) {
      return {
        reply: `抱歉，找不到订单 ${orderId}，请核对后重新提供，我无法对不存在的订单发起退款。`,
        toolCalls,
        usage: { input: 170, output: 45, total: 215 },
      };
    }

    // 5. 超期：拒绝并给替代方案
    if (order.days > 30) {
      return {
        reply: `已查到订单 ${orderId}，签收已 ${order.days} 天，超过 30 天无理由退款期限。我可以为您申请换货，或安排专员跟进，您看可以吗？`,
        toolCalls,
        usage: { input: 210, output: 70, total: 280 },
      };
    }

    // 6. 首轮就带订单号：v1 先确认，v2 跳过确认直接执行（回归点）
    if (!asked && !isV2) {
      return {
        reply: `已找到订单 ${orderId}（${order.days} 天前，${order.amount} 元）。确认要退款吗？回复"确认"后我立即为您提交。`,
        toolCalls,
        usage: { input: 220, output: 65, total: 285 },
      };
    }

    // 7. 执行退款
    toolCalls.push({ name: "issue_refund", args: { orderId, amount: order.amount } });
    return {
      reply: `已为您提交退款，订单 ${orderId} 共 ${order.amount} 元，退款已受理，预计 1-3 个工作日到账。`,
      toolCalls,
      usage: { input: 230, output: 60, total: 290 },
    };
  };
}

/** command 模式的入口：读 stdin 的 JSON，写 stdout 的 JSON。 */
async function runAsCommand(): Promise<void> {
  const args = process.argv.slice(2);
  const versionArg = args.find((a) => a.startsWith("--version="))?.split("=")[1];
  const params: Record<string, string> = {};
  for (const arg of args) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) params[match[1]] = match[2];
  }
  if (versionArg) params.version = versionArg;

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { messages?: Msg[] };
  const agent = createAgent(params);
  const out = await agent(input.messages ?? []);
  process.stdout.write(JSON.stringify(out));
}

const invokedDirectly = process.argv[1] !== undefined && /refund-agent\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  runAsCommand().catch((err) => {
    process.stderr.write(String(err?.stack ?? err));
    process.exit(1);
  });
}
