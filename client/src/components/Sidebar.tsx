import React from 'react';
import {
  LayoutGrid,
  Smartphone,
  Sliders,
  PlaySquare,
  FileBarChart2,
  Terminal,
  Pause,
  Play,
  Square,
  Loader2,
} from 'lucide-react';
import type { DeviceItem, NavKey, SystemStatus, TestReport } from '../types';

interface SidebarProps {
  activeNav: NavKey;
  onSelectNav: (nav: NavKey) => void;
  systemStatus: SystemStatus | null;
  activeDevice: DeviceItem | null;
  reportsCount: number;
  /** 所有活动任务（可能多个同时在跑） */
  runs: TestReport[];
  /** 当前被监视的任务 */
  selectedRun: TestReport | null;
  onSelectRun: (runId: string) => void;
  onPauseRun: (runId?: string) => void;
  onResumeRun: (runId?: string) => void;
  onStopRun: (runId?: string) => void;
}

const NAV_ITEMS: { key: NavKey; label: string; sub: string; icon: React.ElementType }[] = [
  { key: 'overview', label: '工作台概览', sub: 'Overview', icon: LayoutGrid },
  { key: 'devices', label: '设备连通中心', sub: 'USB / Wi-Fi ADB', icon: Smartphone },
  { key: 'models', label: '双模型路由配置', sub: 'Insight + Locate', icon: Sliders },
  { key: 'studio', label: '用例编排与执行', sub: 'Test Studio', icon: PlaySquare },
  { key: 'reports', label: '测试报告与导出', sub: 'Reports & Export', icon: FileBarChart2 },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeNav,
  onSelectNav,
  systemStatus,
  activeDevice,
  reportsCount,
  runs,
  selectedRun,
  onSelectRun,
  onPauseRun,
  onResumeRun,
  onStopRun,
}) => {
  const isRunActive = runs.length > 0;
  return (
    <aside className="w-64 shrink-0 bg-white border-r border-zinc-200 flex flex-col justify-between h-screen sticky top-0 select-none">
      <div>
        {/* Brand Header */}
        <div className="px-5 py-5 border-b border-zinc-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-zinc-950 text-white flex items-center justify-center font-mono text-xs font-bold tracking-tight shrink-0">
              QA
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5">
                <div className="text-sm font-semibold tracking-tight text-zinc-950 leading-none truncate">
                  AutoQA Studio
                </div>
                {systemStatus?.appVersion && (
                  <span
                    title={`版本 v${systemStatus.appVersion}${systemStatus.gitCommit ? ` (${systemStatus.gitCommit})` : ''}${systemStatus.gitDate ? ` · ${systemStatus.gitDate}` : ''}`}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 border border-zinc-200 text-zinc-600 shrink-0 leading-none"
                  >
                    v{systemStatus.appVersion}
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-1 truncate">
                {systemStatus?.gitCommit ? `BUILD ${systemStatus.gitCommit}` : 'MINIAPP VISUAL RUNNER'}
              </div>
            </div>
          </div>
        </div>

        {/* Navigation */}
        <nav className="p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.key;
            return (
              <button
                key={item.key}
                onClick={() => onSelectNav(item.key)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-md text-left transition-colors ${
                  active
                    ? 'bg-zinc-950 text-white'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-zinc-500'}`} />
                  <div className="truncate">
                    <div className="text-[13px] font-medium leading-tight">{item.label}</div>
                    <div
                      className={`text-[10px] font-mono mt-0.5 ${
                        active ? 'text-zinc-400' : 'text-zinc-400'
                      }`}
                    >
                      {item.sub}
                    </div>
                  </div>
                </div>
                {item.key === 'reports' && reportsCount > 0 && (
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      active ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-600'
                    }`}
                  >
                    {reportsCount}
                  </span>
                )}
                {item.key === 'studio' && runs.length > 0 && (
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded flex items-center gap-1 ${
                      active ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-900 text-white'
                    }`}
                    title="正在运行的任务数"
                  >
                    <span className="w-1 h-1 rounded-full bg-emerald-400 animate-pulse" />
                    {runs.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Environment Status + Global Background Task Card */}
      <div className="p-4 border-t border-zinc-200 bg-zinc-50/70 space-y-2.5">
        {isRunActive && (
          <div className="p-2.5 rounded-md bg-zinc-950 text-white space-y-2">
            <div
              onClick={() => onSelectNav('studio')}
              className="flex items-center justify-between gap-2 cursor-pointer"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                <span className="text-[11px] font-medium">
                  {runs.length > 1 ? `${runs.length} 个任务在跑` : '任务执行中'}
                </span>
              </div>
              <span className="text-[9px] font-mono uppercase px-1 py-0.5 rounded bg-zinc-800 text-zinc-300">
                RUN
              </span>
            </div>
            {/* 每个任务一行 —— 多个任务并发时都能看到、都能单独控制 */}
            {runs.map((r) => {
              const isSel = r.id === selectedRun?.id;
              return (
                <div
                  key={r.id}
                  className={`rounded p-2 space-y-1.5 ${
                    isSel ? 'bg-zinc-800' : 'bg-zinc-900/60'
                  }`}
                >
                  <div
                    onClick={() => {
                      onSelectRun(r.id);
                      onSelectNav('studio');
                    }}
                    className="flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {r.status === 'running' ? (
                        <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                      ) : (
                        <Pause className="w-2.5 h-2.5 shrink-0 text-zinc-400" />
                      )}
                      <span className="text-[10px] font-medium truncate">{r.suiteName}</span>
                    </div>
                    <span className="text-[9px] font-mono text-zinc-400 shrink-0 truncate max-w-[90px]">
                      {r.deviceName}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {r.status === 'running' ? (
                      <button
                        onClick={() => onPauseRun(r.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium"
                      >
                        <Pause className="w-2.5 h-2.5" />
                        暂停
                      </button>
                    ) : (
                      <button
                        onClick={() => onResumeRun(r.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded bg-white text-zinc-950 hover:bg-zinc-200 text-[10px] font-medium"
                      >
                        <Play className="w-2.5 h-2.5" />
                        继续
                      </button>
                    )}
                    <button
                      onClick={() => onStopRun(r.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded border border-zinc-700 hover:bg-zinc-800 text-[10px] font-medium text-zinc-200"
                    >
                      <Square className="w-2.5 h-2.5" />
                      终止
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-zinc-500 flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5" />
            宿主机环境
          </span>
          <span className="font-mono text-zinc-800">
            {systemStatus ? `${systemStatus.platform} / ${systemStatus.nodeVersion}` : '检测中...'}
          </span>
        </div>

        <div className="flex items-center justify-between text-[11px]">
          <span className="text-zinc-500">ADB 工具链</span>
          <span
            className={`font-mono px-1.5 py-0.5 rounded text-[10px] ${
              systemStatus?.adb.installed
                ? 'bg-zinc-900 text-white'
                : 'bg-zinc-200 text-zinc-700'
            }`}
          >
            {systemStatus?.adb.installed ? 'READY' : 'NOT INSTALLED'}
          </span>
        </div>

        <div className="pt-2 border-t border-zinc-200">
          <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
            当前测试目标机
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                activeDevice?.online ? 'bg-zinc-900' : 'bg-zinc-300'
              }`}
            />
            <span className="text-xs font-medium text-zinc-800 truncate">
              {activeDevice ? activeDevice.name : '未选择设备'}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
};
