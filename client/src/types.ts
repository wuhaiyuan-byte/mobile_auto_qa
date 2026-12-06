export type NavKey = 'overview' | 'devices' | 'models' | 'studio' | 'reports';

export interface SystemStatus {
  platform: string;
  arch: string;
  hostname: string;
  nodeVersion: string;
  appVersion?: string;
  gitCommit?: string;
  gitDate?: string;
  adb: {
    installed: boolean;
    version: string | null;
    error: string | null;
  };
  serverTime: string;
}

export interface DeviceItem {
  id: string;
  name: string;
  serial: string;
  mode: 'usb' | 'wifi' | 'ios-wda' | 'demo';
  ip?: string;
  port?: number | null;
  mjpegPort?: number | null;
  mdnsInstance?: string;
  note?: string;
  online: boolean;
  state: string;
  isEphemeral?: boolean;
  keepAlive?: boolean;
  /** iOS 设备 UDID —— 去重与识别同一台设备的稳定标识 */
  udid?: string;
  /**
   * 物理设备唯一编号（1:1）：
   *   adb:<真序列号> / ios:<UDID> / demo:<id>
   * 不随连接地址变化 —— 用来确认「列表里这条就是那台机器」。
   */
  deviceKey?: string;
  /** 真实机型名（如 iPhone / iPad Air (4th gen)） */
  model?: string;
  /** 机型代号（如 iPhone11,6 / iPad13,1） */
  modelCode?: string;
  /** iOS 无线隧道状态：live=通 / reconnecting=正在重建 / down=断了 */
  tunnelState?: 'live' | 'reconnecting' | 'down';
}

export interface ConnectedDeviceInfo {
  serial: string;
  model: string;
  brand?: string;
  displayName: string;
  androidVersion?: string;
  screenWidth: number;
  screenHeight: number;
  density: number;
  mode: 'usb' | 'wifi' | 'ios-wda';
  ip?: string;
  port?: number | null;
  mjpegPort?: number | null;
  mdnsInstance?: string;
  /** iOS 设备标识：设备出厂定死，用它去重（serial 里的隧道地址每次都变） */
  udid?: string | null;
  /** 机型代号，如 iPhone11,6 / iPad13,1 */
  modelCode?: string | null;
  /** 品类：iPhone / iPad / iPod */
  category?: string;
}

export interface DeviceDisplaySettings {
  screenWidth: number;
  screenHeight: number;
  density: number;
  streamWidth: number;
  streamFps: number;
  streamBitrate: number;
  streamMode: 'scrcpy' | 'mjpeg' | 'snapshot';
}

export interface ModelSlot {
  enabled?: boolean;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  family: string;
}

export interface ModelConfig {
  preset: string;
  defaultModel: ModelSlot;
  insight: ModelSlot;
  locate: ModelSlot;
  options: {
    enableCache: boolean;
    deepThink?: boolean;
    replanningCycleLimit?: number;
    debugAiProfile: boolean;
    httpsProxy: string;
    stepDelayMs: number;
    /**
     * 送进模型的截图缩放因子（1 = 不缩，2 = 宽高减半）。
     * 视觉 token 数与图片面积成正比 —— 缩一半 → token 少 4 倍 → 模型快约 2.3 倍。
     */
    screenshotShrinkFactor?: number;
  };
}

export type StepType =
  | 'ai'
  | 'aiAssert'
  | 'aiQuery'
  | 'aiWaitFor'
  | 'sleep'
  | 'runAdbShell'
  /** 盲测（主题 + 档位）：探索摸底 → 规划 → 执行 三段式 */
  | 'blindTest';

export interface TestStep {
  id: string;
  type: StepType;
  content: string;
  note?: string;
  /** 盲测档位：light 初步 / medium 中度 / deep 深度 */
  depth?: BlindTestDepth;
}

/** 盲测档位 */
export type BlindTestDepth = 'light' | 'medium' | 'deep';

/** 盲测产出：探索发现 + 规划步骤 + 执行结果 */
export interface BlindTestResult {
  theme: string;
  depth: BlindTestDepth;
  depthLabel: string;
  /** 探索发现：这个目标里有什么 */
  inventory: { name: string; detail: string }[];
  /** 规划步骤：两层（业务标题 + 可执行指令） */
  plannedSteps: { title: string; instruction: string; checks: string }[];
  planSource: 'model' | 'fallback' | 'reused';
  explorationReportUrl?: string | null;
  explorationElapsedMs?: number;
  /** 阶段耗时（兼容旧字段） */
  planningElapsedMs?: number;
  executionElapsedMs?: number;
  /** 每一步的成败（--continue-on-error 下可能有步过、有步败） */
  stepResults?: { index: number; title: string; passed: boolean; status: string }[];
}

export interface TestSuite {
  id: string;
  project?: string;
  name: string;
  miniAppName: string;
  description: string;
  aiActionContext?: string;
  updatedAt: string;
  steps: TestStep[];
}

export interface RunStepResult {
  id: string;
  index: number;
  type: StepType;
  content: string;
  status: 'pending' | 'running' | 'passed' | 'failed';
  durationMs: number;
  roleUsed: string;
  modelUsed: string;
  tokens: number;
  message: string;
}

