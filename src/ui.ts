import type { DiffReport, GateResult, Run, ScenarioStatus } from "./types.ts";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
:root {
  --bg: #0d1117; --panel: #151b23; --panel-2: #1b232d; --line: #263041;
  --fg: #e6edf3; --muted: #8b98a9; --accent: #4f8cff;
  --pass: #2ea043; --fail: #e5534b; --warn: #d29922; --purple: #a371f7;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
header.top {
  display: flex; align-items: center; gap: 14px;
  padding: 14px 26px; border-bottom: 1px solid var(--line); background: #0b1017;
  position: sticky; top: 0; z-index: 5;
}
.logo { font-weight: 700; letter-spacing: .3px; font-size: 15px; }
.logo span { color: var(--accent); }
.badge { font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); }
main { max-width: 1180px; margin: 0 auto; padding: 26px; }
h1 { font-size: 21px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 26px 0 12px; color: var(--muted); font-weight: 600; letter-spacing: .4px; text-transform: uppercase; }
.sub { color: var(--muted); margin: 0 0 18px; font-size: 13px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px; }
.card h3 { margin: 0 0 6px; font-size: 15px; }
.card .meta { color: var(--muted); font-size: 12px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.stat { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
.pill { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 2px 9px; border-radius: 999px; font-weight: 600; }
.pill.passed { background: rgba(46,160,67,.14); color: #56d364; }
.pill.failed { background: rgba(229,83,75,.14); color: #ff7b72; }
.pill.error  { background: rgba(210,153,34,.14); color: #e3b341; }
.pill.regression { background: rgba(229,83,75,.14); color: #ff7b72; }
.pill.fixed { background: rgba(46,160,67,.14); color: #56d364; }
.pill.neutral { background: rgba(139,152,169,.12); color: var(--muted); }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--line); }
th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .3px; }
tr:last-child td { border-bottom: none; }
.num { font-variant-numeric: tabular-nums; text-align: right; }
.bar { height: 6px; border-radius: 999px; background: var(--panel-2); overflow: hidden; }
.bar > i { display: block; height: 100%; background: var(--pass); }
.turn { display: flex; gap: 10px; padding: 10px 0; border-bottom: 1px dashed var(--line); }
.turn:last-child { border-bottom: none; }
.who { flex: 0 0 64px; font-size: 12px; color: var(--muted); padding-top: 2px; }
.who.user { color: var(--accent); }
.bubble { background: var(--panel-2); border-radius: 8px; padding: 8px 12px; white-space: pre-wrap; flex: 1; }
.bubble.tool { border-left: 2px solid var(--purple); }
.tool-tag { display: inline-block; font-size: 11px; color: var(--purple); border: 1px solid rgba(163,113,247,.4); border-radius: 5px; padding: 0 6px; margin: 2px 4px 2px 0; }
details { border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; margin-bottom: 10px; background: var(--panel); }
summary { cursor: pointer; font-weight: 600; }
.muted { color: var(--muted); }
.mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
.kv { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.kv div span { display: block; color: var(--muted); font-size: 12px; }
.kv div b { font-size: 18px; font-variant-numeric: tabular-nums; }
.delta-up { color: var(--fail); }
.delta-down { color: var(--pass); }
footer { color: var(--muted); font-size: 12px; padding: 30px 26px; text-align: center; }
`;

export function layout(title: string, body: string, active = ""): string {
  const nav = [
    ["/", "概览"],
    ["/runs", "运行记录"],
  ]
    .map(([href, label]) => `<a href="${href}" ${active === href ? 'style="color:var(--fg)"' : ""}>${label}</a>`)
    .join("　");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · agent-regress</title>
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <div class="logo">agent<span>·</span>regress</div>
  <span class="badge">Agent 回归测试平台</span>
  <nav style="margin-left:auto" class="muted">${nav}</nav>
</header>
<main>${body}</main>
<footer>agent-regress · 基于 LangWatch 的 Scenario 测试理念二次开发 · 本地 SQLite 存储</footer>
</body>
</html>`;
}

export function statusPill(status: ScenarioStatus | Run["status"]): string {
  const label: Record<string, string> = { passed: "通过", failed: "失败", error: "异常" };
  return `<span class="pill ${status}">${label[status] ?? status}</span>`;
}

function sparkline(values: number[], width = 120, height = 28): string {
  if (values.length === 0) return "";
  const step = values.length === 1 ? width : width / (values.length - 1);
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(height - 3 - v * (height - 6)).toFixed(1)}`)
    .join(" ");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <polyline fill="none" stroke="var(--accent)" stroke-width="1.6" points="${points}" />
  </svg>`;
}

interface SuiteCard {
  suiteId: string;
  name: string;
  runs: { id: string; version: string; passRate: number; createdAt: string; status: string }[];
  baselineId: string | null;
  gateMin: number | null;
}

export function renderDashboard(cards: SuiteCard[]): string {
  const items = cards
    .map((card) => {
      const latest = card.runs[0];
      const trend = [...card.runs].reverse().map((r) => r.passRate);
      const rows = card.runs.slice(0, 5).map(
        (r) => `<tr>
          <td><a href="/runs/${encodeURIComponent(r.id)}" class="mono">${escapeHtml(r.id)}</a></td>
          <td>${escapeHtml(r.version)}</td>
          <td class="num">${(r.passRate * 100).toFixed(0)}%</td>
          <td>${statusPill(r.status as Run["status"])}</td>
          <td class="muted mono">${escapeHtml(r.createdAt.replace("T", " ").slice(5, 19))}</td>
        </tr>`,
      );
      const gateHint =
        card.gateMin !== null
          ? `<span class="muted">门禁 ≥ ${(card.gateMin * 100).toFixed(0)}%</span>`
          : `<span class="muted">未声明门禁</span>`;
      return `<div class="card">
        <div class="row">
          <h3>${escapeHtml(card.name)}</h3>
          ${latest ? statusPill(latest.status as Run["status"]) : `<span class="pill neutral">未运行</span>`}
        </div>
        <div class="meta">${escapeHtml(card.suiteId)}　${gateHint}　基线 ${card.baselineId ? `<span class="mono">${escapeHtml(card.baselineId)}</span>` : "未设置"}</div>
        <div class="row" style="margin:14px 0 6px">
          <div>
            <div class="stat">${latest ? Math.round(latest.passRate * 100) : 0}<small class="muted" style="font-size:14px">%</small></div>
            <div class="meta">最近一次通过率</div>
          </div>
          ${sparkline(trend)}
        </div>
        <table>
          <thead><tr><th>运行</th><th>版本</th><th class="num">通过率</th><th>状态</th><th>时间</th></tr></thead>
          <tbody>${rows.length > 0 ? rows.join("") : `<tr><td colspan="5" class="muted">还没有运行记录</td></tr>`}</tbody>
        </table>
      </div>`;
    })
    .join("");

  return `<h1>概览</h1>
<p class="sub">每个套件是一个回归门禁：基线 → 本次运行 → 差异 → 放行或阻断。</p>
<div class="grid">${items || `<div class="card muted">suites/ 下还没有套件</div>`}</div>`;
}

export function renderRuns(
  runs: { id: string; suiteId: string; version: string; createdAt: string; status: string; passRate: number }[],
): string {
  const rows = runs
    .map(
      (r) => `<tr>
        <td><a class="mono" href="/runs/${encodeURIComponent(r.id)}">${escapeHtml(r.id)}</a></td>
        <td>${escapeHtml(r.suiteId)}</td>
        <td>${escapeHtml(r.version)}</td>
        <td class="num">${(r.passRate * 100).toFixed(1)}%</td>
        <td>${statusPill(r.status as Run["status"])}</td>
        <td class="muted mono">${escapeHtml(r.createdAt.replace("T", " ").slice(0, 19))}</td>
      </tr>`,
    )
    .join("");
  return `<h1>运行记录</h1>
    <p class="sub">共 ${runs.length} 次运行。</p>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>运行 ID</th><th>套件</th><th>版本</th><th class="num">通过率</th><th>状态</th><th>时间</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted" style="padding:20px">还没有运行记录，先执行 <code class="mono">npm run demo</code></td></tr>`}</tbody>
      </table>
    </div>`;
}

function transcriptHtml(run: Run, resultId: string): string {
  const result = run.results.find((r) => r.scenarioId === resultId);
  if (!result) return "";
  const turns = result.transcript
    .map((entry) => {
      const isUser = entry.role === "user";
      const tools = entry.toolCalls
        .map((t) => `<span class="tool-tag">${escapeHtml(t.name)}</span>`)
        .join("");
      const latency = isUser ? "" : ` <span class="muted mono">${entry.latencyMs}ms</span>`;
      return `<div class="turn">
        <div class="who ${isUser ? "user" : ""}">${isUser ? "用户" : "Agent"}${latency}</div>
        <div class="bubble ${tools ? "tool" : ""}">${escapeHtml(entry.content)}${tools ? `<div>${tools}</div>` : ""}</div>
      </div>`;
    })
    .join("");

  const assertions = result.assertions
    .map(
      (a) => `<tr>
        <td class="mono">${escapeHtml(a.criterionId)}</td>
        <td class="muted">${escapeHtml(a.kind)}</td>
        <td>${a.passed ? `<span class="pill passed">通过</span>` : `<span class="pill failed">失败</span>`}</td>
        <td class="muted">${escapeHtml(a.detail)}</td>
      </tr>`,
    )
    .join("");

  return `${turns || `<div class="muted">没有对话记录</div>`}
    <h2 style="margin-top:18px">判定</h2>
    <table>
      <thead><tr><th>判定</th><th>类型</th><th>结果</th><th>说明</th></tr></thead>
      <tbody>${assertions || `<tr><td colspan="4" class="muted">无判定</td></tr>`}</tbody>
    </table>`;
}

export function renderRun(run: Run, baselineId: string | null, gate: GateResult | null): string {
  const m = run.metrics;
  const rows = run.results
    .map((r) => {
      const failed = r.assertions.filter((a) => !a.passed);
      return `<tr>
        <td>${escapeHtml(r.scenarioName)}<div class="muted mono">${escapeHtml(r.scenarioId)}</div></td>
        <td>${statusPill(r.status)}</td>
        <td class="num">${r.turns}</td>
        <td class="num">${r.durationMs}ms</td>
        <td class="num">${Math.round(r.score * 100)}%</td>
        <td class="muted">${failed.length > 0 ? escapeHtml(failed.map((f) => f.criterionId).join(", ")) : r.error ? escapeHtml(r.error) : "-"}</td>
      </tr>`;
    })
    .join("");

  const details = run.results
    .map(
      (r) => `<details>
        <summary>${statusPill(r.status)} ${escapeHtml(r.scenarioName)} <span class="muted mono">${escapeHtml(r.scenarioId)}</span></summary>
        ${transcriptHtml(run, r.scenarioId)}
      </details>`,
    )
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

  const diffLink = baselineId
    ? `<a href="/diff?current=${encodeURIComponent(run.id)}&baseline=${encodeURIComponent(baselineId)}">与基线对比 →</a>`
    : `<span class="muted">未设置基线</span>`;

  return `<h1>${escapeHtml(run.suiteId)} @ ${escapeHtml(run.version)}</h1>
    <p class="sub"><span class="mono">${escapeHtml(run.id)}</span>　${escapeHtml(run.createdAt.replace("T", " ").slice(0, 19))}　${diffLink}</p>
    ${gateBlock}
    <div class="card">
      <div class="kv">
        <div><span>通过率</span><b>${(m.passRate * 100).toFixed(1)}%</b><div class="bar" style="margin-top:6px"><i style="width:${Math.round(m.passRate * 100)}%"></i></div></div>
        <div><span>通过 / 失败 / 异常</span><b>${m.passed} / ${m.failed} / ${m.errored}</b></div>
        <div><span>平均轮次</span><b>${m.avgTurns}</b></div>
        <div><span>P95 单轮时延</span><b>${m.p95TurnLatencyMs}ms</b></div>
        <div><span>Token</span><b>${m.tokens}</b></div>
      </div>
    </div>
    <h2>场景</h2>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>场景</th><th>状态</th><th class="num">轮次</th><th class="num">耗时</th><th class="num">得分</th><th>失败判定</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <h2>对话与判定</h2>
    ${details}`;
}

export function renderDiff(diff: DiffReport, gate: GateResult | null): string {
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
      const pillClass =
        s.delta === "regression" ? "failed" : s.delta === "fixed" ? "passed" : "neutral";
      return `<tr>
        <td>${escapeHtml(s.scenarioName)}<div class="muted mono">${escapeHtml(s.scenarioId)}</div></td>
        <td>${s.baselineStatus ? statusPill(s.baselineStatus) : `<span class="muted">-</span>`}</td>
        <td>${s.currentStatus ? statusPill(s.currentStatus) : `<span class="muted">-</span>`}</td>
        <td><span class="pill ${pillClass}">${label[s.delta]}</span></td>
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

  return `<h1>基线对比</h1>
    <p class="sub">
      <a class="mono" href="/runs/${encodeURIComponent(diff.baselineRunId)}">${escapeHtml(diff.baselineRunId)}</a>
      →
      <a class="mono" href="/runs/${encodeURIComponent(diff.currentRunId)}">${escapeHtml(diff.currentRunId)}</a>
    </p>
    ${gateBlock}
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>场景</th><th>基线</th><th>本次</th><th>结论</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <h2>指标漂移</h2>
    <div class="card" style="padding:0">
      <table>
        <thead><tr><th>指标</th><th class="num">基线</th><th class="num">本次</th><th class="num">变化</th></tr></thead>
        <tbody>${metrics}</tbody>
      </table>
    </div>`;
}

export function renderError(message: string): string {
  return `<h1>出错了</h1><p class="sub">${escapeHtml(message)}</p><p><a href="/">返回概览</a></p>`;
}
