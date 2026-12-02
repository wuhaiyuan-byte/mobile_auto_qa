import React, { useEffect, useState } from 'react';
import {
  Plus,
  Play,
  Pause,
  Square,
  Trash2,
  ArrowUp,
  ArrowDown,
  Code2,
  ListChecks,
  Copy,
  Check,
  Save,
  FileBarChart2,
  Loader2,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Smartphone,
  Terminal,
  Radio,
} from 'lucide-react';
import { api } from '../api';
import type { DeviceDisplaySettings, DeviceItem, StepType, TestReport, TestStep, TestSuite } from '../types';
import { ScrcpyPlayer } from './ScrcpyPlayer';

interface TestStudioPageProps {
  suites: TestSuite[];
  devices: DeviceItem[];
  activeDevice: DeviceItem | null;
  onSelectDevice: (d: DeviceItem) => void;
  onSuitesChanged: () => Promise<void>;
  currentRun: TestReport | null;
  onRunStarted: (run: TestReport) => void;
  onPauseRun: () => void;
  onResumeRun: () => void;
  onStopRun: () => void;
  onOpenReport: (reportId: string) => void;
}

const STEP_TYPE_META: Record<StepType, { label: string; hint: string }> = {
  ai: { label: 'ai · 视觉操作', hint: 'LOCATE + DEEPTHINK' },
  aiAssert: { label: 'aiAssert · 视觉断言', hint: 'INSIGHT' },
  aiQuery: { label: 'aiQuery · 数据提取', hint: 'INSIGHT' },
  aiWaitFor: { label: 'aiWaitFor · 等待界面', hint: 'WAIT' },
  sleep: { label: 'sleep · 固定等待(ms)', hint: '0 TOKEN' },
  runAdbShell: { label: 'runAdbShell · ADB 命令', hint: '0 TOKEN' },
};

const DEFAULT_POPUP_CONTEXT =
  '测试微信小程序过程中，如果出现广告弹窗、新人礼包、领券遮罩、隐私协议、定位或通知授权弹窗，请先点击关闭（× / 暂不 / 取消 / 以后再说 / 允许）处理弹窗，再继续执行原定步骤。';

