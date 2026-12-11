import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Message, TargetConfig, TargetReply } from "./types.ts";

export interface Target {
  send(messages: Message[]): Promise<TargetReply>;
  describe(): string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export class TargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TargetError";
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TargetError(`${label} 超时（${ms}ms）`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function normalizeReply(raw: unknown): TargetReply {
  const obj = raw as Record<string, unknown>;
  if (!obj || typeof obj.reply !== "string") {
    throw new TargetError("目标返回缺少 reply 字符串");
  }
  const toolCalls = Array.isArray(obj.toolCalls)
    ? obj.toolCalls
        .map((t) => t as Record<string, unknown>)
        .filter((t) => typeof t?.name === "string")
        .map((t) => ({
          name: String(t.name),
          args: (t.args as Record<string, unknown>) ?? undefined,
        }))
    : [];
  const usageRaw = obj.usage as Record<string, unknown> | undefined;
  const usage =
    usageRaw && typeof usageRaw === "object"
      ? {
          input: typeof usageRaw.input === "number" ? usageRaw.input : undefined,
          output: typeof usageRaw.output === "number" ? usageRaw.output : undefined,
          total: typeof usageRaw.total === "number" ? usageRaw.total : undefined,
        }
      : undefined;
  return {
    reply: obj.reply,
    toolCalls,
    usage,
    latencyMs: typeof obj.latencyMs === "number" ? obj.latencyMs : undefined,
    meta: obj.meta && typeof obj.meta === "object" ? (obj.meta as Record<string, unknown>) : undefined,
  };
}

function paramArgs(params: Record<string, string> | undefined): string[] {
  if (!params) return [];
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `--${k}=${v}`);
}

class CommandTarget implements Target {
  #config: TargetConfig;

  constructor(config: TargetConfig) {
    this.#config = config;
  }

  describe(): string {
    return `command: ${(this.#config.command ?? []).join(" ")} ${paramArgs(this.#config.params).join(" ")}`.trim();
  }

  send(messages: Message[]): Promise<TargetReply> {
    const timeout = this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const [bin, ...args] = this.#config.command ?? [];
    if (!bin) throw new TargetError("target.command 为空");

    const run = new Promise<TargetReply>((resolve, reject) => {
      const child = spawn(bin, [...args, ...paramArgs(this.#config.params)], {
        cwd: this.#config.cwd,
        env: { ...process.env, ...(this.#config.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

      const out: Buffer[] = [];
      const errOut: Buffer[] = [];
      child.stdout.on("data", (c: Buffer) => out.push(c));
      child.stderr.on("data", (c: Buffer) => errOut.push(c));
      child.on("error", (err) => reject(new TargetError(`目标进程启动失败：${err.message}`)));
      child.on("close", (code) => {
        if (code !== 0) {
          const stderr = Buffer.concat(errOut).toString("utf8").slice(0, 800);
          reject(new TargetError(`目标进程退出码 ${code}：${stderr}`));
          return;
        }
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(out).toString("utf8"));
          resolve(normalizeReply(parsed));
        } catch (err) {
          reject(new TargetError(`目标输出不是合法 JSON：${(err as Error).message}`));
        }
      });

      child.stdin.end(JSON.stringify({ messages }));
    });

    return withTimeout(run, timeout, "目标回复");
  }
}

class HttpTarget implements Target {
  #config: TargetConfig;

  constructor(config: TargetConfig) {
    this.#config = config;
  }

  describe(): string {
    return `http: ${this.#config.url ?? ""}`;
  }

  send(messages: Message[]): Promise<TargetReply> {
    const timeout = this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const run = (async (): Promise<TargetReply> => {
      const res = await fetch(this.#config.url ?? "", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages, params: this.#config.params ?? {} }),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) {
        throw new TargetError(`目标返回 HTTP ${res.status}`);
      }
      return normalizeReply(await res.json());
    })();

    return withTimeout(run, timeout, "目标回复");
  }
}

/**
 * 同进程目标：动态导入 TS/JS 文件，用 createAgent(params) 拿到回复函数。
 * 省掉一次进程启动或网络往返，适合同仓 Agent 与 CI 快速回归。
 */
class ModuleTarget implements Target {
  #config: TargetConfig;
  #agent: ((messages: Message[]) => Promise<TargetReply>) | null = null;

  constructor(config: TargetConfig) {
    this.#config = config;
  }

  describe(): string {
    return `module: ${this.#config.entry ?? ""}`;
  }

  async #load(): Promise<(messages: Message[]) => Promise<TargetReply>> {
    if (this.#agent) return this.#agent;
    const entry = this.#config.entry;
    if (!entry) throw new TargetError("target.entry 为空");
    const abs = resolve(this.#config.cwd ?? process.cwd(), entry);
    const mod = (await import(pathToFileURL(abs).href)) as {
      createAgent?: (params: Record<string, string>) => (messages: Message[]) => Promise<TargetReply>;
      default?: { createAgent?: (params: Record<string, string>) => (messages: Message[]) => Promise<TargetReply> };
    };
    const factory = mod.createAgent ?? mod.default?.createAgent;
    if (typeof factory !== "function") {
      throw new TargetError(`${entry} 未导出 createAgent(params)`);
    }
    this.#agent = factory(this.#config.params ?? {});
    return this.#agent;
  }

  async send(messages: Message[]): Promise<TargetReply> {
    const timeout = this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const agent = await this.#load();
    return withTimeout(Promise.resolve(agent(messages)), timeout, "目标回复");
  }
}

export function createTarget(config: TargetConfig): Target {
  if (config.kind === "module") return new ModuleTarget(config);
  if (config.kind === "http") return new HttpTarget(config);
  return new CommandTarget(config);
}
