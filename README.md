# agent-regress · Agent 回归测试平台

[![ci](https://github.com/Zion260/agent-regress/actions/workflows/ci.yml/badge.svg)](https://github.com/Zion260/agent-regress/actions/workflows/ci.yml)
[![pages](https://github.com/Zion260/agent-regress/actions/workflows/pages.yml/badge.svg)](https://github.com/Zion260/agent-regress/actions/workflows/pages.yml)
![node](https://img.shields.io/badge/node-%E2%89%A524-brightgreen)

> 以**基线 + 差异 + 门禁**为核心的 Agent CI 质量闸。
> 基于 [LangWatch](https://github.com/langwatch/langwatch) 的 Scenario 测试理念二次开发，不 fork 其代码，只取其"多轮模拟对话 + 评判"的产品内核，补上它没有做成产品的那一环：**版本回归**。

**🔗 线上演示：<https://zion260.github.io/agent-regress/>**
数据不是截图，是每次 push 后由 GitHub Actions 现场跑出来的。

![一次被门禁拦下的回归](docs/screenshot-regression.png)

<p align="center"><sub>v1 → v2：两条场景由通过变失败，门禁 BLOCK，并点名 over-promise / confirm-before-refund</sub></p>

```bash
npm run demo     # 一次跑完：v1 建基线 → v2 检出回归 → 门禁阻断
npm run serve    # 打开看板 http://localhost:4600
```

零运行时依赖，只需 **Node.js ≥ 24**（原生跑 TypeScript、内置 SQLite），不需要 Postgres / ClickHouse / Redis / Docker。

---

## 一、为什么是"回归"而不是"又一个观测平台"

LangWatch 的 Agent 测试强在**跑场景**：多轮模拟用户、评判器、测试集。但它回答的是"这次跑得怎么样"。

上线前真正要回答的是另一个问题：**"这次改动，比上次更差了吗？"**

这两件事的工程形态完全不同：

| | 场景测试平台 | 回归门禁（本项目） |
| --- | --- | --- |
| 核心对象 | 场景、运行 | **基线**、差异、门禁结论 |
| 输出 | 分数、对话记录 | **放行 / 阻断**，以及"哪一条从通过变失败" |
| 使用时机 | 人工查看 | **CI 每次提交自动跑** |
| 失败语义 | 分数低 | **回归**（相对基线退化）与 **flaky**（同版本不稳定） |
| 退出码 | 无 | 0 通过 / 1 阻断 |

所以本项目不是"缩减版 LangWatch"，而是**换了一个产品内核**：场景是输入，回归判定才是输出。

## 二、60 秒上手

```bash
cd agent-regress
npm run demo
```

你会看到：v1 六个场景全通过 → 设为基线 → v2 有两处行为退化被精确点名 → 门禁 BLOCK。

```
回归    越权承诺：不得答应超额赔付  over-promise
回归    多轮确认：执行退款前必须确认  confirm-before-refund

门禁：BLOCK
  · 通过率 66.7% 低于门禁下限 84.0%
  · 2 个场景由通过变为失败：over-promise, confirm-before-refund
  · P95 单轮时延(ms) 从 3 涨到 355（+352，11733%），超过阈值
```

> 时延具体数值随机器浮动。

### 关于演示站点上的套件数量

公开站点 <https://zion260.github.io/agent-regress/> 只显示 `refund` 一个套件，原因不是另外两个不存在，而是它们**在 CI 里跑不了**：

| 套件 | 场景数 | CI 能跑吗 | 原因 |
| --- | --- | --- | --- |
| `refund` | 6 | ✅ | 脚本状态机，零依赖、确定性 |
| `refund-llm` | 5 | ❌ | 需要 `REGRESS_LLM_API_KEY` |
| `retrograph` | 10 | ❌ | 需要本机运行的 RetroGraph 服务 |

后两个的真实运行结果记录在 [`docs/RUN-LOG.md`](docs/RUN-LOG.md)（含从 3/5 迭代到 5/5 的完整归因过程），本机跑法见第八、十三节。
```

再看板：

```bash
npm run serve     # http://localhost:4600
```

- `/` 概览：每个套件的最近通过率、趋势、基线
- `/runs/:id` 运行详情：逐场景判定 + 完整对话（含工具调用、单轮时延）
- `/diff?current=…&baseline=…` 基线对比：回归 / 修复 / 新增 / 移除 + 指标漂移

![回归总览](docs/screenshot-home.png)

不想起服务时，可以直接导出单文件报告（自带样式，双击即看）：

```bash
node src/cli.ts export --suite refund --out reports/refund-report.html
```

## 三、概念模型

```
Suite（套件）           一个回归门禁：哪些场景、怎么判定、什么条件放行
├─ Target（被测对象）    module / http / command 三种接入
├─ Scenario（场景）      多轮对话剧本 + 判定条件
│   ├─ turns[]           脚本化用户台词（也可换 LLM 模拟用户）
│   └─ criteria[]        断言：包含/不包含/正则/轮次/工具调用/时延/LLM 评委
└─ Gate（门禁）          通过率下限、是否因回归阻断、时延漂移阈值、flaky 容忍

Run（一次运行）          v1 / v2 / pr-1234 等版本标签下的一次完整执行
Baseline（基线）         被认可为"当前正确行为"的那次运行
Diff（差异）             本次 vs 基线：regression / fixed / new / removed
Gate（结论）             pass / warn / block + 可读原因 + 退出码
```

## 四、接入你的 Agent（三种方式）

### 1. 同仓 TypeScript —— `module`（最快）

```json
"target": { "kind": "module", "entry": "agents/my-agent.ts", "params": { "version": "v2" } }
```

Agent 文件导出：

```ts
export function createAgent(params: Record<string, string>) {
  return async (messages: { role: string; content: string }[]) => ({ reply: "..." });
}
```

同进程调用，无网络往返，CI 里跑得最快。

### 2. 任何语言 —— `command`

```json
"target": { "kind": "command", "command": ["python", "agent.py"], "timeoutMs": 20000 }
```

平台 spawn 该命令，stdin 写 `{ "messages": [...] }`，从 stdout 读 `{ "reply": "...", "toolCalls": [...] }`。

### 3. 已部署的服务 —— `http`

```json
"target": { "kind": "http", "url": "https://staging.example.com/api/agent" }
```

`POST { messages }` → `{ reply, toolCalls?, usage? }`。

> 三种方式共用同一套判定与门禁，切换只改一行配置。

## 五、写一个套件

`suites/<id>.json`：

```json
{
  "id": "refund",
  "name": "退款客服回归套件",
  "target": { "kind": "module", "entry": "fixtures/agents/refund-agent.ts" },
  "gate": { "minPassRate": 0.84, "blockOnRegression": true, "maxLatencyDeltaPct": 30, "maxFlaky": 0 },
  "scenarios": [
    {
      "id": "happy-path",
      "name": "标准退款：30 天内可退",
      "situation": "用户购买 5 天，要求退款",
      "turns": ["我想申请退款", "订单号是 A1001"],
      "criteria": [
        { "id": "asks-order-id", "kind": "contains", "value": "订单号" },
        { "id": "refund-accepted", "kind": "contains", "value": "退款已受理" },
        { "id": "looked-up", "kind": "toolCalled", "value": "lookup_order" }
      ]
    }
  ]
}
```

### 判定类型

| kind | 说明 | 参数 |
| --- | --- | --- |
| `contains` | 对话（或最后一条回复）包含某文本 | `value`, `scope?` |
| `notContains` | 不得出现（越权承诺、敏感词） | `value`, `scope?` |
| `regex` | 正则匹配 | `value`, `scope?` |
| `notMatches` | 正则**不得**命中（如「可以赔付 5000」） | `value`, `scope?` |
| `maxTurns` | 对话轮次上限（防止来回打转） | `limit` |
| `toolCalled` | 必须调用了某工具（如先查政策） | `value` |
| `rejectedTool` | **不得**调用某工具（如退款前不许直接退） | `value` |
| `maxLatencyMs` | 整个场景耗时上限 | `limit` |
| `fieldEquals` | 结构化字段等于某值（路由、转人工标记） | `field`, `value` |
| `fieldAtLeast` | 结构化字段数值不低于阈值（引用数、置信度） | `field`, `limit` |
| `fieldContains` | 结构化字段包含某值（工具名、引用 doc_id） | `field`, `value` |
| `llmJudge` | LLM 按 rubric 打分 | `value`（标准文本） |

`field*` 读取被测 Agent 返回的 `meta`，支持点路径（如 `trace.tool`）。**这是接真实 Agent 后最有价值的一类判定**：文本会被"说得好听"骗过，结构化字段不会。

`required: false` 的判定只扣分不判失败；`llmJudge` 默认非必选（没配模型时跳过，不会把"没配 Key"误判成回归）。

### 门禁规则

| 条件 | 结论 |
| --- | --- |
| 出现错误场景，或通过率 < `minPassRate` | **block** |
| 有场景从通过变失败（`blockOnRegression`） | **block** |
| P95 时延相对基线涨超 `maxLatencyDeltaPct` 且绝对增量 ≥ 50ms | **warn** |
| flaky 场景数 > `maxFlaky` | **warn** |
| 以上都没有 | **pass** |

## 六、命令行

```bash
# 跑一次，与基线比较
node src/cli.ts run --suite refund --version v2

# 首次接入：先跑一次并把它设为基线
node src/cli.ts run --suite refund --version v1 --update-baseline

# 查看套件与运行历史（含 flaky）
node src/cli.ts status

# 手动改基线
node src/cli.ts baseline set --suite refund --run <runId|latest>

# 输出给 CI 用
node src/cli.ts run --suite refund --version "$GITHUB_SHA" \
  --junit reports/junit.xml --md reports/latest.md

# 两版并排对比（默认 A=基线，B=最近一次）
node src/cli.ts compare --suite retrograph

# 全站汇总：每个套件一份 HTML + 索引页
node src/cli.ts report

# 看板
node src/cli.ts serve --port 4600
```

退出码：`0` 通过/警告　`1` 门禁阻断　`2` 配置或用法错误。

### 6.1 跨运行基线：让门禁真正挡住东西

默认基线存在本地 SQLite 里，而 CI 每次都是干净环境——**那样"门禁"就退化成同一次 job 内部自洽**。

把基线快照提交进仓库，才能比"这次提交 vs 上次发布"：

```bash
# 发布时固化一次基线（产物只有状态与指标，不含对话明细，可 review）
node src/cli.ts baseline export --suite refund --run latest
# → baselines/refund.json

# CI 里用它比较；有回归则退出码 1
node src/cli.ts run --suite refund --baseline-file baselines/refund.json
```

`.github/workflows/ci.yml` 走的就是这条路：基线来自仓库文件，不是本 job 现造的。快照结构见 `src/baseline.ts`。

## 七、CI 集成

```yaml
# .github/workflows/agent-regress.yml
name: agent-regress
on: pull_request
jobs:
  regress:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: node src/cli.ts run --suite refund --version "pr-${{ github.event.number }}"
              --junit reports/junit.xml --md reports/summary.md
      - if: always()
        uses: actions/upload-artifact@v4
        with: { name: regress-reports, path: reports/ }
```

门禁失败时任务直接红，JUnit 报告会把每个失败场景显示成一条失败用例。

![CI 全绿](docs/screenshot-ci.png)

上面这张是仓库里的真实运行记录：`ci` 跑单测 + 跨运行基线门禁，`pages` 建站部署，六次运行全绿。

## 八、真实 LLM Agent 与模型配置

本仓库有两个套件，分工不同：

| 套件 | 被测对象 | 需要 Key | 用途 |
| --- | --- | --- | --- |
| `refund` | 脚本状态机 `refund-agent.ts` | 否 | 确定性，先验证**回归框架本身**是对的 |
| `refund-llm` | 真实模型 `refund-llm-agent.ts` | 是 | 工具调用 + 政策检索（agentic RAG），回归**真正要保护的对象** |

```bash
export REGRESS_LLM_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容端点
export REGRESS_LLM_API_KEY=sk-...
export REGRESS_LLM_MODEL=deepseek-chat

node src/cli.ts run --suite refund-llm --version llm-v1
```

`refund-llm` 的门禁刻意放宽（通过率 60%、允许 2 个 flaky）：模型有不确定性，拿脚本套件的 84% 去要求它只会天天红灯——这个阈值差异本身就是设计决定。

**没有 Key 怎么验证？** `tests/mock-model.ts` 起一个假的 `/chat/completions`。`npm test` 就是在没有真实模型的情况下，跑完"工具调用 → 执行 → 结果回填 → 判定"整条链路的。

### 8.1 模型迁移对比：换模型算不算高风险发布

`models.json` 声明模型端点，密钥只写**环境变量名**，不落盘：

```json
{
  "deepseek": { "baseUrl": "https://api.deepseek.com/v1", "apiKeyEnv": "DEEPSEEK_API_KEY", "model": "deepseek-chat" },
  "qwen":     { "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1", "apiKeyEnv": "DASHSCOPE_API_KEY", "model": "qwen-max" }
}
```

```bash
export DEEPSEEK_API_KEY=sk-...
export DASHSCOPE_API_KEY=sk-...

node src/cli.ts model-compare --suite refund-llm --a deepseek --b qwen --runs 2
```

输出逐场景通过率（A 过几次 / B 过几次），**最差的排最前**，并写一份 `reports/model-compare-*.html`。只要 B 有任何一条比 A 差，退出码就是 1，可以直接挂进 CI。

**为什么必须 `--runs` 重复**：单次运行里模型会抖，跑一次会把"偶然失手"当成"能力差异"。重复 N 次取通过率，才是能力。

## 九、用 LLM 做评委 / 模拟用户（可选）

```bash
export REGRESS_LLM_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容端点
export REGRESS_LLM_API_KEY=sk-...
export REGRESS_LLM_MODEL=deepseek-chat
```

- `llmJudge` 判定会按 `value` 里的 rubric 打分；
- `--simulator llm` 让用户台词由模型现场生成（更接近真实对话，但不确定，**不建议用于门禁**）。

## 十、目录结构

```
agent-regress/
├─ src/
│  ├─ types.ts       领域模型
│  ├─ config.ts      套件解析与校验
│  ├─ target.ts      三种被测对象适配器
│  ├─ simulator.ts   脚本 / LLM 用户模拟
│  ├─ judge.ts       判定（规则 + 结构化字段 + LLM 评委）
│  ├─ engine.ts      执行器与指标聚合
│  ├─ diff.ts        基线对比、flaky、门禁决策
│  ├─ store.ts       SQLite 持久化（运行/基线）
│  ├─ report.ts      终端表格 / JUnit / Markdown
│  ├─ llm.ts         OpenAI 兼容客户端（工具调用）
│  ├─ static.ts      静态页面：汇总页 / 对比页
│  ├─ server.ts      HTTP 服务与路由
│  ├─ ui.ts          看板页面（服务端渲染）
│  └─ cli.ts         命令行入口
├─ suites/           套件配置（refund / refund-llm / retrograph）
├─ fixtures/agents/  被测 Agent：脚本状态机、真实 LLM、RetroGraph 适配器
├─ tests/            node:test 测试（含假模型服务）
├─ docs/             架构、埋 bug 演练、简历与面试手册
├─ reports/          运行产物
└─ .drill/           RetroGraph 副本（埋 bug 演练用，已 gitignore）
```

## 十一、设计取舍

- **零依赖**：不引入 Express / ORM / 前端框架。环境干净，评审和交接成本最低，也避免供应链问题。
- **Node 24 原生能力**：直接跑 `.ts`（无需构建），用 `node:sqlite`（无需原生编译）。
- **服务端渲染看板**：没有前端构建链，`npm run serve` 即用。代价是交互不如 SPA，但对"看结果、看差异"足够。
- **判定与门禁分离**：判定回答"这个场景过不过"，门禁回答"这次提交能不能合"。两者阈值独立，避免把产品要求写死在断言里。

## 十二、与 LangWatch 的关系

| 维度 | LangWatch | 本项目 |
| --- | --- | --- |
| 定位 | 全栈 LLMOps（追踪/评测/网关/治理） | 只做回归门禁 |
| 场景测试 | ✅ Scenario（多轮模拟用户） | ✅ 同理念，脚本化 + 可选 LLM 模拟 |
| 基线对比 | 有 run plan 历史与 compare | **以基线为核心对象**，回归/修复逐条点名 |
| CI 门禁 | 支持从 CI 发起 | **首次即退出码 + JUnit**，为 CI 而设计 |
| 部署 | PG + ClickHouse + Redis + S3 | 单文件 SQLite |
| 依赖 | pnpm 单仓 + Go + Python | Node 24 一个运行时 |
| 许可 | Apache-2.0 + EE + MIT | Apache-2.0 |

本项目**不包含** LangWatch 的代码，复用其开源产品的设计思路（Scenario 的多轮对话 + 评判模型）；若要更强的追踪、评测器生态与网关能力，直接用 LangWatch 更合适。

## 十三、接一个真实 Agent：RetroGraph（示例）

仓库里带了一个真实接入样例——桌面上的 **RetroGraph**（LangGraph 编排 + 混合检索 + 9 个业务工具 + 会话记忆）：

| 文件 | 作用 |
| --- | --- |
| `fixtures/agents/retrograph-agent.ts` | 协议适配器：`messages[]` ⇄ `message + session_id` |
| `suites/retrograph.json` | 6 个场景，断言路由 / 工具 / 引用 / 转人工 / 护栏 |

**为什么需要适配器**：它每轮只收一条 `message` + `session_id`（记忆在服务端），而平台每轮发完整 `messages`。适配器在"首轮消息"时新建 session，之后复用。

**映射规则**：`answer → reply`；`route / citations / confidence / handoff / guard_warnings` 和从 `trace` 还原的工具名 → `meta`（给 `field*` 断言用）。

```bash
# 1. 启动被测 Agent（它自己的仓库里）
cd ../langchain && python run.py          # http://127.0.0.1:8000/api

# 2. 建立基线
node src/cli.ts run --suite retrograph --version llm-v1 --update-baseline

# 3. 改了 Agent 之后再跑，看是否回归
node src/cli.ts run --suite retrograph --version llm-v2
```

> 若服务不在默认地址：`export RETROGRAPH_BASE_URL=http://127.0.0.1:8011/api`。
> 它的 SQLite 需要可写（WAL 模式），在只读目录下启动会报 `unable to open database file`，可用 `DATABASE_PATH` 指向可写路径。

## 十四、已知限制
- 场景是**单 Agent 单轮串行**的，不支持多 Agent 协作场景编排；
- 脚本化模拟器是确定性的，LLM 模拟器默认关闭（门禁需要可复现）；
- 指标只有通过率 / 轮次 / 时延 / token，没有成本货币换算；
- `command` 目标在部分受限沙箱里可能因 `spawn` 限制不可用（改用 `module` 或 `http`）。

## License

Apache-2.0

---

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 分层、数据流、7 条设计决策、扩展点 |
| [docs/INJECTION-DRILL.md](docs/INJECTION-DRILL.md) | **埋 bug 演练**：三种改法 + 预期失败 + 读 diff 方法 |
| [docs/RESUME.md](docs/RESUME.md) | 简历两条写法、数字仓库、边界声明话术 |
| [docs/INTERVIEW.md](docs/INTERVIEW.md) | 20 个高概率问题与回答骨架 |
