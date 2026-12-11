import { test } from "node:test";
import assert from "node:assert/strict";

import { parseSuite, ConfigError } from "../src/config.ts";

const valid = {
  id: "s",
  name: "套件",
  target: { kind: "http", url: "http://localhost:1/agent" },
  gate: { minPassRate: 0.9 },
  scenarios: [
    {
      id: "a",
      name: "场景 A",
      turns: ["你好"],
      criteria: [{ id: "c1", kind: "contains", value: "你好" }],
    },
  ],
};

test("合法配置可以解析", () => {
  const suite = parseSuite(valid);
  assert.equal(suite.scenarios.length, 1);
  assert.equal(suite.gate.minPassRate, 0.9);
  assert.equal(suite.gate.blockOnRegression, true);
});

test("场景 id 重复报错", () => {
  const dup = { ...valid, scenarios: [valid.scenarios[0], valid.scenarios[0]] };
  assert.throws(() => parseSuite(dup), ConfigError);
});

test("未知判定类型报错", () => {
  const bad = {
    ...valid,
    scenarios: [{ ...valid.scenarios[0], criteria: [{ id: "c", kind: "magic", value: "x" }] }],
  };
  assert.throws(() => parseSuite(bad), /不支持/);
});

test("contains 缺少 value 报错", () => {
  const bad = {
    ...valid,
    scenarios: [{ ...valid.scenarios[0], criteria: [{ id: "c", kind: "contains" }] }],
  };
  assert.throws(() => parseSuite(bad), /value/);
});

test("llmJudge 默认非必选，避免没配 Key 就判回归", () => {
  const suite = parseSuite({
    ...valid,
    scenarios: [
      {
        ...valid.scenarios[0],
        criteria: [{ id: "judge", kind: "llmJudge", value: "要礼貌" }],
      },
    ],
  });
  assert.equal(suite.scenarios[0].criteria[0].required, false);
});