export const TestStudioPage: React.FC<TestStudioPageProps> = ({
  suites,
  devices,
  activeDevice,
  onSelectDevice,
  onSuitesChanged,
  currentRun,
  onRunStarted,
  onPauseRun,
  onResumeRun,
  onStopRun,
  onOpenReport,
}) => {
  const [selectedSuiteId, setSelectedSuiteId] = useState<string>(suites[0]?.id || '');
  const [draft, setDraft] = useState<TestSuite | null>(suites[0] || null);
  const [viewMode, setViewMode] = useState<'visual' | 'yaml'>('visual');
  const [yamlText, setYamlText] = useState('');
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [saving, setSaving] = useState(false);

  const [execMode, setExecMode] = useState<'demo' | 'live'>(
    activeDevice?.mode === 'demo' ? 'demo' : 'live'
  );
  const [showLiveScreen, setShowLiveScreen] = useState(true);
  const [monitorTab, setMonitorTab] = useState<'screen' | 'logs'>('screen');
  const [deviceSettings, setDeviceSettings] = useState<DeviceDisplaySettings>({
    screenWidth: 1260,
    screenHeight: 2800,
    density: 560,
    streamWidth: 480,
    streamFps: 30,
    streamBitrate: 2000000,
    streamMode: 'scrcpy',
  });
  const [screenNonce, setScreenNonce] = useState(Date.now());

  const isRunning = currentRun?.status === 'running';
  const isPaused = currentRun?.status === 'paused';
  const isActive = isRunning || isPaused;

  const [settingsReadySerial, setSettingsReadySerial] = useState<string | null>(null);

  useEffect(() => {
    if (!activeDevice) return;
    let cancelled = false;
    setSettingsReadySerial(null);
    api
      .getDeviceSettings(activeDevice.serial)
      .then((res) => {
        if (!cancelled) {
          setDeviceSettings(res);
          setSettingsReadySerial(activeDevice.serial);
        }
      })
      .catch(() => {
        if (!cancelled) setSettingsReadySerial(activeDevice.serial);
      });
    return () => {
      cancelled = true;
    };
  }, [activeDevice?.serial]);

  useEffect(() => {
    if (!selectedSuiteId && suites.length > 0) {
      setSelectedSuiteId(suites[0].id);
      setDraft(suites[0]);
    } else if (selectedSuiteId) {
      const found = suites.find((s) => s.id === selectedSuiteId);
      if (found) setDraft(found);
    }
  }, [suites, selectedSuiteId]);

  useEffect(() => {
    if (activeDevice) {
      setExecMode(activeDevice.mode === 'demo' ? 'demo' : 'live');
    }
  }, [activeDevice]);

  const refreshYaml = async (suiteId: string) => {
    const res = await api.getSuiteYaml(suiteId, activeDevice?.serial || 'YOUR_DEVICE_ID');
    setYamlText(res.yaml);
  };

  const handleSaveSuite = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await api.updateSuite(draft.id, draft);
      await onSuitesChanged();
      if (viewMode === 'yaml') await refreshYaml(draft.id);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSuite = async () => {
    const created = await api.createSuite({
      name: `新建小程序用例 ${suites.length + 1}`,
      miniAppName: '目标小程序',
      description: '自定义视觉自动化测试流程',
      steps: [
        {
          id: `st-${Date.now()}`,
          type: 'ai',
          content: '打开微信并进入目标小程序首页',
          note: '',
        },
      ],
    });
    await onSuitesChanged();
    setSelectedSuiteId(created.id);
    setDraft(created);
  };

  const handleDeleteSuite = async (id: string) => {
    await api.deleteSuite(id);
    await onSuitesChanged();
    const rest = suites.filter((s) => s.id !== id);
    setSelectedSuiteId(rest[0]?.id || '');
    setDraft(rest[0] || null);
  };

  const addStep = () => {
    if (!draft) return;
    const next: TestStep = {
      id: `st-${Date.now()}`,
      type: 'ai',
      content: '',
      note: '',
    };
    setDraft({ ...draft, steps: [...draft.steps, next] });
  };

  const updateStep = (idx: number, patch: Partial<TestStep>) => {
    if (!draft) return;
    const steps = draft.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setDraft({ ...draft, steps });
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const target = idx + dir;
    if (target < 0 || target >= draft.steps.length) return;
    const steps = [...draft.steps];
    const [item] = steps.splice(idx, 1);
    steps.splice(target, 0, item);
    setDraft({ ...draft, steps });
  };

  const removeStep = (idx: number) => {
    if (!draft) return;
    setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== idx) });
  };

  const handleSwitchView = async (mode: 'visual' | 'yaml') => {
    setViewMode(mode);
    if (mode === 'yaml' && draft) {
      await api.updateSuite(draft.id, draft);
      await refreshYaml(draft.id);
    }
  };

  const handleStartRun = async () => {
    if (!draft) return;
    await api.updateSuite(draft.id, draft);
    await onSuitesChanged();
    const run = await api.startRun({
      suiteId: draft.id,
      deviceSerial: activeDevice?.serial || 'DEMO-ANDROID-001',
      deviceName: activeDevice?.name || '虚拟演示机',
      executionMode: execMode,
    });
    onRunStarted(run);
  };

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950">
            用例编排与实时执行台
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            自然语言编排小程序步骤，实时同步 Midscene YAML 并在右侧同步查看真机执行画面。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeDevice?.serial || ''}
            onChange={(e) => {
              const d = devices.find((x) => x.serial === e.target.value);
              if (d) onSelectDevice(d);
            }}
            className="px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md bg-white focus:outline-none focus:border-zinc-950"
          >
            {devices.map((d) => (
              <option key={d.id} value={d.serial}>
                {d.name} ({d.online ? '在线' : '离线'})
              </option>
            ))}
          </select>

          {!isActive ? (
            <button
              onClick={handleStartRun}
              disabled={!draft}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              运行当前套件
            </button>
          ) : (
            <>
              {isRunning ? (
                <button
                  onClick={onPauseRun}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-zinc-950 bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-100"
                >
                  <Pause className="w-3.5 h-3.5" />
                  暂停
                </button>
              ) : (
                <button
                  onClick={onResumeRun}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800"
                >
                  <Play className="w-3.5 h-3.5" />
                  继续执行
                </button>
              )}
              <button
                onClick={onStopRun}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800"
              >
                <Square className="w-3.5 h-3.5" />
                终止任务
              </button>
            </>
          )}
        </div>
      </div>

      {/* 3-Column Studio */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Suites List */}
        <div className="lg:col-span-3 bg-white border border-zinc-200 rounded-lg p-4 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-zinc-950">测试套件</span>
            <button
              onClick={handleCreateSuite}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 text-[11px] font-medium text-zinc-700 hover:border-zinc-950"
            >
              <Plus className="w-3 h-3" />
              新建
            </button>
          </div>

          <div className="space-y-2 flex-1">
            {suites.map((s) => {
              const active = s.id === selectedSuiteId;
              return (
                <div
                  key={s.id}
                  onClick={() => {
                    setSelectedSuiteId(s.id);
                    setDraft(s);
                    setViewMode('visual');
                  }}
                  className={`p-3 rounded-md border cursor-pointer transition-colors ${
                    active
                      ? 'border-zinc-950 bg-zinc-950 text-white'
                      : 'border-zinc-200 hover:border-zinc-400 bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-medium leading-snug">{s.name}</div>
                    {suites.length > 1 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteSuite(s.id);
                        }}
                        className={`p-0.5 rounded ${
                          active ? 'text-zinc-400 hover:text-white' : 'text-zinc-400 hover:text-zinc-900'
                        }`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div
                    className={`mt-1.5 text-[10px] font-mono flex items-center justify-between ${
                      active ? 'text-zinc-400' : 'text-zinc-500'
                    }`}
                  >
                    <span className="truncate">{s.miniAppName}</span>
                    <span>{s.steps.length} STEPS</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Center: Visual Step Editor / YAML View */}
        <div className="lg:col-span-5 bg-white border border-zinc-200 rounded-lg p-4 flex flex-col">
          {draft ? (
            <>
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-100">
                <div className="inline-flex rounded-md border border-zinc-200 p-0.5 bg-zinc-50">
                  <button
                    onClick={() => handleSwitchView('visual')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium ${
                      viewMode === 'visual' ? 'bg-white text-zinc-950 shadow-sm' : 'text-zinc-500'
                    }`}
                  >
                    <ListChecks className="w-3.5 h-3.5" />
                    可视化步骤
                  </button>
                  <button
                    onClick={() => handleSwitchView('yaml')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium ${
                      viewMode === 'yaml' ? 'bg-white text-zinc-950 shadow-sm' : 'text-zinc-500'
                    }`}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    Midscene YAML
                  </button>
                </div>

                <button
                  onClick={handleSaveSuite}
                  disabled={saving}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-300 text-xs font-medium text-zinc-800 hover:border-zinc-950"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? '保存中' : '保存'}
                </button>
              </div>

              {viewMode === 'visual' ? (
                <div className="mt-3 space-y-4">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[10px] font-mono uppercase text-zinc-400 mb-1">
                        套件名称
                      </label>
                      <input
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-mono uppercase text-zinc-400 mb-1">
                        目标小程序
                      </label>
                      <input
                        value={draft.miniAppName}
                        onChange={(e) => setDraft({ ...draft, miniAppName: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono uppercase text-zinc-400 mb-1">
                      全局弹窗与异常自处理规则 (Midscene aiActionContext)
                    </label>
                    <textarea
                      rows={2}
                      value={
                        typeof draft.aiActionContext === 'string'
                          ? draft.aiActionContext
                          : DEFAULT_POPUP_CONTEXT
                      }
                      onChange={(e) => setDraft({ ...draft, aiActionContext: e.target.value })}
                      placeholder="留空则不注入额外上下文；推荐保留默认的弹窗自动关闭规则..."
                      className="w-full px-2.5 py-1.5 text-[11px] border border-zinc-300 rounded bg-zinc-50 focus:bg-white focus:outline-none focus:border-zinc-950 resize-none"
                    />
                  </div>

                  <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                    {draft.steps.map((st, idx) => (
                      <div key={st.id} className="p-3 rounded-md border border-zinc-200 bg-zinc-50/50 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="w-5 h-5 rounded bg-zinc-900 text-white text-[10px] font-mono flex items-center justify-center">
                              {idx + 1}
                            </span>
                            <select
                              value={st.type}
                              onChange={(e) => updateStep(idx, { type: e.target.value as StepType })}
                              className="text-xs font-mono border border-zinc-300 rounded px-2 py-1 bg-white focus:outline-none focus:border-zinc-950"
                            >
                              {Object.entries(STEP_TYPE_META).map(([k, m]) => (
                                <option key={k} value={k}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-200/70 text-zinc-600">
                              {STEP_TYPE_META[st.type].hint}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => moveStep(idx, -1)}
                              className="p-1 text-zinc-400 hover:text-zinc-900"
                              title="上移"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => moveStep(idx, 1)}
                              className="p-1 text-zinc-400 hover:text-zinc-900"
                              title="下移"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => removeStep(idx)}
                              className="p-1 text-zinc-400 hover:text-zinc-900"
                              title="删除步骤"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <textarea
                          rows={2}
                          value={st.content}
                          onChange={(e) => updateStep(idx, { content: e.target.value })}
                          placeholder="输入自然语言操作指令或 ADB 命令..."
                          className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950 resize-none"
                        />
                      </div>
                    ))}
                  </div>

                  <button
                    onClick={addStep}
                    className="w-full py-2 rounded-md border border-dashed border-zinc-300 text-xs font-medium text-zinc-600 hover:border-zinc-950 hover:text-zinc-950 flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加测试步骤
                  </button>
                </div>
              ) : (
                <div className="mt-3 flex-1 flex flex-col">
                  <div className="flex justify-end mb-2">
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(yamlText);
                        setCopiedYaml(true);
                        setTimeout(() => setCopiedYaml(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-300 text-[11px] text-zinc-700 hover:border-zinc-950"
                    >
                      {copiedYaml ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedYaml ? '已复制 YAML' : '复制 YAML'}
                    </button>
                  </div>
                  <pre className="flex-1 bg-zinc-950 text-zinc-200 p-4 rounded-md text-xs font-mono overflow-auto leading-relaxed">
                    {yamlText}
                  </pre>
                </div>
              )}
            </>
          ) : (
            <div className="text-xs text-zinc-400 py-10 text-center">请选择或新建一个测试套件</div>
          )}
        </div>

        {/* Right: Live Phone Screen + Runner Console */}
        <div className="lg:col-span-4 bg-white border border-zinc-200 rounded-lg p-4 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-100">
            <div className="inline-flex rounded-md border border-zinc-200 p-0.5 bg-zinc-50">
              <button
                onClick={() => {
                  setMonitorTab('screen');
                  setShowLiveScreen(true);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                  monitorTab === 'screen' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:text-zinc-900'
                }`}
              >
                <Smartphone className="w-3 h-3" />
                实时画面
              </button>
              <button
                onClick={() => setMonitorTab('logs')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                  monitorTab === 'logs' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:text-zinc-900'
                }`}
              >
                <Terminal className="w-3 h-3" />
                执行日志
              </button>
            </div>

            {currentRun && !isActive && (
              <div className="flex items-center gap-1.5">
                {currentRun.midsceneReportUrl && (
                  <a
                    href={currentRun.midsceneReportUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-950 text-zinc-950 text-[11px] font-medium hover:bg-zinc-950 hover:text-white transition-colors"
                  >
                    <ExternalLink className="w-3 h-3" />
                    回放
                  </a>
                )}
                <button
                  onClick={() => onOpenReport(currentRun.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-950 text-white text-[11px] font-medium hover:bg-zinc-800"
                >
                  <FileBarChart2 className="w-3 h-3" />
                  报告
                </button>
              </div>
            )}
          </div>

          {/* Live Phone Screen Preview right inside Test Studio */}
          {monitorTab === 'screen' && (
            <div className="mt-3 flex flex-col items-center space-y-3">
              {activeDevice && activeDevice.online ? (
                <>
                  <div className="w-full flex items-center justify-between text-[11px] font-mono text-zinc-500">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Radio className="w-3 h-3 text-zinc-900 animate-pulse shrink-0" />
                      {activeDevice.name}
                    </span>
                    <button
                      onClick={() => setShowLiveScreen((v) => !v)}
                      className="text-[10px] underline text-zinc-600 hover:text-zinc-950 shrink-0"
                    >
                      {showLiveScreen ? '暂停预览' : '恢复预览'}
                    </button>
                  </div>

                  {showLiveScreen ? (
                    <div className="w-full flex justify-center bg-zinc-100 rounded-lg border border-zinc-200 p-3">
                      <div
                        style={{
                          width: '250px',
                          aspectRatio: `${deviceSettings.screenWidth} / ${deviceSettings.screenHeight}`,
                        }}
                        className="rounded-[22px] border-[5px] border-zinc-900 bg-zinc-950 overflow-hidden shadow-sm shrink-0 flex items-center justify-center"
                      >
                        {settingsReadySerial === activeDevice.serial &&
                        activeDevice.mode !== 'demo' &&
                        deviceSettings.streamMode === 'scrcpy' ? (
                          <ScrcpyPlayer
                            key={activeDevice.serial}
                            serial={activeDevice.serial}
                            maxSize={Math.max(720, Math.round(deviceSettings.streamWidth * 2))}
                            fps={deviceSettings.streamFps || 30}
                            bitrate={deviceSettings.streamBitrate || 2000000}
                            screenWidth={deviceSettings.screenWidth}
                            screenHeight={deviceSettings.screenHeight}
                            reconnectKey={screenNonce}
                            onTap={(x, y) => {
                              api.deviceAction(activeDevice.serial, { type: 'tap', x, y });
                            }}
                            onSwipe={(x1, y1, x2, y2) => {
                              api.deviceAction(activeDevice.serial, {
                                type: 'swipe',
                                x1,
                                y1,
                                x2,
                                y2,
                                duration: 240,
                              });
                            }}
                            onFallback={() => {
                              setDeviceSettings((s) => ({ ...s, streamMode: 'mjpeg' }));
                            }}
                          />
                        ) : (
                          <img
                            src={
                              activeDevice.mode !== 'demo' && deviceSettings.streamMode === 'mjpeg'
                                ? `/api/devices/${encodeURIComponent(activeDevice.serial)}/stream?w=${deviceSettings.streamWidth}&bitrate=${deviceSettings.streamBitrate}&t=${screenNonce}`
                                : `/api/devices/${encodeURIComponent(activeDevice.serial)}/screenshot?t=${screenNonce}`
                            }
                            alt="Live test screen"
                            className="w-full h-full object-contain block"
                          />
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="w-full py-10 text-center text-xs text-zinc-400 bg-zinc-50 rounded-lg border border-zinc-200">
                      画面预览已暂停，点击上方「恢复预览」重新连接
                    </div>
                  )}
                </>
              ) : (
                <div className="w-full py-12 text-center text-xs text-zinc-400 bg-zinc-50 rounded-lg border border-zinc-200">
                  当前目标设备离线，请先在设备中心重连或选择在线设备
                </div>
              )}

              {/* Compact live status bar under screen */}
              {currentRun && (
                <div className="w-full bg-zinc-950 text-zinc-200 rounded-md p-2.5 font-mono text-[10px] max-h-[140px] overflow-y-auto leading-relaxed">
                  {currentRun.logs.slice(-8).map((line, i) => (
                    <div key={i} className="break-all">
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {monitorTab === 'logs' && (!currentRun ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
              <div className="w-10 h-10 rounded-full border border-zinc-200 bg-zinc-50 flex items-center justify-center mb-3">
                <Play className="w-4 h-4 text-zinc-500" />
              </div>
              <div className="text-xs font-medium text-zinc-700">等待启动测试任务</div>
              <div className="text-[11px] text-zinc-400 mt-1">
                点击右上角「运行当前套件」，此处将实时展示每一步的模型分配、耗时与执行日志。
              </div>
            </div>
          ) : (
            <div className="mt-3 flex-1 flex flex-col space-y-3 min-h-0">
              {/* Step progress */}
              <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
                {currentRun.steps.map((st) => (
                  <div
                    key={st.id}
                    className="p-2.5 rounded border border-zinc-200 bg-zinc-50/70 flex items-start justify-between gap-2"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      {st.status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 text-zinc-900 animate-spin mt-0.5 shrink-0" />
                      ) : st.status === 'passed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-zinc-950 mt-0.5 shrink-0" />
                      ) : st.status === 'failed' ? (
                        <XCircle className="w-3.5 h-3.5 text-zinc-950 mt-0.5 shrink-0" />
                      ) : (
                        <span className="w-3.5 h-3.5 rounded-full border border-zinc-300 mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs text-zinc-900 truncate">
                          #{st.index} {st.content}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500 mt-0.5">
                          {st.roleUsed} · {st.modelUsed}
                          {st.durationMs > 0 ? ` · ${(st.durationMs / 1000).toFixed(2)}s` : ''}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Terminal Logs */}
              <div className="flex-1 bg-zinc-950 text-zinc-200 rounded-md p-3 font-mono text-[11px] overflow-y-auto max-h-[300px] leading-relaxed">
                {currentRun.logs.map((line, i) => (
                  <div key={i} className="break-all">
                    {line}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
