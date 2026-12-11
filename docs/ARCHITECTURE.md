# agent-regress 架构说明

本文记录**为什么这样分层**，以及**在哪里扩展**。产品用法见 [README](../README.md)。

## 1. 分层

```
             ┌──────────────────────────────────────────────┐
  输入        │ suites/*.json  →  config.ts（解析 + 校验）    │
             └───────────────────────┬──────────────────────┘
                                     ▼
             ┌──────────────────────────────────────────────┐
  执行        │ engine.ts                                    │
             │   ├─ simulator.ts  产出用户台词               │
             │   ├─ target.ts     调用被测 Agent             │
             │   └─ judge.ts      逐条判定                   │
             └───────────────────────┬──────────────────────┘
                                     ▼  Run（纯数据）
             ┌──────────────────────────────────────────────┐
  判定        │ diff.ts  基线对比 / flaky / 门禁决策           │
             └───────────────────────┬──────────────────────┘
                     ┌───────────────┴───────────────┐
                     ▼                               ▼
             ┌───────────────┐               ┌───────────────┐
  输出        │ store.ts      │               │ report.ts     │
             │ SQLite 持久化  │               │ 终端/JUnit/MD │
             └───────┬───────┘               └───────────────┘
                     ▼
             ┌───────────────┐   ┌───────────────┐
             │ server.ts     │──▶│ ui.ts         │
             │ HTTP 路由      │   │ 服务端渲染看板 │
             └───────────────┘   └───────────────┘
```

关键原则：**`engine.ts` 只产出 `Run` 这份纯数据**，不写库、不打印、不做门禁判断。这样同一份执行结果可以同时喂给 CLI、看板、JUnit、未来的 PR 注释，不会出现"CLI 和网页判定不一致"。

## 2. 数据流（一次 run）

1. `config.ts` 读 `suites/<id>.json`，做结构校验（重复 id、未知判定类型、缺 `value` 等），失败抛 `ConfigError`；
2. `--version` 覆盖 `target.params.version`（同一套件跑不同版本，靠这一条）；
3. 逐个场景执行：`simulator.next()` → 用户台词 → `target.send(messages)` → 追加到 transcript；
4. 场景结束后用 `judge.ts` 逐条判定，`required` 全通过才算 passed；
5. `computeMetrics()` 聚合通过率、P95 单轮时延、token；
6. `store.saveRun()` 落库（整份 Run 存 JSON，索引列单独冗余）；
7. `diffRuns()` 与基线逐场景比较，`decideGate()` 给出 pass/warn/block；
8. `report.ts` 输出；`cli.ts` 用 `block` 决定退出码。

## 3. 关键设计决策

### ADR-001 零运行时依赖

**背景**：项目的说服力在于"拿过去就能用"。LangWatch 那套需要 pnpm 单仓 + Postgres + ClickHouse + Redis + Go + Python，评审者装不起来就不会用。

**决策**：只用 Node 标准库。

**代价**：没有 ORM、没有 Web 框架、看板不能是 SPA。**收益**：`node src/cli.ts` 即可运行，代码可读性高，交接成本低。

### ADR-002 TypeScript 直跑，无构建

Node 24 的类型剥离只支持**可擦除语法**：不能用 `enum`、`namespace`、参数属性。所有类型用 `type` / `interface` / 字面量联合表达。

**收益**：没有 `dist/`、没有 sourcemap、没有"改了没生效"。**代价**：不能用 TS 的运行时特性（装饰器、`enum`）。

### ADR-003 存储用 JSON payload + 索引列

**背景**：Run 的结构会随判定类型、指标扩展而变，用关系表建模要频繁迁移。

**决策**：`runs` 表存 `payload TEXT`（整份 Run），另冗余 `suite_id / version / created_at / status / pass_rate` 五列用于查询与排序。

**代价**：不能对 transcript 做 SQL 聚合。**收益**：零迁移，历史数据永远可读。这是"单机工具"的合理取舍——真要聚合时，数据在 JSON 里，随时可导出。

