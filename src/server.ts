import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { listSuites, loadSuite } from "./config.ts";
import { decideGate, diffRuns, flakyScenarios } from "./diff.ts";
import { defaultDbPath, Store } from "./store.ts";
import { renderDashboard, renderDiff, renderError, renderRun, renderRuns, layout } from "./ui.ts";
import type { GatePolicy, GateResult, Run } from "./types.ts";

export interface ServerOptions {
  root: string;
  port: number;
}

interface SuiteCardData {
  suiteId: string;
  name: string;
  runs: { id: string; version: string; passRate: number; createdAt: string; status: string }[];
  baselineId: string | null;
  gateMin: number | null;
}

function suitePolicy(root: string, suiteId: string): GatePolicy | null {
  try {
    return loadSuite(root, suiteId).gate;
  } catch {
    return null;
  }
}

function cardFor(root: string, store: Store, suiteId: string, fallbackName?: string): SuiteCardData {
  let name = fallbackName ?? suiteId;
  let gateMin: number | null = null;
  try {
    const suite = loadSuite(root, suiteId);
    name = suite.name;
    gateMin = suite.gate.minPassRate;
  } catch {
    // 套件文件被删掉时，历史运行仍然可比。
  }
  const runs = store.listRuns(suiteId, 8);
  const baseline = store.getBaseline(suiteId);
  return { suiteId, name, runs, baselineId: baseline?.id ?? null, gateMin };
}

function gateFor(root: string, store: Store, run: Run): { gate: GateResult; baselineId: string | null } {
  const policy = suitePolicy(root, run.suiteId);
  const baseline = store.getBaseline(run.suiteId);
  const baselineId = baseline?.id ?? null;
  const flaky = flakyScenarios(store.recentScenarioResults(run.suiteId, run.version));
  if (!policy) {
    return {
      gate: { decision: "warn", reasons: ["找不到套件配置，无法判断门禁"], diff: null },
      baselineId,
    };
  }
  if (!baseline || baseline.id === run.id) {
    return { gate: decideGate(run, policy, null, flaky), baselineId };
  }
  const diff = diffRuns(baseline, run, policy);
  return { gate: decideGate(run, policy, diff, flaky), baselineId };
}

export function startServer(options: ServerOptions): void {
  const { root, port } = options;
  const store = new Store(defaultDbPath(root));

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    const send = (status: number, body: string, type = "text/html; charset=utf-8"): void => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    const json = (status: number, data: unknown): void => {
      send(status, JSON.stringify(data, null, 2), "application/json; charset=utf-8");
    };

    try {
      if (url.pathname === "/api/suites") {
        const suites = listSuites(root).map(({ id }) => cardFor(root, store, id));
        json(200, suites);
        return;
      }
      if (url.pathname.startsWith("/api/runs/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/runs/".length));
        const run = store.getRun(id);
        if (!run) return json(404, { error: "run not found" });
        return json(200, run);
      }
      if (url.pathname === "/api/runs") {
        const suite = url.searchParams.get("suite");
        if (!suite) return json(400, { error: "suite 参数必填" });
        return json(200, store.listRuns(suite, 50));
      }

      if (url.pathname === "/runs") {
        const all = listSuites(root).flatMap(({ id }) => store.listRuns(id, 50));
        all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        send(200, layout("运行记录", renderRuns(all), "/runs"));
        return;
      }

      if (url.pathname.startsWith("/runs/")) {
        const id = decodeURIComponent(url.pathname.slice("/runs/".length));
        const run = store.getRun(id);
        if (!run) return send(404, layout("找不到运行", renderError(`找不到运行 ${id}`)));
        const { gate, baselineId } = gateFor(root, store, run);
        return send(200, layout(`${run.suiteId} @ ${run.version}`, renderRun(run, baselineId, gate)));
      }

      if (url.pathname === "/diff") {
        const currentId = url.searchParams.get("current");
        const baselineId = url.searchParams.get("baseline");
        if (!currentId || !baselineId) {
          return send(400, layout("参数缺失", renderError("缺少 current / baseline 参数")));
        }
        const current = store.getRun(currentId);
        const baseline = store.getRun(baselineId);
        if (!current || !baseline) {
          return send(404, layout("找不到运行", renderError("找不到指定的运行")));
        }
        const policy = suitePolicy(root, current.suiteId) ?? {
          minPassRate: 0.8,
          blockOnRegression: true,
        };
        const diff = diffRuns(baseline, current, policy);
        const flaky = flakyScenarios(store.recentScenarioResults(current.suiteId, current.version));
        const gate = decideGate(current, policy, diff, flaky);
        return send(200, layout("基线对比", renderDiff(diff, gate)));
      }

      if (url.pathname === "/" || url.pathname === "") {
        const known = new Set(listSuites(root).map((s) => s.id));
        for (const row of store.listSuites()) known.add(row.suiteId);
        const cards = [...known].map((id) => cardFor(root, store, id));
        cards.sort((a, b) => a.suiteId.localeCompare(b.suiteId));
        return send(200, layout("概览", renderDashboard(cards), "/"));
      }

      return send(404, layout("未知路径", renderError(`未知路径 ${url.pathname}`)));
    } catch (err) {
      return send(500, layout("出错了", renderError((err as Error).message)));
    }
  });

  server.listen(port, () => {
    console.log(`\n  看板已启动：\x1b[36mhttp://localhost:${port}\x1b[0m`);
    console.log(`  数据：${join(root, "data", "regress.db")}（Ctrl+C 退出）\n`);
  });
}

// 供 `node src/server.ts` 直接启动
if (process.argv[1] && /server\.ts$/.test(process.argv[1])) {
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex > -1 ? process.argv[rootIndex + 1] : process.cwd();
  const portIndex = process.argv.indexOf("--port");
  const port = portIndex > -1 ? Number(process.argv[portIndex + 1]) : 4600;
  startServer({ root, port });
}

export { readFileSync };
