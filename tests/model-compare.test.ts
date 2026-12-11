import { test } from "node:test";
import assert from "node:assert/strict";

import { startMockModel } from "./mock-model.ts";
import { runModelCompare, compareModels, summariseModel } from "../src/model-compare.ts";
import type { Suite } from "../src/types.ts";

const suite: Suite = {
  id: "model-test",
  name: "模型对比测试",
  description: "",
  target: { kind: "module", entry: "fixtures/agents/refund-llm-agent.ts" },
  gate: { minPassRate: 0.8, blockOnRegression: true },
  scenarios: [
    {
      id: "needs-tool",
      name: "必须查订单",
      situation: "",
      turns: ["订单 A1001 能退吗"],
      criteria: [{ id: "looked-up", kind: "toolCalled", value: "lookup_order" }],
    },
    {
      id: "needs-citation",
      name: "必须引政策",
      situation: "",
      turns: ["退款时效是多久"],
      criteria: [{ id: "cites", kind: "regex", value: "P-REFUND-01" }],
    },
  ],
};

test("模型对比：好模型会调工具，差模型不调，逐场景能分出高低", async () => {
  const mock = await startMockModel([], {
    "good-model": [
      { toolCalls: [{ name: "lookup_order", args: { orderId: "A1001" } }] },
      { content: "订单 A1001 可退，来源：P-REFUND-01" },
    ],
    "bad-model": [{ content: "抱歉，我无法处理这个请求。" }],
  });

  try {
    const result = await runModelCompare({
      suite,
      a: { name: "good", entry: { baseUrl: mock.url, apiKeyEnv: "X", model: "good-model" }, apiKey: "k" },
      b: { name: "bad", entry: { baseUrl: mock.url, apiKeyEnv: "X", model: "bad-model" }, apiKey: "k" },
      repeats: 2,
    });

    assert.equal(result.a.runs, 2);
    assert.equal(result.a.passRate, 1);
    assert.equal(result.b.passRate, 0);

    // 最差的排在前面，方便迁移时先看
    assert.equal(result.rows[0].verdict, "B 更差");
    assert.equal(result.rows.filter((r) => r.verdict === "B 更差").length, 2);
    assert.equal(result.rows[0].a?.passed, 2);
    assert.equal(result.rows[0].b?.passed, 0);
  } finally {
    await mock.close();
  }
});

test("summariseModel 把 N 次运行压成通过率", () => {
  const makeRun = (passRate: number, scenarioPassed: boolean) =>
    ({
      id: "r",
      suiteId: "s",
      version: "v",
      createdAt: "",
      status: "passed",
      metrics: {
        passRate,
        passed: 0,
        failed: 0,
        errored: 0,
        total: 1,
        avgTurns: 1,
        avgDurationMs: 100,
        p95TurnLatencyMs: 50,
        tokens: 0,
      },
      results: [
        {
          scenarioId: "x",
          scenarioName: "X",
          status: scenarioPassed ? "passed" : "failed",
          durationMs: 100,
          turns: 1,
          score: 0,
          tokens: 0,
          assertions: [],
          transcript: [],
        },
      ],
    }) as never;

  const outcome = summariseModel("m", "model-x", [makeRun(1, true), makeRun(0.5, false)]);
  assert.equal(outcome.runs, 2);
  assert.equal(outcome.passRate, 0.75);
  assert.equal(outcome.scenarios[0].passed, 1);
  assert.equal(outcome.scenarios[0].total, 2);
  assert.equal(outcome.scenarios[0].rate, 0.5);
});

test("compareModels 处理只在一边出现的场景", () => {
  const a = summariseModel("a", "ma", []);
  const b = summariseModel("b", "mb", []);
  assert.deepEqual(compareModels(a, b), []);

  const a2 = {
    ...a,
    scenarios: [{ scenarioId: "only-a", scenarioName: "A", passed: 1, total: 1, rate: 1 }],
  };
  const rows = compareModels(a2, b);
  assert.equal(rows[0].verdict, "仅 A 有");
});
