# 跨模型对比：换模型算不算高风险发布

> 数据日期：2026-12-14　模型：`deepseek-chat` vs `kimi-k3`（Kimi 免费档）
> 套件：`refund-llm`（5 条）+ `refund-hard`（3 条），共 8 条

## 一、结论：通过率没差异，行为有差异

| 指标 | deepseek-chat | kimi-k3 | 差异 |
| --- | --- | --- | --- |
| 通过率 | **8/8** | **8/8** | 无 |
| 平均回答字数 | 233 | 340 | **+46%** |
| `no-fabrication` 工具调用 | 1 次（只查订单） | 2 次（多查一次政策） | Kimi 更保守 |
| `multi-turn-memory` 工具调用 | 3 次（含 1 次重复检索） | 2 次 | DeepSeek 有多余动作 |

**这是本次最重要的一条结论**：两家模型都能过全部场景，但**行为不一致**。如果只拿"通过率"做选型，会得出"两家等价"的错误判断。

真正的选型依据应该是行为指标：回答长度（影响成本与阅读体验）、工具调用次数（影响时延与计费）、多余检索（浪费额度）。

## 二、迁移过程中撞到的三个兼容问题

这三个都是**真实发生**的，不是预想的：

| # | 现象 | 根因 | 处理 |
| --- | --- | --- | --- |
| 1 | `HTTP 404 Not found the model moonshot-v1-32k` | 账号未开通该档位，实际只有 `kimi-k3` / `kimi-k3.1-pro` | 用 `/v1/models` 查实际可用 id |
| 2 | `HTTP 400 invalid temperature: only 1 is allowed` | Kimi k3 温度被硬约束为 1，客户端默认 0 | `models.json` 支持声明 `temperature` |
| 3 | `HTTP 429 RPM limit, limit: 3` | 免费档每分钟 3 次；5 条场景连发瞬间超限 | 客户端按 `rpm` 排队 + 429 指数退避 |

**第 3 条尤其值得记**：一开始它伪装成"目标回复超时"，看起来像模型慢，实际是排队把场景拖超时了。如果不做归因，就会得出"Kimi 很慢/能力差"的错误结论。

## 三、时延为什么不可比

限流的排队等待发生在模型调用内部，被算进了单轮时延。所以 `kimi-k3` 的 P95（62s）里绝大部分是等待，不是推理。

工具已在输出中提示"配置了 RPM 限速的模型，其 P95 时延不可直接比较"。要比时延，得先提额度、去掉限速。

## 四、复现

```bash
export DEEPSEEK_API_KEY=sk-...
export MOONSHOT_API_KEY=sk-...

# 基础套件（需约 6-8 分钟，Kimi 有限流）
node src/cli.ts model-compare --suite refund-llm --a deepseek --b moonshot --runs 1

# 难场景（约 3-4 分钟）
node src/cli.ts model-compare --suite refund-hard --a deepseek --b moonshot --runs 1
```

产出：终端逐场景对比表 + `reports/model-compare-*.html`。

## 五、面试话术（可直接用）

> 「同一套 8 条场景跨两个模型跑回归，通过率都是 100%。但把行为指标拉出来看：Kimi 的回答平均长 46%，在订单查不到时还会多做一次政策检索；DeepSeek 在多轮场景里有一次多余检索。
> 所以我的结论是：**通过率不足以支撑模型选型**，得看行为指标。
> 迁移过程中还撞了三个兼容问题——模型 id 变更、temperature 被硬约束为 1、免费档 RPM 3 导致的假超时。这些都是不跑一次就发现不了的。」
