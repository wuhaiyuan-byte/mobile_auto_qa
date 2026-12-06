import type {
  ConnectedDeviceInfo,
  DeviceDisplaySettings,
  DeviceItem,
  ModelConfig,
  SystemStatus,
  TestReport,
  ReportFlow,
  ReportSemanticSummary,
  TestSuite,
} from './types';

async function request<T>(url: string, options?: RequestInit, timeoutMs = 15000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      ...options,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('请求超时，请检查设备网络状态或重试');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  getSystemStatus: () => request<SystemStatus>('/api/system/status'),

  getDevices: () =>
    request<{ adbInstalled: boolean; adbVersion: string | null; devices: DeviceItem[] }>('/api/devices'),

  connectWifi: (payload: { ip: string; port: number; name?: string; save?: boolean }) =>
    request<{ ok: boolean; message: string; target?: string; device?: ConnectedDeviceInfo | null }>(
      '/api/devices/connect',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  connectIosWda: (payload: {
    host: string;
    wdaPort?: number;
    mjpegPort?: number;
    name?: string;
    save?: boolean;
    udid?: string;
    deviceName?: string;
    productType?: string;
  }) =>
    request<{ ok: boolean; message: string; device?: ConnectedDeviceInfo | null }>('/api/devices/connect-ios', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ---- iPhone 无线连接（Wi-Fi 隧道 + 远程 WDA）----

  /** 先决条件自检：配对记录 / pymobiledevice3 是否就位 */
  iosWirelessPreflight: () =>
    request<{
      ok: boolean;
      ready: boolean;
      hasPairingRecord: boolean;
      pairingUdid: string | null;
      pairedDevices: string[];
      pymobiledevice3: boolean;
      pymobiledevice3Bin: string | null;
      python: string;
    }>('/api/ios/wireless/preflight'),

  /** 扫描局域网里的 Apple 设备（mDNS） */
  iosWirelessScan: () =>
    request<{ ok: boolean; devices: { ip: string; name: string; port: number }[]; message: string }>(
      '/api/ios/wireless/scan'
    ),

  /** 发起无线连接（异步建隧道，30~90s） */
  iosWirelessConnect: (payload: {
    host: string;
    udid?: string;
    bundle?: string;
    save?: boolean;
    name?: string;
    deviceName?: string;
    productType?: string;
  }) =>
    request<{ ok: boolean; connectionId?: string; message: string }>('/api/ios/wireless/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** 轮询连接进度 */
  iosWirelessStatus: (id: string) =>
    request<{
      ok: boolean;
      message?: string;
      connection?: {
        id: string;
        host: string;
        udid: string | null;
        state: string;
        wdaHost: string | null;
        wdaPort: number;
        deviceAddress: string | null;
        progress: string[];
        error: string | null;
      };
    }>(`/api/ios/wireless/status/${encodeURIComponent(id)}`),

  /** 断开无线连接 */
  iosWirelessDisconnect: (id: string) =>
    request<{ ok: boolean; message: string }>(`/api/ios/wireless/disconnect/${encodeURIComponent(id)}`, {
      method: 'POST',
    }),

  /** 列出所有无线连接会话 */
  iosWirelessConnections: () =>
    request<{
      ok: boolean;
      connections: {
        id: string;
        host: string;
        udid: string | null;
        state: string;
        wdaHost: string | null;
        wdaPort: number;
        deviceAddress: string | null;
        progress: string[];
        error: string | null;
      }[];
    }>('/api/ios/wireless/connections'),

  // ---- iPhone 设备注册（上传配对记录）----

  /** 「怎么拿到配对记录」的操作提示（含本机真实的 pymobiledevice3 路径） */
  iosRegisterHint: () =>
    request<{
      ok: boolean;
      hasPmd: boolean;
      pairCommand: string;
      pairRecordDir: string;
      dumpCommand: string;
      hasDumpScript: boolean;
    }>('/api/ios/register/hint'),

  /** 校验并安装配对记录 */
  iosRegisterPair: (payload: { filename: string; contentBase64: string }) =>
    request<{
      ok: boolean;
      message: string;
      udid?: string;
      installed?: { user: boolean; root: boolean };
      warnings?: string[];
    }>('/api/ios/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** 探测设备信息与 WDA 签名（不传 host 则按 UDID 自动定位：已知 IP 优先 → 匹配不到再扫网段） */
  iosRegisterProbe: (host: string, udid?: string) =>
    request<{
      ok: boolean;
      message: string;
      ip?: string;
      via?: string;
      device: {
        name: string | null;
        iosVersion: string | null;
        udid: string | null;
        model: string | null;
        productType?: string | null;
        ip?: string;
      } | null;
      wda: {
        bundleId: string;
        displayName: string;
        signerIdentity: string;
        teamId: string;
        version: string;
      } | null;
      wdaCandidates: {
        bundleId: string;
        displayName: string;
        signerIdentity: string;
        teamId: string;
        version: string;
        isWda: boolean;
      }[];
    }>(`/api/ios/register/probe${host ? `?host=${encodeURIComponent(host)}` : ''}${udid ? `${host ? '&' : '?'}udid=${encodeURIComponent(udid)}` : ''}`),

  pairWifi: (payload: { ip: string; port: number; pairingCode: string }) =>
    request<{
      ok: boolean;
      message: string;
      autoConnected?: boolean;
      device?: ConnectedDeviceInfo | null;
    }>('/api/devices/pair', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  confirmAddDevice: (payload: ConnectedDeviceInfo & { name: string }) =>
    request<{ ok: boolean; device: DeviceItem }>('/api/devices/confirm-add', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanUsbDevices: () =>
    request<{ ok: boolean; devices: ConnectedDeviceInfo[] }>('/api/devices/usb-scan'),

  startQrSession: () =>
    request<{ id: string; qrSvg: string; phase: string; message: string; expiresAt: number }>(
      '/api/devices/qr-session/start',
      { method: 'POST' }
    ),

  getQrSession: (id: string) =>
    request<{
      id: string;
      phase: 'waiting_scan' | 'pairing' | 'connecting' | 'ready' | 'error' | 'expired';
      message: string;
      device: ConnectedDeviceInfo | null;
    }>(`/api/devices/qr-session/${encodeURIComponent(id)}`),

  cancelQrSession: (id: string) =>
    request<{ ok: boolean }>(`/api/devices/qr-session/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  disconnectWifi: (target?: string) =>
    request<{ ok: boolean; message: string }>('/api/devices/disconnect', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),

  reconnectTrusted: () =>
    request<{ ok: boolean; message: string }>('/api/devices/reconnect-trusted', {
      method: 'POST',
    }),

  reconnectDevice: (payload: { serial?: string; ip?: string; port?: number | null; mdnsInstance?: string }) =>
    request<{
      ok: boolean;
      serial?: string;
      message: string;
      /** iOS 重建隧道是异步的（30~90s），前端要轮询进度 */
      async?: boolean;
      connectionId?: string;
    }>('/api/devices/reconnect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  enableTcpip: (serial: string, port = 5555) =>
    request<{ ok: boolean; message: string }>('/api/devices/tcpip', {
      method: 'POST',
      body: JSON.stringify({ serial, port }),
    }),

  renameSavedDevice: (id: string, name: string) =>
    request<{ ok: boolean; device: DeviceItem }>(`/api/devices/saved/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deleteSavedDevice: (id: string) =>
    request<{ ok: boolean }>(`/api/devices/saved/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  deviceAction: (serial: string, action: Record<string, unknown>) =>
    request<{ ok: boolean; message: string }>(`/api/devices/${encodeURIComponent(serial)}/action`, {
      method: 'POST',
      body: JSON.stringify(action),
    }),

  getDeviceSettings: (serial: string) =>
    request<DeviceDisplaySettings>(`/api/devices/${encodeURIComponent(serial)}/settings`),

  saveDeviceSettings: (serial: string, settings: DeviceDisplaySettings) =>
    request<{ ok: boolean; settings: DeviceDisplaySettings }>(
      `/api/devices/${encodeURIComponent(serial)}/settings`,
      {
        method: 'PUT',
        body: JSON.stringify(settings),
      }
    ),

  detectDeviceResolution: (serial: string) =>
    request<{ ok: boolean; settings: DeviceDisplaySettings }>(
      `/api/devices/${encodeURIComponent(serial)}/detect-resolution`,
      { method: 'POST' }
    ),

  setDeviceKeepAlive: (serial: string, enabled: boolean) =>
    request<{ ok: boolean; keepAlive: boolean; message: string }>(
      `/api/devices/${encodeURIComponent(serial)}/keep-alive`,
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }
    ),

  getModelConfig: () => request<ModelConfig>('/api/config/models'),

  saveModelConfig: (config: ModelConfig) =>
    request<{ ok: boolean; modelConfig: ModelConfig }>('/api/config/models', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  testModelConnection: (slot: { baseUrl: string; apiKey: string; modelName: string }) =>
    request<{ ok: boolean; latencyMs?: number; message: string }>('/api/config/models/test', {
      method: 'POST',
      body: JSON.stringify(slot),
    }),

  getModelEnvText: async () => {
    const res = await fetch('/api/config/models/env');
    return res.text();
  },

  getSuites: () => request<TestSuite[]>('/api/suites'),

  createSuite: (suite: Partial<TestSuite>) =>
    request<TestSuite>('/api/suites', { method: 'POST', body: JSON.stringify(suite) }),

  updateSuite: (id: string, suite: Partial<TestSuite>) =>
    request<TestSuite>(`/api/suites/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(suite),
    }),

  deleteSuite: (id: string) =>
    request<{ ok: boolean }>(`/api/suites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  importSuiteYaml: (payload: { yamlText: string; project?: string; miniAppName?: string }) =>
    request<{ ok: boolean; suites: TestSuite[]; count: number }>('/api/suites/import-yaml', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSuiteYaml: (id: string, options?: { includeDevice?: boolean; deviceSerial?: string }) =>
    request<{ yaml: string }>(`/api/suites/${encodeURIComponent(id)}/yaml`, {
      method: 'POST',
      body: JSON.stringify(options || { includeDevice: false }),
    }),

  startRun: (payload: {
    suiteId: string;
    deviceSerial: string;
    deviceName: string;
    executionMode: 'live' | 'demo';
  }) =>
    request<TestReport>('/api/runs/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRun: (id: string) => request<TestReport>(`/api/runs/${encodeURIComponent(id)}`),

  getActiveRun: () => request<{ active: TestReport | null }>('/api/runs/active'),

  /** 所有正在跑/暂停的任务（平台支持多任务并发） */
  getActiveRuns: () =>
    request<{ active: TestReport | null; runs: TestReport[] }>('/api/runs/active'),

  pauseRun: (id: string) =>
    request<{ ok: boolean; run: TestReport }>(`/api/runs/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    }),

  resumeRun: (id: string) =>
    request<{ ok: boolean; run: TestReport }>(`/api/runs/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }),

  stopRun: (id: string) =>
    request<{ ok: boolean; run: TestReport }>(`/api/runs/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),

  getReports: () => request<TestReport[]>('/api/reports'),

  getReportFlow: (filename: string) =>
    request<ReportFlow>(`/api/midscene-reports/${encodeURIComponent(filename)}/flow`),

  getReportSemantics: (filename: string, force = false) =>
    request<{
      summaries: ReportSemanticSummary[];
      updatedAt?: string;
      error?: string;
      partial?: boolean;
      warning?: string;
    }>(
      `/api/midscene-reports/${encodeURIComponent(filename)}/semantics${force ? '?force=1' : ''}`,
      { method: 'POST' },
      60000
    ),

  deleteReport: (id: string) =>
    request<{ ok: boolean }>(`/api/reports/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
