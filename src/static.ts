import type { DiffReport, GateResult, Run } from "./types.ts";
import { escapeHtml, layout, statusPill } from "./ui.ts";

/** 两版并排对比页：A（基线）→ B（本次）。 */
export function renderCompare(runA: Run, runB: Run, diff: DiffReport, gate: GateResult | null): string {
  const label: Record<string, string> = {
    regression: "回归",
    fixed: "修复",
    "still-passing": "仍通过",
    "still-failing": "仍失败",
    new: "新增",
    removed: "移除",
  };
  const rows = diff.scenarios
    .map((s) => {
      const cls = s.delta === "regression" ? "failed" : s.delta === "fixed" ? "passed" : "neutral";
      return `<tr>
        <td>${escapeHtml(s.scenarioName)}<div class="muted mono">${escapeHtml(s.scenarioId)}</div></td>
        <td>${s.baselineStatus ? statusPill(s.baselineStatus) : `<span class="muted">-</span>`}</td>
        <td>${s.currentStatus ? statusPill(s.currentStatus) : `<span class="muted">-</span>`}</td>
        <td><span class="pill ${cls}">${label[s.delta]}</span></td>
      </tr>`;
    })
    .join("");

  const metrics = diff.metrics
    .map((m) => {
      const up = m.current > m.baseline;
      const cls = m.deltaPct === 0 ? "" : up ? "delta-up" : "delta-down";
      return `<tr>
        <td>${escapeHtml(m.label)}</td>
        <td class="num">${m.baseline}</td>
        <td class="num">${m.current}</td>
        <td class="num ${cls}">${m.deltaPct > 0 ? "+" : ""}${m.deltaPct}%${m.drift ? ` <span class="pill error">漂移</span>` : ""}</td>
      </tr>`;
    })
    .join("");

  const gateBlock = gate
    ? `<div class="card" style="margin-bottom:16px">
        <div class="row"><h3>门禁结论</h3>${
          gate.decision === "pass"
            ? `<span class="pill passed">PASS</span>`
            : gate.decision === "warn"
              ? `<span class="pill error">WARN</span>`
              : `<span class="pill failed">BLOCK</span>`
        }</div>
        <ul class="muted" style="margin:8px 0 0">${gate.reasons.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
      </div>`
    : "";

  return `<h1>配置对比</h1>
    <p class="sub">
      <b>A</b> <span class="mono">${escapeHtml(runA.version)}</span> ${statusPill(runA.status)} ${(runA.metrics.passRate * 100).toFixed(1)}%
      　→　
      <b>B</b> <span class="mono">${escapeHtml(runB.version)}</span> ${statusPill(runB.status)} ${(runB.metrics.passRate * 100).toFixed(1)}%
    </p>
    ${gateBlock}
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>场景</th><th>A</th><th>B</th><th>结论</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <h2>指标漂移</h2>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>指标</th><th class="num">A</th><th class="num">B</th><th class="num">变化</th></tr></thead>
        <tbody>${metrics}</tbody>
      </table>
    </div>`;
}

export interface IndexEntry {
  suiteId: string;
  name: string;
  file: string;
  passRate: number;
  version: string;
  status: Run["status"];
  decision: string;
  scenarios: number;
}

/** 全站汇总页：每个套件一张卡，链到各自详情。 */
export function renderIndex(entries: IndexEntry[]): string {
  const demo = process.env.REGRESS_SITE_DEMO === "1";
  const banner = demo
    ? `<div class="card" style="margin-bottom:20px;border-color:#3b4a63">
        <div class="row"><h3 style="margin:0">这是演示站点</h3><span class="pill neutral">CI 现场生成</span></div>
        <p class="muted" style="margin:10px 0 0;line-height:1.8">
          数据不是截图，是每次 push 后由 GitHub Actions 现场跑出来的。<br>
          下面的套件当前都是绿色；历史里还留着一次<b>被门禁拦下的回归</b>（refund 的 v2 版本），
          <a href="demo-regression.html">点这里看当时的 diff</a>。
        </p>
      </div>`
    : "";
  const cards = entries
    .map((e) => {
      const decisionClass = e.decision === "block" ? "failed" : e.decision === "warn" ? "error" : "passed";
      return `<div class="card">
        <div class="row">
          <h3><a href="${encodeURI(e.file)}">${escapeHtml(e.name)}</a></h3>
          ${statusPill(e.status)}
        </div>
        <div class="meta">${escapeHtml(e.suiteId)}　${e.scenarios} 个场景　最近版本 <span class="mono">${escapeHtml(e.version)}</span></div>
        <div class="row" style="margin-top:14px">
          <div>
            <div class="stat">${Math.round(e.passRate * 100)}<small class="muted" style="font-size:14px">%</small></div>
            <div class="meta">最近一次通过率</div>
          </div>
          <span class="pill ${decisionClass}">${e.decision.toUpperCase()}</span>
        </div>
      </div>`;
    })
    .join("");

  return `${banner}<h1>回归总览</h1>
    <p class="sub">所有套件的最近一次运行与门禁结论。点标题看单套件详情（含逐场景对话与判定）。</p>
    <div class="grid">${cards || `<div class="card muted">还没有运行记录</div>`}</div>`;
}

