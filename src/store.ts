import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Run, ScenarioResult } from "./types.ts";

export interface StoredRunSummary {
  id: string;
  suiteId: string;
  version: string;
  createdAt: string;
  status: Run["status"];
  passRate: number;
}

export class Store {
  #db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.#db = new DatabaseSync(dbPath);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        suite_id TEXT NOT NULL,
        version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL,
        pass_rate REAL NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runs_suite ON runs(suite_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS baselines (
        suite_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        set_at TEXT NOT NULL
      );
    `);
  }

  saveRun(run: Run): void {
    this.#db
      .prepare(
        "INSERT INTO runs (id, suite_id, version, created_at, status, pass_rate, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(run.id, run.suiteId, run.version, run.createdAt, run.status, run.metrics.passRate, JSON.stringify(run));
  }

  getRun(runId: string): Run | null {
    const row = this.#db.prepare("SELECT payload FROM runs WHERE id = ?").get(runId) as
      | { payload: string }
      | undefined;
    return row ? (JSON.parse(row.payload) as Run) : null;
  }

  latestRun(suiteId: string, before?: string): Run | null {    const row = before
      ? (this.#db
          .prepare("SELECT payload FROM runs WHERE suite_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT 1")
          .get(suiteId, before) as { payload: string } | undefined)
      : (this.#db
          .prepare("SELECT payload FROM runs WHERE suite_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(suiteId) as { payload: string } | undefined);
    return row ? (JSON.parse(row.payload) as Run) : null;
  }

  /** 按版本标签取最近一次运行（compare 命令支持传版本名而不是 runId）。 */
  latestRunOfVersion(suiteId: string, version: string): Run | null {
    const row = this.#db
      .prepare("SELECT payload FROM runs WHERE suite_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1")
      .get(suiteId, version) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as Run) : null;
  }

  listRuns(suiteId: string, limit = 20): StoredRunSummary[] {
    const rows = this.#db
      .prepare(
        "SELECT id, suite_id, version, created_at, status, pass_rate FROM runs WHERE suite_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(suiteId, limit) as {
      id: string;
      suite_id: string;
      version: string;
      created_at: string;
      status: string;
      pass_rate: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      suiteId: r.suite_id,
      version: r.version,
      createdAt: r.created_at,
      status: r.status as Run["status"],
      passRate: r.pass_rate,
    }));
  }

  listSuites(): { suiteId: string; runs: number; lastRunAt: string | null }[] {
    const rows = this.#db
      .prepare("SELECT suite_id, COUNT(*) AS n, MAX(created_at) AS last FROM runs GROUP BY suite_id")
      .all() as { suite_id: string; n: number; last: string | null }[];
    return rows.map((r) => ({ suiteId: r.suite_id, runs: r.n, lastRunAt: r.last }));
  }

  setBaseline(suiteId: string, runId: string): void {
    this.#db
      .prepare(
        "INSERT INTO baselines (suite_id, run_id, set_at) VALUES (?, ?, ?) ON CONFLICT(suite_id) DO UPDATE SET run_id = excluded.run_id, set_at = excluded.set_at",
      )
      .run(suiteId, runId, new Date().toISOString());
  }

  getBaseline(suiteId: string): Run | null {
    const row = this.#db.prepare("SELECT run_id FROM baselines WHERE suite_id = ?").get(suiteId) as
      | { run_id: string }
      | undefined;
    return row ? this.getRun(row.run_id) : null;
  }

  /**
   * 取近 N 次运行里某个场景的结果，用于 flaky 检测。
   * 只比较同一版本标签的运行：跨版本比较会把"改坏了"误判成"不稳定"。
   */
  recentScenarioResults(
    suiteId: string,
    version: string,
    limit = 10,
  ): Map<string, ScenarioResult["status"][]> {
    const rows = this.#db
      .prepare("SELECT payload FROM runs WHERE suite_id = ? AND version = ? ORDER BY created_at DESC LIMIT ?")
      .all(suiteId, version, limit) as { payload: string }[];
    const out = new Map<string, ScenarioResult["status"][]>();
    for (const row of rows) {
      const run = JSON.parse(row.payload) as Run;
      for (const result of run.results) {
        const list = out.get(result.scenarioId) ?? [];
        list.push(result.status);
        out.set(result.scenarioId, list);
      }
    }
    return out;
  }
}

export function defaultDbPath(root: string): string {
  return join(root, "data", "regress.db");
}
