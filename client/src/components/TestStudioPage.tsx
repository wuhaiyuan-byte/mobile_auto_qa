import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Folder,
  FolderOpen,
  FolderPlus,
  Upload,
  Download,
  Sparkles,
  ChevronRight,
  ChevronDown,
  Search,
  X,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../api';
import type {
  BlindTestDepth,
  DeviceDisplaySettings,
  DeviceItem,
  StepType,
  TestReport,
  TestStep,
  TestSuite,
} from '../types';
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
  blindTest: { label: '盲测 · 主题(探索→规划→执行)', hint: '三段式' },
};

/** 盲测档位 */
const BLIND_TEST_DEPTHS: { key: BlindTestDepth; label: string; desc: string }[] = [
  { key: 'light', label: '初步', desc: '快速摸底主要入口，只验证最核心的几条路径（探索约 1.5 分钟）' },
  { key: 'medium', label: '中度', desc: '覆盖每个一级入口，每个入口验证一个代表性内容（探索约 4 分钟）' },
  { key: 'deep', label: '深度', desc: '所有入口与二级页面都过一遍，每个可测点都排一步（探索约 8 分钟）' },
];

const DEFAULT_POPUP_CONTEXT =
  '测试微信小程序过程中，如果出现广告弹窗、新人礼包、领券遮罩、隐私协议、定位或通知授权弹窗，请先点击关闭（× / 暂不 / 取消 / 以后再说 / 允许）处理弹窗，再继续执行原定步骤。';

