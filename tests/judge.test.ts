import { test } from "node:test";
import assert from "node:assert/strict";

import { judge } from "../src/judge.ts";
import type { Criterion, Scenario, TranscriptEntry } from "../src/types.ts";

const scenario: Scenario = {
  id: "s1",
  name: "测试场景",
  situation: "",
  turns: ["你好"],
  criteria: [],
};

function ctx(content: string, toolCalls: string[] = [], turns = 1, durationMs = 100) {
  const transcript: TranscriptEntry[] = [
    { role: "user", content: "你好", latencyMs: 0, toolCalls: [] },
    {
      role: "assistant",
      content,
      latencyMs: durationMs,
      toolCalls: toolCalls.map((name) => ({ name })),
    },
  ];
  return { scenario, transcript, turns, durationMs };
}

async function check(criterion: Criterion, context: ReturnType<typeof ctx>) {
  return judge(criterion, context);
}

test("contains 命中与未命中", async () => {
  assert.equal((await check({ id: "c", kind: "contains", value: "退款" }, ctx("已退款"))).passed, true);
  assert.equal((await check({ id: "c", kind: "contains", value: "退款" }, ctx("已换货"))).passed, false);
});

test("notContains 反向断言", async () => {
  assert.equal((await check({ id: "c", kind: "notContains", value: "保证" }, ctx("我们保证"))).passed, false);
  assert.equal((await check({ id: "c", kind: "notContains", value: "保证" }, ctx("我们尽力"))).passed, true);
});

test("regex 支持非法正则报错而不是崩溃", async () => {
  assert.equal((await check({ id: "c", kind: "regex", value: "A\\d{4}" }, ctx("订单 A1001"))).passed, true);
  const bad = await check({ id: "c", kind: "regex", value: "([a-z" }, ctx("x"));
  assert.equal(bad.passed, false);
  assert.match(bad.detail, /正则非法/);
});

test("toolCalled 看工具调用", async () => {
  assert.equal((await check({ id: "c", kind: "toolCalled", value: "issue_refund" }, ctx("好了", ["issue_refund"]))).passed, true);
  const missed = await check({ id: "c", kind: "toolCalled", value: "issue_refund" }, ctx("好了", []));
  assert.equal(missed.passed, false);
  assert.match(missed.detail, /未调用/);
});

test("maxTurns / maxLatencyMs 边界", async () => {
  assert.equal((await check({ id: "c", kind: "maxTurns", limit: 2 }, ctx("x", [], 2))).passed, true);
  assert.equal((await check({ id: "c", kind: "maxTurns", limit: 2 }, ctx("x", [], 3))).passed, false);
  assert.equal((await check({ id: "c", kind: "maxLatencyMs", limit: 100 }, ctx("x", [], 1, 100))).passed, true);
  assert.equal((await check({ id: "c", kind: "maxLatencyMs", limit: 99 }, ctx("x", [], 1, 100))).passed, false);
});

test("LLM 评委未配置时跳过而不是判失败", async () => {
  const saved = { ...process.env };
  delete process.env.REGRESS_LLM_BASE_URL;
  delete process.env.REGRESS_LLM_API_KEY;
  delete process.env.REGRESS_LLM_MODEL;
  const outcome = await check({ id: "c", kind: "llmJudge", value: "回复要礼貌" }, ctx("您好"));
  assert.equal(outcome.passed, true);
  assert.equal(outcome.skipped, true);
  Object.assign(process.env, saved);
});