### ADR-004 判定与门禁分离

判定（`criteria`）属于**场景**：这个场景的正确行为是什么。
门禁（`gate`）属于**套件**：这次提交能不能合。

同一个场景（"必须提到 30 天政策"）可以长期不变，而门禁阈值（"通过率 ≥ 84%"）随团队成熟度调整。混在一起会导致"为了过门禁去改断言"，这是质量体系腐化的起点。

### ADR-005 flaky 只在同版本内比较

**问题**：跨版本比较会把"v2 改坏了"误判成"flaky"。

**决策**：`recentScenarioResults(suiteId, version)` 只取**同一版本标签**的历史运行；同一场景既通过又失败（≥3 次记录）才算 flaky。

**残留问题**：版本标签靠人打（`--version pr-123`），打错就会误判。彻底的解法是绑定 commit sha，但那就需要 git 集成，超出单机工具范围。

### ADR-006 三种 target，而不是一种

- `module`：同仓 TS Agent，同进程，最快；
- `command`：任何语言，进程隔离，最通用；
- `http`：已部署服务，最贴近线上。

三者输出同一份 `TargetReply`，因此判定、指标、门禁完全复用。切换接入方式只改 `target` 一段配置。

### ADR-007 时延漂移需要绝对阈值

3ms → 4ms 是 +33%，但毫无意义。因此 drift 判定要求 **相对涨幅超阈值 且 绝对增量 ≥ 50ms**。

## 4. 扩展点

| 想做什么 | 改哪里 | 说明 |
| --- | --- | --- |
| 新增判定类型 | `types.ts` 的 `CriterionKind` + `config.ts` 的 `CRITERION_KINDS` + `judge.ts` 的 `switch` | 三处都要加，否则配置能写但执行报"未知类型" |
| 新增接入方式 | `types.ts` 的 `TargetKind` + `target.ts` 实现类 + `createTarget` | 例如 WebSocket、gRPC、Kafka |
| 新增报告格式 | `report.ts` 加 `toXxx()`，`cli.ts` 加对应 flag | 例如 SARIF、GitHub PR 注释 |
| 新增指标 | `engine.ts` 的 `computeMetrics()` + `metrics.ts` 类型 + `diff.ts` 的指标表 | 指标必须在 baseline 与 current 两侧都算得出 |
| 换存储 | `store.ts` 的 `Store` 接口 | 方法签名已是领域语义（saveRun/getRun/getBaseline），换 Postgres 只改实现 |
| 加 UI 页面 | `server.ts` 加路由 + `ui.ts` 加渲染函数 | 页面是纯函数 `data → html`，易于测试 |

## 5. 与 LangWatch 代码的概念映射

如果之后要接回 LangWatch 的生态，对应关系如下：

| 本项目 | LangWatch | 差异 |
| --- | --- | --- |
| `Scenario.turns` | `modules/scenario` 的 `situation` + 模拟用户 | 本项目默认脚本化，可切 LLM |
| `Criterion` | `instant-eval` 的判定 / `evaluator` | 本项目内置规则判定 + 可选 LLM 评委 |
| `Run` | `scenario run` + `run plan` | 本项目把 Run 当基线比较单位 |
| `Baseline` | run plan 的历史对比 | 本项目提升为一等对象 |
| `Gate` | 无直接对应（CI 里自行判断） | 本项目的核心产出 |
| `Target` | `target`（HTTP / 连接器 / 平台） | 本项目多一个同进程 `module` |

## 6. 不做什么

- **不做追踪**：不采集 span、不做 trace 树。要看链路去用 LangWatch。
- **不做评测器市场**：判定只保留可解释的规则 + 一个通用 LLM 评委。
- **不做多租户**：单机工具，一个 SQLite 文件即一个实例。
- **不做 Agent 编排**：被测 Agent 自己负责多 Agent 协作，平台只发消息收回复。
