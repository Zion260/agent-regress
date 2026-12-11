import type { DiffReport, GateResult, Run, ScenarioResult } from "./types.ts";

const ANSI = {
  reset: "\u001b[0m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  cyan: "\u001b[36m",
};

function color(text: string, code: string, enabled: boolean): string {
  return enabled ? `${code}${text}${ANSI.reset}` : text;
}

/** 中文字符占两格，表格才对齐。 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0x2e80 && code < 0xfe4f ? 2 : 1;
  }
  return width;
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

const STATUS_LABEL: Record<string, string> = {
  passed: "通过",
  failed: "失败",
  error: "异常",
};

export function printRun(run: Run, useColor: boolean): void {
  const head = `${color(run.suiteId, ANSI.cyan, useColor)} @ ${run.version}  ${color(run.id, ANSI.dim, useColor)}`;
  console.log(`\n${color("运行结果", ANSI.bold, useColor)}  ${head}\n`);

  const rows = [
    ["场景", "状态", "轮次", "耗时(ms)", "必选判定"],
    ...run.results.map((r) => [
      r.scenarioName,
      STATUS_LABEL[r.status] ?? r.status,
      String(r.turns),
      String(r.durationMs),
      `${r.assertions.filter((a) => a.required && a.passed).length}/${r.assertions.filter((a) => a.required).length}`,
    ]),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => displayWidth(row[i]))));
  for (const [index, row] of rows.entries()) {
    const line = row.map((cell, i) => pad(cell, widths[i])).join("  ");
    if (index === 0) {
      console.log(color(line, ANSI.dim, useColor));
      continue;
    }
    const status = run.results[index - 1].status;
    const code = status === "passed" ? ANSI.green : status === "failed" ? ANSI.red : ANSI.yellow;
    console.log(color(line, status === "passed" ? ANSI.reset : code, useColor));
  }

  const m = run.metrics;
  console.log(
    `\n通过率 ${(m.passRate * 100).toFixed(1)}%  ${color(`(${m.passed}/${m.total})`, ANSI.dim, useColor)}` +
      `   P95 单轮时延 ${m.p95TurnLatencyMs}ms   平均轮次 ${m.avgTurns}   Token ${m.tokens}`,
  );

  const failed = run.results.filter((r) => r.status !== "passed");
  if (failed.length > 0) {
    console.log(`\n${color("失败详情", ANSI.bold, useColor)}`);
    for (const result of failed) {
      console.log(`  ${color("●", ANSI.red, useColor)} ${result.scenarioName}  ${color(result.scenarioId, ANSI.dim, useColor)}`);
      if (result.error) console.log(`      ${color("error:", ANSI.red, useColor)} ${result.error}`);
      for (const a of result.assertions.filter((x) => !x.passed)) {
        console.log(`      ${color("✗", ANSI.red, useColor)} [${a.criterionId}] ${a.detail}`);
      }
    }
  }
}

export function printDiff(diff: DiffReport, useColor: boolean): void {
  console.log(`\n${color("与基线对比", ANSI.bold, useColor)}  ${color(`${diff.baselineRunId} → ${diff.currentRunId}`, ANSI.dim, useColor)}\n`);
  const label: Record<string, string> = {
    regression: "回归",
    fixed: "修复",
    "still-passing": "仍通过",
    "still-failing": "仍失败",
    new: "新增",
    removed: "移除",
  };
  for (const s of diff.scenarios) {
    const code = s.delta === "regression" ? ANSI.red : s.delta === "fixed" ? ANSI.green : ANSI.dim;
    console.log(`  ${color(label[s.delta].padEnd(4), code, useColor)}  ${s.scenarioName}  ${color(s.scenarioId, ANSI.dim, useColor)}`);
  }
  console.log("");
  for (const m of diff.metrics) {
    const sign = m.deltaPct > 0 ? "+" : "";
    const code = m.drift ? ANSI.yellow : ANSI.dim;
    console.log(
      `  ${pad(m.label, 18)} ${String(m.baseline).padStart(8)} → ${String(m.current).padStart(8)}  ${color(`${sign}${m.deltaPct}%`, code, useColor)}`,
    );
  }
}

export function printGate(gate: GateResult, useColor: boolean): void {
  const label = gate.decision === "pass" ? "PASS" : gate.decision === "warn" ? "WARN" : "BLOCK";
  const code = gate.decision === "pass" ? ANSI.green : gate.decision === "warn" ? ANSI.yellow : ANSI.red;
  console.log(`\n${color(`门禁：${label}`, ANSI.bold, useColor)}`);
  for (const reason of gate.reasons) console.log(`  · ${reason}`);
  console.log("");
}

export function toJunit(run: Run): string {
  const escape = (s: string): string =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const failures = run.results.filter((r) => r.status !== "passed").length;
  const cases = run.results
    .map((r) => {
      const time = (r.durationMs / 1000).toFixed(3);
      if (r.status === "passed") {
        return `    <testcase classname="${escape(run.suiteId)}" name="${escape(r.scenarioId)}" time="${time}"/>`;
      }
      const message = r.error ?? r.assertions.filter((a) => !a.passed).map((a) => `[${a.criterionId}] ${a.detail}`).join("; ");
      return [
        `    <testcase classname="${escape(run.suiteId)}" name="${escape(r.scenarioId)}" time="${time}">`,
        `      <failure message="${escape(message)}">${escape(message)}</failure>`,
        "    </testcase>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="agent-regress" tests="${run.results.length}" failures="${failures}">`,
    `  <testsuite name="${escape(run.suiteId)}" tests="${run.results.length}" failures="${failures}" time="${(run.metrics.avgDurationMs * run.results.length / 1000).toFixed(3)}">`,
    `    <properties><property name="version" value="${escape(run.version)}"/><property name="run_id" value="${escape(run.id)}"/></properties>`,
    cases,
    "  </testsuite>",
    "</testsuites>",
    "",
  ].join("\n");
}

export function toMarkdown(run: Run, gate: GateResult): string {
  const lines: string[] = [];
  const icon = (s: string): string => (s === "passed" ? "✅" : s === "failed" ? "❌" : "⚠️");
  lines.push(`## Agent 回归报告 · ${run.suiteId} @ ${run.version}`);
  lines.push("");
  lines.push(`- 运行：\`${run.id}\`　门禁：**${gate.decision.toUpperCase()}**`);
  lines.push(
    `- 通过率：**${(run.metrics.passRate * 100).toFixed(1)}%**（${run.metrics.passed}/${run.metrics.total}）　P95 单轮时延：${run.metrics.p95TurnLatencyMs}ms　Token：${run.metrics.tokens}`,
  );
  lines.push("");
  lines.push("| 场景 | 状态 | 轮次 | 耗时 | 失败判定 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const r of run.results) {
    const failed = r.assertions.filter((a) => !a.passed).map((a) => a.criterionId).join(", ") || (r.error ? "error" : "-");
    lines.push(`| ${r.scenarioName} | ${icon(r.status)} | ${r.turns} | ${r.durationMs}ms | ${failed} |`);
  }
  if (gate.diff && gate.diff.regressions.length > 0) {
    lines.push("");
    lines.push("### 回归项");
    for (const reg of gate.diff.regressions) lines.push(`- ❌ **${reg.scenarioName}**（\`${reg.scenarioId}\`）基线通过，本次失败`);
  }
  lines.push("");
  lines.push("### 门禁结论");
  for (const reason of gate.reasons) lines.push(`- ${reason}`);
  lines.push("");
  return lines.join("\n");
}

export function summarise(result: ScenarioResult): string {
  return `${STATUS_LABEL[result.status] ?? result.status} ${result.scenarioId}`;
}
