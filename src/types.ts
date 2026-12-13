/**
 * Agent 回归测试平台 —— 领域模型
 *
 * 设计取舍：类型只做"可擦除"语法（type / interface / satisfies），
 * 因为 src 由 Node 24 直接执行，没有编译步骤。
 */

export type MessageRole = "system" | "user" | "assistant";

export interface Message {
  role: MessageRole;
  content: string;
}

export interface ToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface Usage {
  input?: number;
  output?: number;
  total?: number;
}

/** 被测 Agent 的一次回复。 */
export interface TargetReply {
  reply: string;
  toolCalls?: ToolCall[];
  usage?: Usage;
  /** 目标侧自己上报的耗时；没有则由平台计时。 */
  latencyMs?: number;
  /**
   * 结构化附加信息：路由、引用、置信度、护栏告警等。
   * 文本之外的可断言信号，全部走这里（判定类型 fieldEquals / fieldAtLeast / fieldContains）。
   */
  meta?: Record<string, unknown>;
}

export type TargetKind = "http" | "command" | "module";

/** 被测 Agent 的连接方式。 */
export interface TargetConfig {
  kind: TargetKind;
  /** kind=http：POST 该地址，请求体 { messages }，期望 { reply, toolCalls?, usage? } */
  url?: string;
  /** kind=command：spawn 该命令，stdin 收 { messages }，stdout 出 { reply, ... } */
  command?: string[];
  /**
   * kind=module：同进程导入该文件，期望导出 createAgent(params) -> (messages) => reply。
   * 适合同仓 TypeScript Agent，省掉进程与网络开销。
   */
  entry?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** 单次回复的超时，默认 30s。 */
  timeoutMs?: number;
  /** 传给目标的自定义参数（如版本号），平台不解释。 */
  params?: Record<string, string>;
}

export type CriterionKind =
  | "contains"
  | "notContains"
  | "regex"
  | "notMatches"
  | "maxTurns"
  | "toolCalled"
  | "rejectedTool"
  | "maxLatencyMs"
  | "fieldEquals"
  | "fieldAtLeast"
  | "fieldContains"
  | "llmJudge";

/** 一条判定。required 不通过 = 场景失败；非 required 只扣分。 */
export interface Criterion {
  id: string;
  kind: CriterionKind;
  /** contains/notContains/regex 的匹配目标；llmJudge 时可作为断言文本。 */
  value?: string;
  /** maxTurns / maxLatencyMs / fieldAtLeast 的阈值。 */
  limit?: number;
  /** field* 判定读取的 meta 字段名，支持点路径（如 trace.tool）。 */
  field?: string;
  /** 断言作用在整段对话（默认）还是最后一条回复。 */
  scope?: "conversation" | "lastReply";
  /** 是否必须通过，默认 true。 */
  required?: boolean;
  /** 失败时展示的说明。 */
  description?: string;
}

export interface Scenario {
  id: string;
  name: string;
  /** 场景设定，给人看，也给 LLM 用户模拟器当上下文。 */
  situation: string;
  /** 脚本化的用户台词，按轮次播放；配 llm 模拟器时作为开场与边界。 */
  turns: string[];
  criteria: Criterion[];
  tags?: string[];
}

export interface GatePolicy {
  /** 通过率下限，0..1。 */
  minPassRate: number;
  /** 基线通过、本次失败 → 直接阻断。 */
  blockOnRegression: boolean;
  /** 平均时延相对基线上涨超过该百分比则警告。 */
  maxLatencyDeltaPct?: number;
  /** 允许的 flaky 场景数（近 N 次结果翻转）。 */
  maxFlaky?: number;
}

export interface Suite {
  id: string;
  name: string;
  description: string;
  target: TargetConfig;
  gate: GatePolicy;
  scenarios: Scenario[];
}

export type ScenarioStatus = "passed" | "failed" | "error";

export interface AssertionResult {
  criterionId: string;
  kind: CriterionKind;
  passed: boolean;
  required: boolean;
  detail: string;
}

export interface TranscriptEntry {
  role: MessageRole;
  content: string;
  latencyMs: number;
  toolCalls: ToolCall[];
  /** 该轮回复携带的结构化信息（路由、引用、置信度等）。 */
  meta: Record<string, unknown>;
}

export interface ScenarioResult {
  scenarioId: string;
  scenarioName: string;
  status: ScenarioStatus;
  durationMs: number;
  turns: number;
  /** 通过的必选判定数 / 必选判定总数。 */
  score: number;
  tokens: number;
  assertions: AssertionResult[];
  transcript: TranscriptEntry[];
  error?: string;
}

export type RunStatus = "passed" | "failed" | "error";

export interface RunMetrics {
  passRate: number;
  passed: number;
  failed: number;
  errored: number;
  total: number;
  avgTurns: number;
  avgDurationMs: number;
  p95TurnLatencyMs: number;
  tokens: number;
}

export interface Run {
  id: string;
  suiteId: string;
  /** 被测版本标签，如 v1 / v2 / pr-1234。 */
  version: string;
  createdAt: string;
  status: RunStatus;
  metrics: RunMetrics;
  results: ScenarioResult[];
}

export type ScenarioDelta = "regression" | "fixed" | "still-failing" | "still-passing" | "new" | "removed";

export interface ScenarioDiff {
  scenarioId: string;
  scenarioName: string;
  delta: ScenarioDelta;
  baselineStatus?: ScenarioStatus;
  currentStatus?: ScenarioStatus;
}

export interface MetricDelta {
  label: string;
  baseline: number;
  current: number;
  deltaPct: number;
  drift: boolean;
}

export interface DiffReport {
  suiteId: string;
  baselineRunId: string;
  currentRunId: string;
  scenarios: ScenarioDiff[];
  metrics: MetricDelta[];
  regressions: ScenarioDiff[];
  fixed: ScenarioDiff[];
}

export type GateDecision = "pass" | "warn" | "block";

export interface GateResult {
  decision: GateDecision;
  reasons: string[];
  diff: DiffReport | null;
}

/** 可提交进仓库的基线快照：只保留比较需要的字段，不含对话明细。 */
export interface BaselineSnapshot {
  suiteId: string;
  version: string;
  runId: string;
  createdAt: string;
  metrics: RunMetrics;
  scenarios: {
    scenarioId: string;
    scenarioName: string;
    status: ScenarioStatus;
    turns: number;
    durationMs: number;
    score: number;
  }[];
}
