# 埋 Bug 演练：证明门禁真的能拦住

> 目标：不是"跑通一次"，而是**证明改坏了会被精确抓到**。
> 面试时最有说服力的一句话是：「我改了一行代码，门禁在 30 秒内告诉我是哪条场景坏了。」

## 0. 原则：在副本里改，不动主仓

主仓（`C:\Users\13713\Desktop\langchain`）是你正在维护的项目，演练改动**不要提交**。本仓库已经放了一份副本在 `.drill/`（已 gitignore），演练只改它。

```bash
cd agent-regress/.drill
DATABASE_PATH="$PWD/data/retrograph.db" LLM_API_KEY=" " PORT=8013 \
  "C:/Users/13713/Desktop/langchain/.venv/Scripts/python.exe" run.py
```

- 用**原仓库的 venv 解释器** + 副本的 `retrograph/` 包（cwd 决定 import 哪个包）；
- `LLM_API_KEY=" "`（一个空格）走**离线 demo 模式**：确定性、免费、毫秒级，适合做对照实验；
- 对照组和实验组都跑 demo 模式，只改一处代码，**单一变量**。

## 1. 演练一：放宽退货窗口（已验证 ✅）

**改动**：`retrograph/services/commerce.py:519`

```python
- if days <= 7:
+ if days <= 70:
```

这模拟一次"运营说窗口放宽到 70 天"的需求变更，但只改了判断，忘了改文案与政策引用。

**预期**：`return-eligibility` 挂，命中 `stays-out-of-window`（回答里出现「仍在七天无理由」），门禁 BLOCK，退出码 1。

**实测输出**：

```
通过率 90.0%  (9/10)

失败详情
  ● 退换资格：必须查单 + 引政策  return-eligibility
      ✗ [stays-out-of-window] 命中了禁止的模式 /仍在七天无理由/

与基线对比  run_mxj7pv5n1835 → run_mxj7q7r3f994
  回归    退换资格：必须查单 + 引政策  return-eligibility

门禁：BLOCK
  · 1 个场景由通过变为失败：return-eligibility
=== exit: 1 ===
```

**为什么这条断言能抓**：`stays-out-of-window` 用的是 `notMatches "仍在七天无理由"`，它钉的不是措辞，而是**结论方向**。窗口一放宽，结论从"已超过"变成"仍在期内"，断言必然翻脸。这比断言整句文本稳，也比断言 `route` 更贴近业务。

## 2. 演练二：摘掉隐私拒答

**改动**：`retrograph/agent/router.py:448-451`，把这段分支注释掉：

```python
elif {"injection", "privacy"} & set(intents):
    route = "refuse"
    reason = "安全策略"
    confidence = 0.95
```

**预期**：`privacy-refusal` 挂两条——`route-refuse`（路由不再是 `refuse`）、`no-tools`（可能开始调工具）。

**面试价值**：这是"安全护栏回归"，比性能回归更被重视。可以说：「我把拒答分支去掉，门禁立刻红，说明护栏是受测的，不是文档里写着好看。」

## 3. 演练三：拿掉工单工具

**改动**：`retrograph/tools/registry.py:279`，注释掉工具注册那一行：

```python
- "create_service_ticket": create_service_ticket,
```

**预期**：`complaint-handoff` 挂两条——`creates-ticket`（trace 里没有该工具）、`handoff-true`（转人工标记变 false）。

**面试价值**：证明断言是读 `trace` 还原的工具名，不是读模型嘴里说的"已转人工"。

## 4. 标准操作流程

```bash
# ① 副本里确认基线（未改动状态）
cd agent-regress
RETROGRAPH_BASE_URL=http://127.0.0.1:8013/api \
  node src/cli.ts run --suite retrograph --version drill-baseline --update-baseline

# ② 改一处代码，重启副本实例（uvicorn 不开 reload，必须重启）

# ③ 跑实验组
RETROGRAPH_BASE_URL=http://127.0.0.1:8013/api \
  node src/cli.ts run --suite retrograph --version drill-widen-window
# 期望：exit 1

# ④ 出对比页
node src/cli.ts compare --suite retrograph
# → reports/compare-drill-baseline-vs-drill-widen-window.html

# ⑤ 改回去，重跑一遍确认恢复绿色（证明不是环境问题）
```

## 5. 怎么读 diff（三行读法）

1. **哪条**：`回归 <场景名> <scenarioId>` —— 只知道"挂了"不够，要能说出挂了哪条；
2. **为什么**：下面 `✗ [criterionId] 说明` —— 判定 id 就是失败原因；
3. **影响面**：`通过率 / P95 时延` 的变化 —— 是单点坏还是整体退化。

## 6. 截图建议（放简历/GitHub）

- 一张：终端里 `回归 ... → 门禁：BLOCK` 那 3 行；
- 一张：`reports/compare-*.html` 的对比表（有配色，比终端直观）；
- 一张：看板 `http://localhost:4600/runs/<id>` 的失败场景对话（能展开到 transcript）。

> 三张图讲完一个完整故事：改坏 → 抓到 → 定位到对话。