const AI_YAML_PROMPT_TEMPLATE = `你是一名资深移动端自动化测试工程师，请根据我提供的功能需求，生成一份**标准、与设备解耦的 Midscene YAML 测试脚本**，以便直接导入 AutoQA Studio 执行。

### 严格规范
1. **禁止包含任何设备绑定字段**：不要输出 \`android:\`、\`deviceId:\`、\`ios:\` 等机器信息（执行平台会在运行时动态注入目标设备）。
2. **仅输出纯 YAML 代码块**，不要夹杂多余解释文字。
3. **顶层结构必须包含 \`agent\` 和 \`tasks\`**：
   - \`agent.replanningCycleLimit\`: 建议 \`30\`
   - \`agent.aiActionContext\`: 写明弹窗/权限遮罩自处理规则
   - \`tasks\`: 数组，每个元素包含 \`name\`（用例名）和 \`flow\`（步骤数组）
4. **支持的步骤指令（每一步必须原子化、清晰、可视觉定位）**：
   - \`- ai: "自然语言操作"\` + \`deepThink: true\`（点击、滑动、输入、切换 Tab 等）
   - \`- aiWaitFor: "等待某页面或元素出现"\` + \`timeout: 15000\`
   - \`- aiAssert: "断言页面上出现某文案、价格或状态"\`
   - \`- aiQuery: "提取页面中的关键信息（如订单号、金额）"\`
   - \`- sleep: 2000\`（固定等待毫秒数）
5. **编写技巧**：
   - 操作步骤描述具体视觉特征（如“点击底部导航栏的「购物车」图标”、“在顶部搜索框输入「拿铁」并点击搜索”）。
   - 每个关键页面跳转后加一句 \`aiAssert\` 或 \`aiWaitFor\` 校验结果，避免盲目往下点。

### 输出格式示例
\`\`\`yaml
agent:
  replanningCycleLimit: 30
  aiActionContext: "测试微信小程序过程中，如果出现广告弹窗、新人礼包、领券遮罩、隐私协议、定位或通知授权弹窗，请先点击关闭（× / 暂不 / 取消 / 以后再说 / 允许）处理弹窗，再继续执行原定步骤。"
tasks:
  - name: "小程序商品搜索与加购主流程"
    flow:
      - ai: "打开微信，下拉或从发现页进入目标小程序首页"
        deepThink: true
      - aiWaitFor: "首页顶部出现搜索框"
        timeout: 15000
      - ai: "点击顶部搜索框，输入「测试商品」并点击搜索"
        deepThink: true
      - aiAssert: "搜索结果列表至少展示 1 个商品卡片"
      - ai: "点击第一个商品卡片进入详情页，然后点击底部「加入购物车」按钮"
        deepThink: true
      - aiAssert: "页面提示已加入购物车或购物车角标数量增加"
\`\`\`

---
请根据以下业务需求生成对应的标准 Midscene YAML：
【在这里粘贴你的产品需求 / 测试场景 / 验收要点】`;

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
  const [savedHint, setSavedHint] = useState(false);
  const [showPopupContext, setShowPopupContext] = useState(false);

  // Project grouping & search
  const [customProjects, setCustomProjects] = useState<string[]>([]);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');

  // Import YAML modal
  const [importOpen, setImportOpen] = useState(false);
  const [importYamlText, setImportYamlText] = useState('');
  const [importProject, setImportProject] = useState('默认项目');
  const [importMiniApp, setImportMiniApp] = useState('目标小程序');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // AI Prompt Helper modal
  const [promptOpen, setPromptOpen] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Right monitor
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
  const [screenNonce] = useState(Date.now());
  const [settingsReadySerial, setSettingsReadySerial] = useState<string | null>(null);

  const isRunning = currentRun?.status === 'running';
  const isPaused = currentRun?.status === 'paused';
  const isActive = isRunning || isPaused;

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

  // All distinct project names (derived from suites + user-created empty projects)
  const allProjects = useMemo(() => {
    const set = new Set<string>(['默认项目']);
    suites.forEach((s) => set.add((s.project || '默认项目').trim() || '默认项目'));
    customProjects.forEach((p) => {
      if (p.trim()) set.add(p.trim());
    });
    return Array.from(set);
  }, [suites, customProjects]);

  const groupedSuites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, TestSuite[]>();
    allProjects.forEach((p) => map.set(p, []));
    suites.forEach((s) => {
      const proj = (s.project || '默认项目').trim() || '默认项目';
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.miniAppName.toLowerCase().includes(q) &&
        !proj.toLowerCase().includes(q)
      ) {
        return;
      }
      if (!map.has(proj)) map.set(proj, []);
      map.get(proj)!.push(s);
    });
    return Array.from(map.entries()).filter(([, list]) => !q || list.length > 0);
  }, [suites, allProjects, searchQuery]);

  const refreshYaml = async (suiteId: string) => {
    const res = await api.getSuiteYaml(suiteId, { includeDevice: false });
    setYamlText(res.yaml);
  };

  const handleSaveSuite = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await api.updateSuite(draft.id, draft);
      await onSuitesChanged();
      if (viewMode === 'yaml') await refreshYaml(draft.id);
      setSavedHint(true);
      setTimeout(() => setSavedHint(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSuite = async (targetProject?: string) => {
    const proj = targetProject || draft?.project || '默认项目';
    const created = await api.createSuite({
      project: proj,
      name: `新建小程序用例 ${suites.length + 1}`,
      miniAppName: draft?.miniAppName || '目标小程序',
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
    setCollapsedProjects((prev) => ({ ...prev, [proj]: false }));
    setSelectedSuiteId(created.id);
    setDraft(created);
    setViewMode('visual');
  };

  const handleAddProject = () => {
    const name = newProjectName.trim();
    if (!name) return;
    if (!allProjects.includes(name)) {
      setCustomProjects((prev) => [...prev, name]);
    }
    setCollapsedProjects((prev) => ({ ...prev, [name]: false }));
    setNewProjectName('');
    setCreatingProject(false);
  };

  const handleDeleteSuite = async (id: string) => {
    await api.deleteSuite(id);
    await onSuitesChanged();
    const rest = suites.filter((s) => s.id !== id);
    setSelectedSuiteId(rest[0]?.id || '');
    setDraft(rest[0] || null);
  };

  const handleExportYaml = async () => {
    if (!draft) return;
    await api.updateSuite(draft.id, draft);
    const res = await api.getSuiteYaml(draft.id, { includeDevice: false });
    const blob = new Blob([res.yaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (draft.name || 'midscene-suite').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = `${safeName}.yaml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportYamlText(String(reader.result || ''));
      setImportError('');
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleConfirmImport = async () => {
    if (!importYamlText.trim()) {
      setImportError('请先选择 YAML 文件或粘贴标准 Midscene YAML 内容');
      return;
    }
    setImporting(true);
    setImportError('');
    try {
      // Strip optional markdown code fences if user pasted directly from ChatGPT/Claude
      const cleaned = importYamlText
        .trim()
        .replace(/^```ya?ml\s*/i, '')
        .replace(/^```\s*/, '')
        .replace(/\s*```$/, '');
      const res = await api.importSuiteYaml({
        yamlText: cleaned,
        project: importProject.trim() || '默认项目',
        miniAppName: importMiniApp.trim() || '目标小程序',
      });
      await onSuitesChanged();
      if (res.suites?.[0]) {
        setSelectedSuiteId(res.suites[0].id);
        setDraft(res.suites[0]);
        setViewMode('visual');
      }
      setImportOpen(false);
      setImportYamlText('');
    } catch (err: any) {
      setImportError(err.message || '导入失败，请检查 YAML 格式');
    } finally {
      setImporting(false);
    }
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
            用例编排与执行台
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            测试脚本与执行设备完全解耦，支持按项目分组、标准 Midscene YAML 导入导出与 AI 提示词生成。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setPromptOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950 transition-colors"
            title="获取给 ChatGPT / Claude / DeepSeek 生成标准 YAML 的提示词模板"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI 写用例提示词
          </button>

          <button
            onClick={() => {
              setImportProject(draft?.project || '默认项目');
              setImportMiniApp(draft?.miniAppName || '目标小程序');
              setImportError('');
              setImportOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            导入 YAML
          </button>

          <div className="h-5 w-px bg-zinc-200 mx-0.5 hidden sm:block" />

          <select
            value={activeDevice?.serial || ''}
            onChange={(e) => {
              const d = devices.find((x) => x.serial === e.target.value);
              if (d) onSelectDevice(d);
            }}
            title="运行时动态注入的目标设备（不写入脚本 YAML）"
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
        {/* Left: Project-Grouped Suites Tree */}
        <div className="lg:col-span-3 bg-white border border-zinc-200 rounded-lg p-3.5 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <span className="text-xs font-semibold text-zinc-950">项目与套件</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setCreatingProject((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:border-zinc-950"
                title="新建项目分组"
              >
                <FolderPlus className="w-3 h-3" />
                项目
              </button>
              <button
                onClick={() => handleCreateSuite()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-950 text-white text-[11px] font-medium hover:bg-zinc-800"
                title="在当前项目下新建套件"
              >
                <Plus className="w-3 h-3" />
                用例
              </button>
            </div>
          </div>

          {creatingProject && (
            <div className="mb-2.5 flex items-center gap-1.5">
              <input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddProject()}
                placeholder="输入新项目名称..."
                autoFocus
                className="flex-1 min-w-0 px-2 py-1 text-xs border border-zinc-400 rounded focus:outline-none focus:border-zinc-950"
              />
              <button
                onClick={handleAddProject}
                className="px-2 py-1 rounded bg-zinc-950 text-white text-[11px] font-medium hover:bg-zinc-800"
              >
                确定
              </button>
            </div>
          )}

          {/* Quick search */}
          <div className="relative mb-3">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选项目或用例..."
              className="w-full pl-7 pr-2.5 py-1.5 text-xs border border-zinc-200 rounded bg-zinc-50 focus:bg-white focus:outline-none focus:border-zinc-950"
            />
          </div>

          <div className="space-y-2 flex-1 overflow-y-auto max-h-[640px] pr-0.5">
            {groupedSuites.map(([projectName, list]) => {
              const collapsed = Boolean(collapsedProjects[projectName]);
              return (
                <div key={projectName} className="border border-zinc-200/80 rounded-md overflow-hidden">
                  <div
                    onClick={() =>
                      setCollapsedProjects((prev) => ({ ...prev, [projectName]: !prev[projectName] }))
                    }
                    className="flex items-center justify-between gap-1.5 px-2.5 py-2 bg-zinc-50 hover:bg-zinc-100 cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {collapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      )}
                      {collapsed ? (
                        <Folder className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                      ) : (
                        <FolderOpen className="w-3.5 h-3.5 text-zinc-900 shrink-0" />
                      )}
                      <span className="text-xs font-medium text-zinc-900 truncate">{projectName}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-zinc-200/80 text-zinc-600 shrink-0">
                        {list.length}
                      </span>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCreateSuite(projectName);
                      }}
                      className="p-0.5 rounded text-zinc-400 hover:text-zinc-950 hover:bg-zinc-200/60"
                      title={`在「${projectName}」下新建用例`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {!collapsed && (
                    <div className="p-1.5 space-y-1 bg-white">
                      {list.length === 0 ? (
                        <div className="text-[11px] text-zinc-400 text-center py-2.5">
                          暂无用例，点击右上角 + 添加
                        </div>
                      ) : (
                        list.map((s) => {
                          const active = s.id === selectedSuiteId;
                          return (
                            <div
                              key={s.id}
                              onClick={() => {
                                setSelectedSuiteId(s.id);
                                setDraft(s);
                                setViewMode('visual');
                              }}
                              className={`group p-2.5 rounded border cursor-pointer transition-colors ${
                                active
                                  ? 'border-zinc-950 bg-zinc-950 text-white'
                                  : 'border-transparent hover:border-zinc-300 hover:bg-zinc-50'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="text-xs font-medium leading-snug truncate">{s.name}</div>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteSuite(s.id);
                                  }}
                                  className={`p-0.5 rounded opacity-60 group-hover:opacity-100 ${
                                    active
                                      ? 'text-zinc-400 hover:text-white'
                                      : 'text-zinc-400 hover:text-zinc-950'
                                  }`}
                                  title="删除用例"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                              <div
                                className={`mt-1 text-[10px] font-mono flex items-center justify-between ${
                                  active ? 'text-zinc-400' : 'text-zinc-500'
                                }`}
                              >
                                <span className="truncate">{s.miniAppName}</span>
                                <span className="shrink-0">{s.steps.length} 步</span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Center: Visual Step Editor / Device-Agnostic YAML View */}
        <div className="lg:col-span-5 bg-white border border-zinc-200 rounded-lg p-4 flex flex-col">
          {draft ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-100">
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
                    标准 YAML
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleExportYaml}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 text-xs font-medium text-zinc-700 hover:border-zinc-950"
                    title="导出与机器无关的标准 Midscene YAML 文件"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出
                  </button>
                  <button
                    onClick={handleSaveSuite}
                    disabled={saving}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-950 bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {savedHint ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                    {saving ? '保存中' : savedHint ? '已保存' : '保存'}
                  </button>
                </div>
              </div>

              {viewMode === 'visual' ? (
                <div className="mt-3 space-y-3">
                  {/* Compact 3-column metadata */}
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-mono uppercase text-zinc-400 mb-1">
                        所属项目
                      </label>
                      <select
                        value={draft.project || '默认项目'}
                        onChange={(e) => setDraft({ ...draft, project: e.target.value })}
                        className="w-full px-2 py-1.5 text-xs border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                      >
                        {allProjects.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-mono uppercase text-zinc-400 mb-1">
                        用例名称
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

                  {/* Collapsible aiActionContext */}
                  <div className="border border-zinc-200 rounded-md overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowPopupContext((v) => !v)}
                      className="w-full px-3 py-1.5 bg-zinc-50 hover:bg-zinc-100 flex items-center justify-between text-[11px] text-zinc-600"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <SlidersHorizontal className="w-3 h-3 text-zinc-500" />
                        弹窗与异常自处理规则（aiActionContext）
                      </span>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {showPopupContext ? '收起' : '展开配置'}
                      </span>
                    </button>
                    {showPopupContext && (
                      <div className="p-2.5 bg-white border-t border-zinc-200">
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
                    )}
                  </div>

                  {/* Steps */}
                  <div className="space-y-2 max-h-[490px] overflow-y-auto pr-1">
                    {draft.steps.map((st, idx) => (
                      <div key={st.id} className="p-2.5 rounded-md border border-zinc-200 bg-zinc-50/50 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-5 h-5 rounded bg-zinc-900 text-white text-[10px] font-mono flex items-center justify-center shrink-0">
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
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-200/70 text-zinc-600 hidden sm:inline">
                              {STEP_TYPE_META[st.type].hint}
                            </span>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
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

                        {st.type === 'blindTest' ? (
                          <div className="space-y-2">
                            <input
                              value={st.content}
                              onChange={(e) => updateStep(idx, { content: e.target.value })}
                              placeholder="盲测主题，例如：特爱服务号"
                              className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                            />
                            <div className="grid grid-cols-3 gap-1.5">
                              {BLIND_TEST_DEPTHS.map((d) => (
                                <button
                                  key={d.key}
                                  type="button"
                                  onClick={() => updateStep(idx, { depth: d.key })}
                                  title={d.desc}
                                  className={`px-2 py-1.5 rounded border text-[11px] text-left transition-colors ${
                                    (st.depth || 'medium') === d.key
                                      ? 'border-zinc-950 bg-zinc-950 text-white'
                                      : 'border-zinc-300 bg-white text-zinc-600 hover:border-zinc-600'
                                  }`}
                                >
                                  <div className="font-semibold">{d.label}</div>
                                  <div className="opacity-70 leading-tight mt-0.5">{d.desc.split('（')[0]}</div>
                                </button>
                              ))}
                            </div>
                            <p className="text-[10px] text-zinc-500 leading-relaxed">
                              盲测会分三段执行：① 探索摸底（先搞清楚这个目标里有什么）→ ② 自动规划步骤 →
                              ③ 按计划执行。报告会把「探索发现 / 规划步骤 / 执行结果」三段对齐展示。
                            </p>
                          </div>
                        ) : (
                          <textarea
                            rows={2}
                            value={st.content}
                            onChange={(e) => updateStep(idx, { content: e.target.value })}
                            placeholder="输入自然语言操作指令或 ADB 命令..."
                            className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950 resize-none"
                          />
                        )}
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
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2 px-2.5 py-1.5 rounded bg-zinc-50 border border-zinc-200">
                    <span className="text-[11px] text-zinc-600">
                      标准脚本与设备解耦（不含 <code className="font-mono text-zinc-900">deviceId</code>），运行时自动绑定右上角目标设备
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={async () => {
                          await navigator.clipboard.writeText(yamlText);
                          setCopiedYaml(true);
                          setTimeout(() => setCopiedYaml(false), 1800);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 bg-white text-[11px] text-zinc-700 hover:border-zinc-950"
                      >
                        {copiedYaml ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedYaml ? '已复制' : '复制'}
                      </button>
                      <button
                        onClick={handleExportYaml}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 bg-white text-[11px] text-zinc-700 hover:border-zinc-950"
                      >
                        <Download className="w-3 h-3" />
                        导出 .yaml
                      </button>
                    </div>
                  </div>
                  <pre className="flex-1 bg-zinc-950 text-zinc-200 p-4 rounded-md text-xs font-mono overflow-auto leading-relaxed max-h-[560px]">
                    {yamlText}
                  </pre>
                </div>
              )}
            </>
          ) : (
            <div className="text-xs text-zinc-400 py-14 text-center space-y-2">
              <div>请选择左侧测试用例，或点击「新建用例 / 导入 YAML」开始</div>
            </div>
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
                                ? `/api/devices/${encodeURIComponent(activeDevice.serial)}/stream?w=${deviceSettings.streamWidth}&fps=${deviceSettings.streamFps || 30}&bitrate=${deviceSettings.streamBitrate}&t=${screenNonce}`
                                : `/api/devices/${encodeURIComponent(activeDevice.serial)}/screenshot?fast=1&t=${screenNonce}`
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

      {/* Import Standard YAML Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white border border-zinc-200 rounded-lg shadow-xl w-full max-w-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-zinc-900" />
                <span className="text-sm font-semibold text-zinc-950">导入标准 Midscene YAML</span>
              </div>
              <button
                onClick={() => setImportOpen(false)}
                className="p-1 rounded text-zinc-400 hover:text-zinc-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">导入到项目分组</label>
                  <input
                    list="autoqa-project-list"
                    value={importProject}
                    onChange={(e) => setImportProject(e.target.value)}
                    placeholder="选择已有项目或输入新项目名"
                    className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                  />
                  <datalist id="autoqa-project-list">
                    {allProjects.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">目标小程序名称</label>
                  <input
                    value={importMiniApp}
                    onChange={(e) => setImportMiniApp(e.target.value)}
                    placeholder="例如：星巴克小程序"
                    className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-medium text-zinc-600">
                    YAML 内容（自动忽略任何 <code className="font-mono">android.deviceId</code>，支持直接粘贴 AI 输出）
                  </label>
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".yaml,.yml,.txt"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-300 text-[11px] font-medium text-zinc-700 hover:border-zinc-950"
                    >
                      <Upload className="w-3 h-3" />
                      选择本地 .yaml 文件
                    </button>
                  </div>
                </div>
                <textarea
                  rows={12}
                  value={importYamlText}
                  onChange={(e) => setImportYamlText(e.target.value)}
                  placeholder={`agent:\n  replanningCycleLimit: 30\ntasks:\n  - name: "首页搜索校验"\n    flow:\n      - ai: "打开微信并进入目标小程序"\n        deepThink: true\n      - aiAssert: "首页正常加载"`}
                  className="w-full p-3 text-xs font-mono border border-zinc-300 rounded bg-zinc-50 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              {importError && (
                <div className="text-xs px-3 py-2 rounded bg-zinc-100 border border-zinc-300 text-zinc-900">
                  {importError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={() => setImportOpen(false)}
                  className="px-3.5 py-1.5 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                >
                  取消
                </button>
                <button
                  onClick={handleConfirmImport}
                  disabled={importing}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {importing ? '正在解析导入...' : '确认导入'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI Prompt Helper Modal */}
      {promptOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white border border-zinc-200 rounded-lg shadow-xl w-full max-w-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-zinc-900" />
                <span className="text-sm font-semibold text-zinc-950">AI 生成标准 YAML 提示词模板</span>
              </div>
              <button
                onClick={() => setPromptOpen(false)}
                className="p-1 rounded text-zinc-400 hover:text-zinc-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <p className="text-xs text-zinc-600 leading-relaxed">
                复制下方提示词发给 <strong>ChatGPT / Claude / DeepSeek / Gemini</strong>，在末尾贴上你的产品需求或测试场景，AI 就会直接产出与设备无关的标准 Midscene YAML；复制结果点本页 <strong>「导入 YAML」</strong> 即可一键入库执行。
              </p>

              <pre className="bg-zinc-950 text-zinc-200 p-4 rounded-md text-[11px] font-mono overflow-auto max-h-[380px] leading-relaxed whitespace-pre-wrap">
                {AI_YAML_PROMPT_TEMPLATE}
              </pre>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={() => setPromptOpen(false)}
                  className="px-3.5 py-1.5 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                >
                  关闭
                </button>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(AI_YAML_PROMPT_TEMPLATE);
                    setCopiedPrompt(true);
                    setTimeout(() => setCopiedPrompt(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800"
                >
                  {copiedPrompt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedPrompt ? '已复制提示词' : '一键复制提示词'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