export function indexPage(entries: IndexEntry[]): string {
  return layout("回归总览", renderIndex(entries));
}

export function comparePage(runA: Run, runB: Run, diff: DiffReport, gate: GateResult | null): string {
  return layout(`对比 · ${runA.version} → ${runB.version}`, renderCompare(runA, runB, diff, gate));
}

export interface ModelCompareRow {
  scenarioId: string;
  scenarioName: string;
  a: { passed: number; total: number; rate: number } | undefined;
  b: { passed: number; total: number; rate: number } | undefined;
  verdict: string;
}

export interface ModelCompareView {
  suiteId: string;
  a: { name: string; model: string; runs: number; passRate: number; p95: number; avgDuration: number; avgTurns: number; avgToolCalls: number; avgAnswerChars: number };
  b: { name: string; model: string; runs: number; passRate: number; p95: number; avgDuration: number; avgTurns: number; avgToolCalls: number; avgAnswerChars: number };
  rows: ModelCompareRow[];
}

function rateCell(rate: { passed: number; total: number; rate: number } | undefined): string {
  if (!rate) return `<span class="muted">-</span>`;
  const pct = Math.round(rate.rate * 100);
  const cls = rate.rate >= 1 ? "passed" : rate.rate <= 0 ? "failed" : "error";
  return `<span class="pill ${cls}">${rate.passed}/${rate.total}</span> <span class="muted mono">${pct}%</span>`;
}

/** 模型迁移对比页：同一套场景跑两个模型，按场景出通过率。 */
export function renderModelCompare(view: ModelCompareView): string {
  const rows = view.rows
    .map((r) => {
      const cls =
        r.verdict === "B 更差" ? "failed" : r.verdict === "B 更好" ? "passed" : "neutral";
      return `<tr>
        <td>${escapeHtml(r.scenarioName)}<div class="muted mono">${escapeHtml(r.scenarioId)}</div></td>
        <td>${rateCell(r.a)}</td>
        <td>${rateCell(r.b)}</td>
        <td><span class="pill ${cls}">${escapeHtml(r.verdict)}</span></td>
      </tr>`;
    })
    .join("");

  const stat = (label: string, a: number, b: number, unit = ""): string =>
    `<tr><td>${label}</td><td class="num">${a}${unit}</td><td class="num">${b}${unit}</td><td class="num ${
      b > a ? "delta-up" : b < a ? "delta-down" : ""
    }">${b === a ? "持平" : b > a ? "↑" : "↓"}</td></tr>`;

  return `<h1>模型迁移对比</h1>
    <p class="sub">套件 <span class="mono">${escapeHtml(view.suiteId)}</span>　
      A = <b>${escapeHtml(view.a.name)}</b>（${escapeHtml(view.a.model)}，${view.a.runs} 次）
      B = <b>${escapeHtml(view.b.name)}</b>（${escapeHtml(view.b.model)}，${view.b.runs} 次）
    </p>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>指标</th><th class="num">A ${escapeHtml(view.a.name)}</th><th class="num">B ${escapeHtml(view.b.name)}</th><th class="num">变化</th></tr></thead>
        <tbody>
          ${stat("平均通过率", Math.round(view.a.passRate * 100), Math.round(view.b.passRate * 100), "%")}
          ${stat("平均轮次", view.a.avgTurns, view.b.avgTurns)}
          ${stat("平均工具调用", view.a.avgToolCalls, view.b.avgToolCalls)}
          ${stat("平均回答字数", view.a.avgAnswerChars, view.b.avgAnswerChars)}
          ${stat("P95 单轮时延", view.a.p95, view.b.p95, "ms")}
          ${stat("平均场景耗时", view.a.avgDuration, view.b.avgDuration, "ms")}
        </tbody>
      </table>
    </div>
    <h2>逐场景对比（越差的排越前）</h2>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>场景</th><th>A 通过</th><th>B 通过</th><th>结论</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

export function modelComparePage(view: ModelCompareView): string {
  return layout(`模型对比 · ${view.a.name} vs ${view.b.name}`, renderModelCompare(view));
}