/** 盲测三段式的一个阶段（探索 / 规划 / 执行） */
export interface RunPhase {
  key: 'explore' | 'plan' | 'exec' | string;
  label: string;
  status: 'pending' | 'running' | 'passed' | 'partial' | 'failed' | 'skipped';
  startedAt?: number | null;
  elapsedMs?: number;
  detail?: string;
}

/**
 * 一次跑测的结果状态。
 *
 * `partial`（部分通过）= 执行阶段有步过也有步败 ——
 * 盲测开了「失败继续」，某一步卡住不影响后面的步骤。
 * 这种情况算 failed 会掩盖「大部分步骤其实跑通了」，所以单列一档。
 */
export type RunStatus = 'running' | 'paused' | 'passed' | 'partial' | 'failed' | 'stopped';

/** 通过（含部分通过）算不算「跑通了」 */
export function isRunOk(status?: RunStatus | string): boolean {
  return status === 'passed' || status === 'partial';
}

/** 结果的中文标签 */
export function runStatusLabel(status?: RunStatus | string): string {
  switch (status) {
    case 'passed':
      return '通过';
    case 'partial':
      return '部分通过';
    case 'failed':
      return '失败';
    case 'stopped':
      return '已终止';
    case 'paused':
      return '已暂停';
    case 'running':
      return '运行中';
    default:
      return '—';
  }
}

/** 从日志里提取出来的失败原因 + 可执行建议 */
export interface RunErrorSummary {
  title: string;
  message: string;
  advice: string;
  hint?: string;
  at?: string;
  /** 出错发生在哪个阶段 */
  phase?: string;
  /** 其它阶段的相关错误（往往是连锁反应） */
  related?: { phase?: string; title: string; message: string }[];
}

/** 盲测计划里的一步 */
export interface BlindPlannedStep {
  title: string;
  instruction: string;
  checks?: string;
}

export interface TestReport {
  id: string;
  /** 盲测三段式产出 */
  blindTest?: BlindTestResult;
  /** 三段式阶段进度（探索 / 规划 / 执行） */
  phases?: RunPhase[];
  /** 失败原因摘要 + 可执行建议 */
  errorSummary?: RunErrorSummary | null;
  /** 日志里的关键行（阶段进展 / 错误），完整日志在 logs 里 */
  keyLogs?: string[];
  /** 日志总条数 */
  logCount?: number;
  /** 当前执行到第几步 */
  currentStep?: { index: number; title: string; status: string } | null;
  suiteId: string;
  suiteName: string;
  miniAppName: string;
  deviceSerial: string;
  deviceName: string;
  executionMode: 'live' | 'demo';
  status: 'running' | 'paused' | 'passed' | 'partial' | 'failed' | 'stopped';
  midsceneReportUrl?: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  modelSnapshot: {
    planning: string;
    insight: string;
    locate: string;
    cacheEnabled: boolean;
  };
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    estimatedTokens: number;
  };
  steps: RunStepResult[];
  logs: string[];
}

export interface ReportFlowScreen {
  index: number;
  title: string;
  screenshot?: string | null;
  capturedAt?: number | null;
}

/**
 * 业务步骤 = 一个真实动作组。测试提示步骤与 AI 实际执行步骤完全分离，
 * Step 编号与业务动作一一对应。
 */
export interface ReportFlowStep {
  index: number;
  /** 对应第几个「计划步骤」（盲测三段式时） */
  planIndex?: number;
  from: number;
  to: number;
  status: 'passed' | 'failed';
  /** 动作是否真的执行了（false = 定位失败/被取消） */
  executed?: boolean;
  durationMs?: number | null;
  actionType?: string | null;
  raw: string;
  errorMessage?: string | null;
  /** blank = 动作瞬间的画面还是空白/加载中（页面渲染慢） */
  loadingState?: 'ok' | 'blank' | 'unknown';
  loadingDetail?: string | null;
  /** 页面渲染完成耗时（毫秒），来自跑测期间记录的画面变化时间线 */
  settleMs?: number | null;
  title?: string;
  description?: string;
  businessResult?: string;
}

/** 耗时分解：把一次跑测的时间拆成「模型时间」与「设备/等待时间」 */
export interface ReportTimingStats {
  taskCount: number;
  totalMs: number;
  /** 模型调用耗时合计 */
  modelMs: number;
  /** 设备操作 + 等待耗时合计 */
  deviceMs: number;
  /** 模型时间占比（%） */
  modelPct: number;
  byKind: { kind: string; count: number; cost: number; model: number }[];
  slowest: {
    kind: string;
    costMs: number;
    modelMs: number;
    status: string | null;
    error: string | null;
    /** AI 决策后的截图耗时（iOS 上这个经常是瓶颈） */
    captureAfterCallingMs: number;
    /** 模型决策耗时 */
    callAiMs: number;
  }[];
}

export interface ReportFlow {
  filename: string;
  /** 实际服务各任务的模型（从 Midscene 报告的 usage 读取，不是回显配置） */
  modelUsage?: { planning?: string[]; insight?: string[]; action?: string[] };
  /** 耗时分解（时间花在哪了） */
  timingStats?: ReportTimingStats | null;
  screens: ReportFlowScreen[];
  steps: ReportFlowStep[];
  hasSemantics: boolean;
  semanticsUpdatedAt?: string | null;
}

export interface ReportSemanticSummary {
  index: number;
  title: string;
  description: string;
  result?: string;
}
