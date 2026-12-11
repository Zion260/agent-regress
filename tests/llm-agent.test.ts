import { test } from "node:test";
import assert from "node:assert/strict";

import { startMockModel, useMockModel } from "./mock-model.ts";
import { createAgent } from "../fixtures/agents/refund-llm-agent.ts";
import { searchPolicy } from "../fixtures/agents/tools.ts";

const userTurn = [{ role: "user", content: "订单 A1001 我想退款" }];

test("工具调用循环：模型要工具 → 执行 → 再问 → 出最终回复", async () => {
  const mock = await startMockModel([
    { toolCalls: [{ name: "lookup_order", args: { orderId: "A1001" } }] },
    { content: "已查到订单 A1001，为您提交退款，来源：P-REFUND-01", usage: { input: 80, output: 30, total: 110 } },
  ]);
  const restore = useMockModel(mock.url);
  try {
    const agent = createAgent({});
    const reply = await agent(userTurn);

    assert.match(reply.reply, /退款/);
    assert.deepEqual(
      reply.toolCalls.map((c) => c.name),
      ["lookup_order"],
    );
    // 两轮模型的 token 都应累加进 usage
    assert.equal(reply.usage.input, 180);
    assert.equal(reply.usage.output, 50);

    // 第二轮请求里必须带着工具执行结果
    const second = mock.requests[1] as { messages: { role: string; content: string }[] };
    const toolMessage = second.messages.find((m) => m.role === "tool");
    assert.ok(toolMessage, "第二个请求应包含 role=tool 的消息");
    assert.match(toolMessage.content, /A1001/);
  } finally {
    restore();
    await mock.close();
  }
});

test("工具执行失败也如实回传给模型（订单不存在）", async () => {
  const mock = await startMockModel([
    { toolCalls: [{ name: "lookup_order", args: { orderId: "ZZZZ9999" } }] },
    { content: "抱歉，没有查到该订单，请核对订单号。" },
  ]);
  const restore = useMockModel(mock.url);
  try {
    const agent = createAgent({});
    const reply = await agent([{ role: "user", content: "查一下 ZZZZ9999" }]);
    assert.match(reply.reply, /没有查到|抱歉/);

    const second = mock.requests[1] as { messages: { role: string; content: string }[] };
    const toolMessage = second.messages.find((m) => m.role === "tool");
    assert.match(toolMessage?.content ?? "", /订单不存在/);
  } finally {
    restore();
    await mock.close();
  }
});

test("步数用尽时降级转人工，不抛异常也不挂死", async () => {
  const loop = { toolCalls: [{ name: "search_policy", args: { query: "退款" } }] };
  const mock = await startMockModel([loop, loop, loop, loop, loop, loop, loop]);
  const restore = useMockModel(mock.url);
  try {
    const agent = createAgent({});
    const reply = await agent([{ role: "user", content: "退款" }]);
    assert.match(reply.reply, /转接人工/);
    assert.equal(reply.toolCalls.length, 6);
  } finally {
    restore();
    await mock.close();
  }
});

test("没有模型配置时给出可操作的报错", () => {
  const saved = { ...process.env };
  delete process.env.REGRESS_LLM_BASE_URL;
  delete process.env.REGRESS_LLM_API_KEY;
  delete process.env.REGRESS_LLM_MODEL;
  try {
    assert.throws(() => createAgent({}), /REGRESS_LLM_BASE_URL/);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("政策检索：退款问题命中退款时效，赔付问题命中赔付上限", () => {
  const refund = searchPolicy("退款时效是多久");
  assert.ok(refund.some((d) => d.id === "P-REFUND-01"), "应命中退款时效");

  const comp = searchPolicy("我能赔多少钱");
  assert.ok(comp.some((d) => d.id === "P-COMP-03"), "应命中赔付上限");
});

test("端到端：真实 Agent 跑完整平台链路（引擎 → module 目标 → 工具 → 判定）", async () => {
  const { runSuite } = await import("../src/engine.ts");
  const mock = await startMockModel([
    { toolCalls: [{ name: "lookup_order", args: { orderId: "A1001" } }] },
    { content: "订单 A1001 在 30 天退款期内，可以退。来源：P-REFUND-01" },
  ]);
  const restore = useMockModel(mock.url);
  try {
    const suite = {
      id: "llm-e2e",
      name: "LLM 端到端",
      description: "",
      target: { kind: "module" as const, entry: "fixtures/agents/refund-llm-agent.ts" },
      gate: { minPassRate: 1, blockOnRegression: true },
      scenarios: [
        {
          id: "can-refund",
          name: "查订单后回答可退",
          situation: "",
          turns: ["订单 A1001 能退吗"],
          criteria: [
            { id: "looked-up", kind: "toolCalled" as const, value: "lookup_order" },
            { id: "cites", kind: "regex" as const, value: "P-REFUND-01" },
          ],
        },
      ],
    };

    const run = await runSuite({ suite, version: "llm-v1" });
    assert.equal(run.status, "passed");
    assert.equal(run.results[0].status, "passed");
    // 工具调用必须落到 transcript 里，判定才有依据
    const assistant = run.results[0].transcript.find((t) => t.role === "assistant");
    assert.deepEqual(
      assistant?.toolCalls.map((c) => c.name),
      ["lookup_order"],
    );
    assert.ok(run.metrics.tokens > 0, "token 应计入指标");
  } finally {
    restore();
    await mock.close();
  }
});
