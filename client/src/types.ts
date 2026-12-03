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
  };
}

export type StepType = 'ai' | 'aiAssert' | 'aiQuery' | 'aiWaitFor' | 'sleep' | 'runAdbShell';

export interface TestStep {
  id: string;
  type: StepType;
  content: string;
  note?: string;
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

export interface TestReport {
  id: string;
  suiteId: string;
  suiteName: string;
  miniAppName: string;
  deviceSerial: string;
  deviceName: string;
  executionMode: 'live' | 'demo';
  status: 'running' | 'paused' | 'passed' | 'failed' | 'stopped';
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
