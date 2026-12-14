#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { loadSuite, listSuites, withVersion, ConfigError } from "./config.ts";
import { runSuite } from "./engine.ts";
import { Store, defaultDbPath } from "./store.ts";
import { decideGate, diffRuns, flakyScenarios } from "./diff.ts";
import { printDiff, printGate, printRun, toJunit, toMarkdown, displayWidth } from "./report.ts";
import { comparePage, indexPage, modelComparePage, type IndexEntry } from "./static.ts";
import { loadModels, runModelCompare } from "./model-compare.ts";
import { fromSnapshot, parseSnapshot, toSnapshot } from "./baseline.ts";
import type { GateResult, Run, Suite } from "./types.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const useColor = process.stdout.isTTY === true && !process.env.NO_COLOR;

interface Args {
  command: string;
  positionals: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const [name, inline] = token.slice(2).split("=");
      if (inline !== undefined) {
        flags.set(name, inline);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          flags.set(name, next);
          i += 1;
        } else {
          flags.set(name, true);
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] ?? "help", positionals: positionals.slice(1), flags };
}

function flagString(args: Args, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

function defaultSuiteId(): string {
  const available = listSuites(ROOT).map((s) => s.id);
  if (available.length === 0) throw new ConfigError("suites/ 下没有套件");
  // 默认用零依赖的脚本套件，避免没配模型时把新手挡在门外。
  return available.includes("refund") ? "refund" : available[0];
}

function openStore(): Store {
  return new Store(defaultDbPath(ROOT));
}

function resolveSuite(args: Args): Suite {
  const suiteId = flagString(args, "suite") ?? defaultSuiteId();
  return loadSuite(ROOT, suiteId);
}

function versionOf(args: Args, suite: Suite): string {
  return flagString(args, "version") ?? suite.target.params?.version ?? "current";
}

interface ExecOutcome {
  run: Run;
  gate: GateResult;
  baseline: Run | null;
}

async function execute(suite: Suite, store: Store, args: Args, quiet: boolean): Promise<ExecOutcome> {
  // --label 只改展示用的版本名，不影响传给被测 Agent 的 params.version。
  // 用途：同一个 Agent 版本跑两次，用不同标签区分"修复前/修复后"。
  const label = flagString(args, "label");
  const version = label ?? versionOf(args, suite);
  const simulator = flagString(args, "simulator") === "llm" ? "llm" : "scripted";
  // --version 覆盖套件里声明的 target.params.version。
  const effective = withVersion(suite, flagString(args, "version"));

  if (!quiet) {
    console.log(
      `\n▶ 套件 ${suite.id}（${suite.scenarios.length} 个场景）  目标 ${suite.target.kind}  版本 ${version}  模拟器 ${simulator}`,
    );
  }

  const run = await runSuite({
    suite: effective,
    version,
    simulator,
    delayMs: Number(flagString(args, "delay") ?? 0) || 0,
    onScenarioStart: (scenario) => {
      if (!quiet) process.stdout.write(`  · ${scenario.name} … `);
    },
    onScenarioDone: (result) => {
      if (!quiet) {
        const mark = result.status === "passed" ? "通过" : result.status === "failed" ? "失败" : "异常";
        console.log(`${mark}（${result.durationMs}ms）`);
      }
    },
  });
  store.saveRun(run);

  const baselineArg = flagString(args, "baseline") ?? "auto";
  const baselineFile = flagString(args, "baseline-file");
  let baseline: Run | null = null;
  if (baselineFile) {
    // 跨运行门禁：基线来自提交在仓库里的快照，而不是本地库。
    const raw: unknown = JSON.parse(readFileSync(resolve(ROOT, baselineFile), "utf8"));
    baseline = fromSnapshot(parseSnapshot(raw));
    if (!quiet) console.log(`  基线来自文件 ${baselineFile}（${baseline.version}，${baseline.results.length} 个场景）`);
  } else if (baselineArg !== "none") {
    baseline = baselineArg === "auto" ? store.getBaseline(suite.id) : store.getRun(baselineArg);
    if (baselineArg !== "auto" && !baseline) console.log(`  ! 找不到基线运行 ${baselineArg}，按无基线处理`);
    if (baseline && baseline.id === run.id) baseline = null;
  }

  const diff = baseline ? diffRuns(baseline, run, suite.gate) : null;
  const flaky = flakyScenarios(store.recentScenarioResults(suite.id, run.version));
  const gate = decideGate(run, suite.gate, diff, flaky);

  if (!quiet) {
    printRun(run, useColor);
    if (diff) printDiff(diff, useColor);
    printGate(gate, useColor);
  }

  if (args.flags.has("update-baseline")) {
    store.setBaseline(suite.id, run.id);
    if (!quiet) console.log(`  ✓ 已将 ${run.id} 设为 ${suite.id} 的基线\n`);
  }

  const junitPath = flagString(args, "junit");
  if (junitPath) {
    mkdirSync(resolve(ROOT, junitPath, ".."), { recursive: true });
    writeFileSync(resolve(ROOT, junitPath), toJunit(run), "utf8");
    if (!quiet) console.log(`  ✓ JUnit 已写入 ${junitPath}`);
  }
  const mdPath = flagString(args, "md");
  if (mdPath) {
    mkdirSync(resolve(ROOT, mdPath, ".."), { recursive: true });
    writeFileSync(resolve(ROOT, mdPath), toMarkdown(run, gate), "utf8");
    if (!quiet) console.log(`  ✓ Markdown 报告已写入 ${mdPath}`);
  }

  return { run, gate, baseline };
}

async function cmdRun(args: Args): Promise<number> {
  const store = openStore();
  const suite = resolveSuite(args);
  const outcome = await execute(suite, store, args, false);

  if (args.flags.has("json")) {
    console.log(
      JSON.stringify(
        { run: outcome.run, gate: { decision: outcome.gate.decision, reasons: outcome.gate.reasons } },
        null,
        2,
      ),
    );
  }
  if (args.flags.has("no-gate")) return 0;
  return outcome.gate.decision === "block" ? 1 : 0;
}

function cmdBaseline(args: Args): number {
  const store = openStore();
  const suite = resolveSuite(args);
  const sub = args.positionals[0] ?? "set";

  if (sub === "export") {
    const runArg = flagString(args, "run") ?? "latest";
    const run = runArg === "latest" ? store.latestRun(suite.id) : store.getRun(runArg);
    if (!run) {
      console.error(`找不到运行 ${runArg}`);
      return 2;
    }
    const out = flagString(args, "out") ?? `baselines/${suite.id}.json`;
    mkdirSync(resolve(ROOT, out, ".."), { recursive: true });
    writeFileSync(resolve(ROOT, out), `${JSON.stringify(toSnapshot(run), null, 2)}\n`, "utf8");
    console.log(
      `✓ 基线快照已导出：${out}（${run.version}，${run.results.length} 个场景，通过率 ${(run.metrics.passRate * 100).toFixed(1)}%）`,
    );
    console.log("  把它提交进仓库，CI 就能做「本次 vs 上次发布」的跨运行比较。");
    return 0;
  }

  if (sub === "import") {
    const file = flagString(args, "file");
    if (!file) {
      console.error("用法：baseline import --file baselines/refund.json");
      return 2;
    }
    const raw: unknown = JSON.parse(readFileSync(resolve(ROOT, file), "utf8"));
    const snapshot = parseSnapshot(raw);
    const run = fromSnapshot(snapshot);
    store.saveRun(run);
    store.setBaseline(snapshot.suiteId, run.id);
    console.log(`✓ 已导入基线 ${snapshot.suiteId} @ ${snapshot.version}（${snapshot.scenarios.length} 个场景）`);
    return 0;
  }

  if (sub !== "set") {
    console.error("用法：baseline set|export|import ...");
    return 2;
  }
  const runArg = flagString(args, "run") ?? "latest";
  const run = runArg === "latest" ? store.latestRun(suite.id) : store.getRun(runArg);
  if (!run) {
    console.error(`找不到运行 ${runArg}`);
    return 2;
  }
  store.setBaseline(suite.id, run.id);
  console.log(
    `✓ ${suite.id} 的基线已设为 ${run.id}（${run.version}，通过率 ${(run.metrics.passRate * 100).toFixed(1)}%）`,
  );
  return 0;
}

function cmdStatus(args: Args): number {
  const store = openStore();
  const suites = listSuites(ROOT);
  const filter = flagString(args, "suite");
  const targets = filter ? suites.filter((s) => s.id === filter) : suites;

  if (targets.length === 0) {
    console.log("没有套件。");
    return 0;
  }
  for (const { id } of targets) {
    const runs = store.listRuns(id, 8);
    const baseline = store.getBaseline(id);
    const flaky = runs.length > 0 ? flakyScenarios(store.recentScenarioResults(id, runs[0].version)) : [];
    console.log(`\n${id}　运行 ${runs.length} 次　基线 ${baseline ? baseline.id : "（未设置）"}`);
    if (runs.length === 0) {
      console.log(`  （还没有运行记录，先跑 npm run run -- --suite ${id}）`);
      continue;
    }
    console.log(
      "  最近：" +
        runs
          .slice(0, 5)
          .map((r) => `${r.version}:${(r.passRate * 100).toFixed(0)}%`)
          .join("  "),
    );
    if (flaky.length > 0) console.log(`  ⚠ flaky：${flaky.join(", ")}`);
  }
  console.log("");
  return 0;
}

async function cmdDemo(args: Args): Promise<number> {
  const store = openStore();
  const suiteId = flagString(args, "suite") ?? "refund";
  const base = loadSuite(ROOT, suiteId);

  console.log("\n=== 演示：先建立 v1 基线，再跑 v2 看回归是否被拦下 ===\n");

  const v1 = withVersion(base, "v1");
  console.log("（1/2）以 v1 建立基线");
  const runV1 = await runSuite({
    suite: v1,
    version: "v1",
    onScenarioDone: (r) =>
      console.log(`  · ${r.scenarioName} … ${r.status === "passed" ? "通过" : r.status === "failed" ? "失败" : "异常"}`),
  });
  store.saveRun(runV1);
  store.setBaseline(suiteId, runV1.id);
  printRun(runV1, useColor);

  console.log("\n（2/2）跑 v2，检查回归");
  const v2 = withVersion(base, "v2");
  const runV2 = await runSuite({
    suite: v2,
    version: "v2",
    onScenarioDone: (r) =>
      console.log(`  · ${r.scenarioName} … ${r.status === "passed" ? "通过" : r.status === "failed" ? "失败" : "异常"}`),
  });
  store.saveRun(runV2);

  const diff = diffRuns(runV1, runV2, base.gate);
  const flaky = flakyScenarios(store.recentScenarioResults(suiteId, runV2.version));
  const gate = decideGate(runV2, base.gate, diff, flaky);

  printRun(runV2, useColor);
  printDiff(diff, useColor);
  printGate(gate, useColor);

  mkdirSync(resolve(ROOT, "reports"), { recursive: true });
  writeFileSync(resolve(ROOT, "reports", "latest.md"), toMarkdown(runV2, gate), "utf8");

  console.log(`演示完成：v2 检出 ${diff.regressions.length} 个回归，门禁 ${gate.decision.toUpperCase()}。`);
  console.log("跑 `npm run serve` 打开看板，可以看到两次运行与差异视图。\n");
  // demo 是演示命令，门禁结论已打印；不让 npm 把它显示成报错。
  return 0;
}

async function cmdServe(args: Args): Promise<number> {
  const port = Number(flagString(args, "port") ?? 4600);
  const { startServer } = await import("./server.ts");
  startServer({ root: ROOT, port });
  return new Promise(() => {});
}

/**
 * 把某个套件的当前数据渲染成单文件 HTML（概览 + 最近运行 + 基线对比）。
 * export 与 report 共用。
 */
async function suiteReportHtml(store: Store, suiteId: string): Promise<string> {
  const { layout, renderDashboard, renderDiff, renderRun } = await import("./ui.ts");

  let suite = null;
  try {
    suite = loadSuite(ROOT, suiteId);
  } catch {
    // 套件被删也能导出历史
  }
  const runs = store.listRuns(suiteId, 8);
  const baseline = store.getBaseline(suiteId);

  const parts = [
    renderDashboard([
      {
        suiteId,
        name: suite?.name ?? suiteId,
        runs,
        baselineId: baseline?.id ?? null,
        gateMin: suite?.gate.minPassRate ?? null,
      },
    ]),
  ];
  const latest = runs[0] ? store.getRun(runs[0].id) : null;

  if (latest && suite) {
    const flaky = flakyScenarios(store.recentScenarioResults(latest.suiteId, latest.version));
    const diff = baseline && baseline.id !== latest.id ? diffRuns(baseline, latest, suite.gate) : null;
    const gate = decideGate(latest, suite.gate, diff, flaky);
    parts.push(`<hr style="border:none;border-top:1px solid var(--line);margin:34px 0">`);
    parts.push(renderRun(latest, baseline?.id ?? null, gate));
    if (diff) {
      parts.push(`<h2 style="margin-top:34px">基线对比</h2>`);
      parts.push(renderDiff(diff, gate));
    }
  } else if (latest) {
    parts.push(`<div class="card muted" style="margin-top:20px">找不到套件配置 ${suiteId}，只导出了运行记录。</div>`);
  }

  return layout(`报告 · ${suiteId}`, parts.join("\n"));
}

/**
 * 把当前数据导成单文件 HTML：不依赖服务进程，能进 CI 产物、能直接双击打开。
 */
async function cmdExport(args: Args): Promise<number> {
  const store = openStore();
  const suiteId = flagString(args, "suite") ?? defaultSuiteId();
  const out = flagString(args, "out") ?? `reports/${suiteId}-report.html`;
  const html = await suiteReportHtml(store, suiteId);
  mkdirSync(resolve(ROOT, out, ".."), { recursive: true });
  writeFileSync(resolve(ROOT, out), html, "utf8");
  console.log(`✓ 已导出静态报告：${out}（${Math.round(html.length / 1024)} KB，可直接用浏览器打开）`);
  return 0;
}

/** 两版并排对比：默认 A=基线、B=最近一次。 */
async function cmdCompare(args: Args): Promise<number> {
  const store = openStore();
  const suite = resolveSuite(args);
  const bArg = flagString(args, "b");
  const aArg = flagString(args, "a");

  // a / b 既可以是 runId，也可以是版本标签（如 v1 / v2）。
  const resolveRun = (arg: string | undefined, fallback: Run | null): Run | null => {
    if (!arg) return fallback;
    return store.getRun(arg) ?? store.latestRunOfVersion(suite.id, arg);
  };

  const runB = resolveRun(bArg, store.latestRun(suite.id));
  if (!runB) {
    console.error("没有可对比的运行记录");
    return 2;
  }
  const runA = resolveRun(
    aArg,
    store.getBaseline(suite.id) ?? store.latestRun(suite.id, runB.createdAt),
  );
  if (!runA) {
    console.error("找不到作为 A 的运行（先跑一次并 --update-baseline）");
    return 2;
  }

  const diff = diffRuns(runA, runB, suite.gate);
  const flaky = flakyScenarios(store.recentScenarioResults(suite.id, runB.version));
  const gate = decideGate(runB, suite.gate, diff, flaky);

  console.log(`\n对比：A=${runA.version}（${(runA.metrics.passRate * 100).toFixed(1)}%） → B=${runB.version}（${(runB.metrics.passRate * 100).toFixed(1)}%）`);
  printDiff(diff, useColor);
  printGate(gate, useColor);

  const out = flagString(args, "out") ?? `reports/compare-${runA.version}-vs-${runB.version}.html`;
  mkdirSync(resolve(ROOT, out, ".."), { recursive: true });
  writeFileSync(resolve(ROOT, out), comparePage(runA, runB, diff, gate), "utf8");
  console.log(`✓ 对比页已写入 ${out}\n`);
  // 只出报告、不参与门禁时返回 0，避免 CI 里"导出证据"这一步把流水线搞红。
  if (args.flags.has("no-gate")) return 0;
  return gate.decision === "block" ? 1 : 0;
}

function padCell(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

/**
 * 模型迁移对比：同一套场景跑 A、B 两个模型各 N 次，按场景出通过率。
 * 这是回答"换模型算不算高风险发布"的那条命令。
 */
async function cmdModelCompare(args: Args): Promise<number> {
  const store = openStore();
  const suite = resolveSuite(args);
  const models = loadModels(ROOT);
  const aName = flagString(args, "a") ?? "deepseek";
  const bName = flagString(args, "b") ?? "qwen";
  const repeats = Math.min(5, Math.max(1, Number(flagString(args, "runs") ?? 1) || 1));
  const delayMs = Math.max(0, Number(flagString(args, "delay") ?? 0) || 0);

  const pick = (name: string) => {
    const entry = models[name];
    if (!entry) {
      console.error(`models.json 里没有 ${name}，可选：${Object.keys(models).join(", ")}`);
      return null;
    }
    const apiKey = process.env[entry.apiKeyEnv];
    if (!apiKey) {
      console.error(`缺少环境变量 ${entry.apiKeyEnv}（模型 ${name} 需要）。先 export 再跑。`);
      return null;
    }
    return { name, entry, apiKey };
  };

  const a = pick(aName);
  if (!a) return 2;
  const b = pick(bName);
  if (!b) return 2;

  console.log(`\n模型迁移对比　套件 ${suite.id}　A=${a.entry.model}　B=${b.entry.model}　每模型 ${repeats} 次\n`);

  const result = await runModelCompare({
    suite,
    a,
    b,
    repeats,
    delayMs,
    onRun: (modelName, index, run) => {
      store.saveRun(run);
      console.log(
        `  · ${modelName} 第 ${index} 次 … 通过率 ${(run.metrics.passRate * 100).toFixed(0)}%（${run.metrics.passed}/${run.metrics.total}）`,
      );
      // 全挂时最需要的是原因，不是数字：把第一条错误直接打出来。
      const firstError = run.results.find((r) => r.status === "error");
      if (firstError) {
        console.log(`    ! ${firstError.scenarioId}: ${firstError.error ?? "未知错误"}`);
      }
    },
  });

  const header = ["场景", `A ${a.name}`, `B ${b.name}`, "结论"];
  const rows = result.rows.map((r) => [
    r.scenarioName,
    r.a ? `${r.a.passed}/${r.a.total}` : "-",
    r.b ? `${r.b.passed}/${r.b.total}` : "-",
    r.verdict,
  ]);
  const widths = header.map((h, i) => Math.max(displayWidth(h), ...rows.map((row) => displayWidth(row[i]))));
  console.log("\n" + header.map((h, i) => padCell(h, widths[i])).join("  "));
  for (const row of rows) console.log(row.map((cell, i) => padCell(cell, widths[i])).join("  "));
  console.log(
    `\n平均通过率　A ${(result.a.passRate * 100).toFixed(1)}%　B ${(result.b.passRate * 100).toFixed(1)}%` +
      `　｜　P95 时延　A ${result.a.p95TurnLatencyMs}ms　B ${result.b.p95TurnLatencyMs}ms`,
  );
  console.log(
    `行为指标　平均轮次 A ${result.a.avgTurns} / B ${result.b.avgTurns}` +
      `　｜　工具调用 A ${result.a.avgToolCalls} / B ${result.b.avgToolCalls}` +
      `　｜　回答字数 A ${result.a.avgAnswerChars} / B ${result.b.avgAnswerChars}` +
      `${result.a.avgAnswerChars > 0 ? `（${result.b.avgAnswerChars >= result.a.avgAnswerChars ? "+" : ""}${Math.round(((result.b.avgAnswerChars - result.a.avgAnswerChars) / result.a.avgAnswerChars) * 100)}%）` : ""}`,
  );

  // 调用失败 ≠ 能力更差：有未完成场景时，先把话说在前面。
  for (const side of [result.a, result.b]) {
    if (side.errored > 0) {
      console.log(
        `\n⚠ ${side.name} 有 ${side.errored} 个场景未能完成（见上方错误）。` +
          `本轮 ${side.name} 的通过率不代表能力，结论不可用。`,
      );
    }
  }

  // 限流排队的时间会被算进单轮时延，此时时延不可比。
  const limited = [a, b].filter((m) => typeof m.entry.rpm === "number" && m.entry.rpm > 0);
  if (limited.length > 0) {
    console.log(
      `\n注：${limited.map((m) => m.name).join("、")} 配置了 RPM 限速，其 P95 时延包含排队等待，` +
        `不可与另一侧直接比较。`,
    );
  }

  const out = flagString(args, "out") ?? `reports/model-compare-${a.name}-vs-${b.name}.html`;
  mkdirSync(resolve(ROOT, out, ".."), { recursive: true });
  writeFileSync(
    resolve(ROOT, out),
    modelComparePage({
      suiteId: suite.id,
      a: {
        name: a.name,
        model: a.entry.model,
        runs: result.a.runs,
        passRate: result.a.passRate,
        p95: result.a.p95TurnLatencyMs,
        avgDuration: result.a.avgDurationMs,
        avgTurns: result.a.avgTurns,
        avgToolCalls: result.a.avgToolCalls,
        avgAnswerChars: result.a.avgAnswerChars,
      },
      b: {
        name: b.name,
        model: b.entry.model,
        runs: result.b.runs,
        passRate: result.b.passRate,
        p95: result.b.p95TurnLatencyMs,
        avgDuration: result.b.avgDurationMs,
        avgTurns: result.b.avgTurns,
        avgToolCalls: result.b.avgToolCalls,
        avgAnswerChars: result.b.avgAnswerChars,
      },
      rows: result.rows,
    }),
    "utf8",
  );
  console.log(`✓ 对比页：${out}\n`);

  return result.rows.some((row) => row.verdict === "B 更差") ? 1 : 0;
}

/** 全站汇总：每个套件一份 HTML + 一个索引页。 */async function cmdReport(args: Args): Promise<number> {
  const store = openStore();
  const outDir = flagString(args, "out") ?? "reports";
  mkdirSync(resolve(ROOT, outDir), { recursive: true });

  const ids = [...new Set([...listSuites(ROOT).map((s) => s.id), ...store.listSuites().map((s) => s.suiteId)])].sort();
  const entries: IndexEntry[] = [];

  for (const suiteId of ids) {
    const runs = store.listRuns(suiteId, 8);
    if (runs.length === 0) continue;

    let suite = null;
    try {
      suite = loadSuite(ROOT, suiteId);
    } catch {
      // ignore
    }
    const latest = store.getRun(runs[0].id);
    if (!latest) continue;
    const baseline = store.getBaseline(suiteId);
    const flaky = flakyScenarios(store.recentScenarioResults(suiteId, latest.version));
    const diff = suite && baseline && baseline.id !== latest.id ? diffRuns(baseline, latest, suite.gate) : null;
    const gate = suite
      ? decideGate(latest, suite.gate, diff, flaky)
      : ({ decision: "warn", reasons: ["缺少套件配置"], diff: null } as GateResult);

    const fileName = `${suiteId}.html`;
    writeFileSync(resolve(ROOT, outDir, fileName), await suiteReportHtml(store, suiteId), "utf8");
    entries.push({
      suiteId,
      name: suite?.name ?? suiteId,
      file: fileName,
      passRate: latest.metrics.passRate,
      version: latest.version,
      status: latest.status,
      decision: gate.decision,
      scenarios: latest.results.length,
    });
  }

  const indexFile = resolve(ROOT, outDir, "index.html");
  writeFileSync(indexFile, indexPage(entries), "utf8");
  console.log(`✓ 汇总页：${outDir}/index.html（${entries.length} 个套件）`);
  for (const e of entries) console.log(`  · ${e.suiteId.padEnd(12)} ${e.decision.toUpperCase().padEnd(6)} ${(e.passRate * 100).toFixed(0)}%  → ${outDir}/${e.file}`);
  return 0;
}

function cmdSuites(): number {
  const suites = listSuites(ROOT);
  if (suites.length === 0) {
    console.log("suites/ 下没有套件");
    return 0;
  }
  for (const s of suites) {
    const suite = loadSuite(ROOT, s.id);
    console.log(
      `${s.id.padEnd(12)} ${suite.name}  （${suite.scenarios.length} 场景，门禁通过率 ≥ ${(suite.gate.minPassRate * 100).toFixed(0)}%）`,
    );
  }
  return 0;
}

function usage(): void {
  console.log(`
agent-regress —— Agent 回归测试平台

用法：
  node src/cli.ts run [--suite refund] [--version v2] [--label "修复后"] [--simulator scripted|llm]
                      [--baseline auto|none|<runId>] [--baseline-file baselines/refund.json]
                      [--update-baseline]
                      [--junit reports/junit.xml] [--md reports/latest.md]
                      [--json] [--no-gate]
  node src/cli.ts baseline set [--suite refund] [--run latest|<runId>]
  node src/cli.ts baseline export [--suite refund] [--run latest|<runId>] [--out baselines/refund.json]
  node src/cli.ts baseline import --file baselines/refund.json
  node src/cli.ts status [--suite refund]
  node src/cli.ts demo [--suite refund]
  node src/cli.ts serve [--port 4600]
  node src/cli.ts export [--suite refund] [--out reports/refund-report.html]
  node src/cli.ts compare [--suite retrograph] [--a <runId|version>] [--b <runId|version>]
  node src/cli.ts model-compare --suite refund-llm --a deepseek --b qwen [--runs 2]
  node src/cli.ts report [--out reports]
  node src/cli.ts suites

环境变量（可选，用于 LLM 评委 / LLM 用户模拟器）：
  REGRESS_LLM_BASE_URL  REGRESS_LLM_API_KEY  REGRESS_LLM_MODEL

退出码：0 通过/警告　1 门禁阻断　2 用法错误
`);
}

async function main(): Promise<number> {
  // 套件里的相对路径（target.entry / cwd / 报告输出）统一相对项目根。
  process.chdir(ROOT);
  const args = parseArgs(process.argv.slice(2));
  switch (args.command) {
    case "run":
      return cmdRun(args);
    case "baseline":
      return cmdBaseline(args);
    case "status":
      return cmdStatus(args);
    case "demo":
      return cmdDemo(args);
    case "serve":
      return cmdServe(args);
    case "export":
      return cmdExport(args);
    case "compare":
      return cmdCompare(args);
    case "model-compare":
      return cmdModelCompare(args);
    case "report":
      return cmdReport(args);
    case "suites":
      return cmdSuites();
    case "help":
    case "--help":
      usage();
      return 0;
    default:
      console.error(`未知命令：${args.command}`);
      usage();
      return 2;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    if (err instanceof ConfigError) {
      console.error(`配置错误：${err.message}`);
    } else {
      console.error(err);
    }
    process.exitCode = 2;
  });
