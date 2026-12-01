import React from 'react';
import { ArrowRight, CheckCircle2, Circle, Cpu, FileText, Play, Smartphone } from 'lucide-react';
import type { DeviceItem, ModelConfig, NavKey, TestReport, TestSuite } from '../types';

interface OverviewPageProps {
  devices: DeviceItem[];
  activeDevice: DeviceItem | null;
  modelConfig: ModelConfig | null;
  suites: TestSuite[];
  reports: TestReport[];
  onNavigate: (nav: NavKey) => void;
  onSelectReport: (reportId: string) => void;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  devices,
  activeDevice,
  modelConfig,
  suites,
  reports,
  onNavigate,
  onSelectReport,
}) => {
  const onlineCount = devices.filter((d) => d.online).length;
  const totalReports = reports.length;
  const avgPassRate = totalReports
    ? Math.round(reports.reduce((acc, r) => acc + (r.summary?.passRate || 0), 0) / totalReports)
    : 0;

  const hasApiKey = Boolean(
    modelConfig?.defaultModel.apiKey ||
      modelConfig?.insight.apiKey ||
      modelConfig?.locate.apiKey
  );

  const checklist = [
    {
      step: '01',
      title: '连通 Android 测试机（USB 或局域网 Wi-Fi）',
      desc: activeDevice
        ? `当前已选：${activeDevice.name} (${activeDevice.serial})`
        : '支持 USB 直连、USB 转无线 5555 端口及 Android 11+ 无线配对',
      done: Boolean(activeDevice?.online),
      actionLabel: '配置设备',
      target: 'devices' as NavKey,
    },
    {
      step: '02',
      title: '配置视觉读图 + 点击定位双模型路由',
      desc: modelConfig
        ? `读图: ${modelConfig.insight.enabled ? modelConfig.insight.modelName : modelConfig.defaultModel.modelName} / 点击: ${modelConfig.locate.enabled ? modelConfig.locate.modelName : modelConfig.defaultModel.modelName}`
        : '配置 MiniMax / Qwen3-VL / Gemini API Key',
      done: hasApiKey,
      actionLabel: '模型设置',
      target: 'models' as NavKey,
    },
    {
      step: '03',
      title: '编排自然语言小程序测试用例',
      desc: `当前已有 ${suites.length} 套测试套件，支持可视化编排与标准 Midscene YAML 导出`,
      done: suites.length > 0,
      actionLabel: '进入编排台',
      target: 'studio' as NavKey,
    },
    {
      step: '04',
      title: '运行测试并导出 HTML / Markdown 报告',
      desc: `已沉淀 ${totalReports} 份测试执行记录，可一键导出粘贴到飞书文档`,
      done: totalReports > 0,
      actionLabel: '查看报告',
      target: 'reports' as NavKey,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Page Title */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-zinc-200">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-zinc-400">
            WORKSPACE // OVERVIEW
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-950 mt-1">
            小程序视觉自动化测试工作台
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            黑盒模拟人类视觉与触控操作，支持 USB / Wi-Fi 真机连通、双模型分角色路由与多格式测试报告导出。
          </p>
        </div>
        <button
          onClick={() => onNavigate('studio')}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-950 text-white text-sm font-medium hover:bg-zinc-800 transition-colors"
        >
          <Play className="w-4 h-4" />
          立即运行测试
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-zinc-200 rounded-lg p-5">
          <div className="flex items-center justify-between text-zinc-400">
            <span className="text-xs font-mono uppercase">在线测试设备</span>
            <Smartphone className="w-4 h-4" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-semibold font-mono text-zinc-950">{onlineCount}</span>
            <span className="text-xs text-zinc-500">/ {devices.length} 已登记</span>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-lg p-5">
          <div className="flex items-center justify-between text-zinc-400">
            <span className="text-xs font-mono uppercase">测试套件</span>
            <FileText className="w-4 h-4" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-semibold font-mono text-zinc-950">{suites.length}</span>
            <span className="text-xs text-zinc-500">
              共 {suites.reduce((acc, s) => acc + s.steps.length, 0)} 个步骤
            </span>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-lg p-5">
          <div className="flex items-center justify-between text-zinc-400">
            <span className="text-xs font-mono uppercase">平均通过率</span>
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-semibold font-mono text-zinc-950">{avgPassRate}%</span>
            <span className="text-xs text-zinc-500">基于 {totalReports} 次执行</span>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-lg p-5">
          <div className="flex items-center justify-between text-zinc-400">
            <span className="text-xs font-mono uppercase">当前模型路由</span>
            <Cpu className="w-4 h-4" />
          </div>
          <div className="mt-3 space-y-1">
            <div className="text-xs font-mono text-zinc-900 truncate">
              读图: {modelConfig?.insight.enabled ? modelConfig.insight.modelName : modelConfig?.defaultModel.modelName || '-'}
            </div>
            <div className="text-xs font-mono text-zinc-500 truncate">
              点击: {modelConfig?.locate.enabled ? modelConfig.locate.modelName : modelConfig?.defaultModel.modelName || '-'}
            </div>
          </div>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Pipeline Checklist */}
        <div className="lg:col-span-7 bg-white border border-zinc-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-zinc-950">端到端落地向导</h2>
            <span className="text-[11px] font-mono text-zinc-400">4-STEP PIPELINE</span>
          </div>
          <div className="divide-y divide-zinc-100">
            {checklist.map((item) => (
              <div key={item.step} className="py-3.5 flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  {item.done ? (
                    <CheckCircle2 className="w-4 h-4 text-zinc-950 mt-0.5 shrink-0" />
                  ) : (
                    <Circle className="w-4 h-4 text-zinc-300 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-medium text-zinc-900">
                      <span className="font-mono text-xs text-zinc-400 mr-2">{item.step}</span>
                      {item.title}
                    </div>
                    <div className="text-xs text-zinc-500 mt-0.5">{item.desc}</div>
                  </div>
                </div>
                <button
                  onClick={() => onNavigate(item.target)}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 text-xs font-medium text-zinc-700 hover:border-zinc-900 hover:text-zinc-950 transition-colors"
                >
                  {item.actionLabel}
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Reports */}
        <div className="lg:col-span-5 bg-white border border-zinc-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-zinc-950">最近测试记录</h2>
            <button
              onClick={() => onNavigate('reports')}
              className="text-xs text-zinc-500 hover:text-zinc-950"
            >
              全部报告 →
            </button>
          </div>
          {reports.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-400 py-10">
              暂无测试执行记录
            </div>
          ) : (
            <div className="space-y-2.5">
              {reports.slice(0, 5).map((r) => (
                <button
                  key={r.id}
                  onClick={() => {
                    onSelectReport(r.id);
                    onNavigate('reports');
                  }}
                  className="w-full text-left p-3 rounded-md border border-zinc-200 hover:border-zinc-900 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-zinc-900 truncate">
                      {r.suiteName}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 ${
                        r.status === 'passed'
                          ? 'bg-zinc-900 text-white'
                          : 'border border-zinc-900 text-zinc-900'
                      }`}
                    >
                      {r.status === 'passed' ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-zinc-500">
                    <span>{r.deviceSerial}</span>
                    <span>
                      {r.summary.passed}/{r.summary.total} · {(r.durationMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
