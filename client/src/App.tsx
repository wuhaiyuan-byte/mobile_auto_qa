import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { DeviceItem, ModelConfig, NavKey, SystemStatus, TestReport, TestSuite } from './types';
import { Sidebar } from './components/Sidebar';
import { OverviewPage } from './components/OverviewPage';
import { DevicesPage } from './components/DevicesPage';
import { ModelsPage } from './components/ModelsPage';
import { TestStudioPage } from './components/TestStudioPage';
import { ReportsPage } from './components/ReportsPage';

export default function App() {
  const [activeNav, setActiveNav] = useState<NavKey>('overview');
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [adbInstalled, setAdbInstalled] = useState(false);
  const [adbVersion, setAdbVersion] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [activeDevice, setActiveDevice] = useState<DeviceItem | null>(null);
  const [modelConfig, setModelConfig] = useState<ModelConfig | null>(null);
  const [suites, setSuites] = useState<TestSuite[]>([]);
  const [reports, setReports] = useState<TestReport[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [currentRun, setCurrentRun] = useState<TestReport | null>(null);
  // 所有活动任务（平台支持多任务并发）+ 当前正在监视的那个
  const [runs, setRuns] = useState<TestReport[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // 当前被监视的任务：优先用户选中的，否则取最近的一个
  const selectedRun =
    runs.find((r) => r.id === selectedRunId) ||
    (currentRun && runs.some((r) => r.id === currentRun.id) ? currentRun : null) ||
    runs[0] ||
    null;

  const loadDevices = useCallback(async () => {
    const res = await api.getDevices();
    setAdbInstalled(res.adbInstalled);
    setAdbVersion(res.adbVersion);
    setDevices(res.devices);
    setActiveDevice((prev) => {
      const remembered = localStorage.getItem('autoqa_active_device');
      if (prev) {
        // iOS 设备重建无线隧道后 serial 和 ip 都会变（隧道地址每次都不一样），
        // 所以要靠 **UDID** 认同一台设备 —— 否则预览会失联到别的设备上。
        const still = res.devices.find(
          (d) =>
            d.serial === prev.serial ||
            (prev.udid && d.udid === prev.udid) ||
            (prev.ip && d.ip === prev.ip)
        );
        if (still) return still;
      }
      if (remembered) {
        const found = res.devices.find((d) => d.serial === remembered || d.id === remembered);
        if (found) return found;
      }
      return res.devices.find((d) => d.online && d.mode !== 'demo') || res.devices.find((d) => d.online) || res.devices[0] || null;
    });
  }, []);

  const handleSelectDevice = useCallback((d: DeviceItem) => {
    setActiveDevice(d);
    try {
      localStorage.setItem('autoqa_active_device', d.serial);
    } catch {}
  }, []);

  const loadSuites = useCallback(async () => {
    const list = await api.getSuites();
    setSuites(list);
  }, []);

  const loadReports = useCallback(async () => {
    const list = await api.getReports();
    setReports(list);
  }, []);

  const loadRuns = useCallback(async () => {
    try {
      const res = await api.getActiveRuns();
      setRuns(res.runs || []);
      if (res.runs?.length) {
        setCurrentRun((prev) => {
          const keep = res.runs.find((r) => r.id === prev?.id);
          return keep || res.runs[0];
        });
      } else {
        setCurrentRun((prev) => {
          // 没有活动任务了 —— 但刚跑完的那个还要留着（要看报告/回放）
          if (prev && (prev.status === 'passed' || prev.status === 'partial' || prev.status === 'failed' || prev.status === 'stopped')) {
            return prev;
          }
          return null;
        });
      }
      return res.runs || [];
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    api.getSystemStatus().then(setSystemStatus).catch(() => {});
    loadDevices().catch(() => {});
    api.getModelConfig().then(setModelConfig).catch(() => {});
    loadSuites().catch(() => {});
    loadReports().catch(() => {});
    loadRuns().catch(() => {});
  }, [loadDevices, loadSuites, loadReports, loadRuns]);

  // 用 ref 记录当前任务列表，避免轮询回调闭包拿到旧值
  const runsRef = useRef<TestReport[]>(runs);
  runsRef.current = runs;

  // 全局轮询所有活动任务 —— 切页面永不中断任务，  // 而且**多个任务同时在跑时都能看到**（之前只轮询 currentRun 一个）。
  //
  // ⚠ 必须**无条件**轮询：之前是 `if (!runs.length) return` ——
  //   于是「一个任务都没跑」的时候完全不轮询，
  //   新任务在别的页面启动时前端根本感知不到（任务列表一直是空的）。
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (stopped) return;
      let activeCount = 0;
      try {
        const list = await loadRuns();
        activeCount = list.length;
        const finished = runsRef.current.filter((r) => !list.some((n) => n.id === r.id));
        if (finished.length) {
          await loadReports();
          // 跑完的任务自动选中，好让用户直接看结果
          setSelectedRunId((prev) => {
            if (prev && list.some((r) => r.id === prev)) return prev;
            return list[0]?.id || finished[0]?.id || null;
          });
        }
      } catch {
        /* 下轮再试 */
      }
      if (!stopped) {
        // 有任务时快一点，空闲时慢一点（少打扰服务端）
        timer = setTimeout(tick, activeCount ? 800 : 2500);
      }
    };
    timer = setTimeout(tick, 500);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [loadRuns, loadReports]);

  const handlePauseRun = async (runId?: string) => {
    const id = runId || currentRun?.id;
    if (!id) return;
    const res = await api.pauseRun(id);
    setCurrentRun(res.run);
    await loadRuns();
  };

  const handleResumeRun = async (runId?: string) => {
    const id = runId || currentRun?.id;
    if (!id) return;
    const res = await api.resumeRun(id);
    setCurrentRun(res.run);
    await loadRuns();
  };

  const handleStopRun = async (runId?: string) => {
    const id = runId || currentRun?.id;
    if (!id) return;
    const res = await api.stopRun(id);
    setCurrentRun(res.run);
    await loadRuns();
    await loadReports();
  };

  const handleSaveModels = async (next: ModelConfig) => {
    const res = await api.saveModelConfig(next);
    setModelConfig(res.modelConfig);
  };

  return (
    <div className="min-h-screen flex bg-zinc-50 text-zinc-900">
      <Sidebar
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        systemStatus={systemStatus}
        activeDevice={activeDevice}
        reportsCount={reports.length}
        runs={runs}
        selectedRun={selectedRun}
        onSelectRun={setSelectedRunId}
        onPauseRun={handlePauseRun}
        onResumeRun={handleResumeRun}
        onStopRun={handleStopRun}
      />

      <main className="flex-1 min-w-0 px-5 py-4 lg:px-7 lg:py-5 max-w-[1440px]">
        {activeNav === 'overview' && (
          <OverviewPage
            devices={devices}
            activeDevice={activeDevice}
            modelConfig={modelConfig}
            suites={suites}
            reports={reports}
            onNavigate={setActiveNav}
            onSelectReport={(id) => setSelectedReportId(id)}
          />
        )}

        {activeNav === 'devices' && (
          <DevicesPage
            devices={devices}
            adbInstalled={adbInstalled}
            adbVersion={adbVersion}
            activeDevice={activeDevice}
            onSelectDevice={handleSelectDevice}
            onRefresh={loadDevices}
          />
        )}

        {activeNav === 'models' && modelConfig && (
          <ModelsPage config={modelConfig} onSave={handleSaveModels} />
        )}

        {activeNav === 'studio' && (
          <TestStudioPage
            suites={suites}
            devices={devices}
            activeDevice={activeDevice}
            onSelectDevice={handleSelectDevice}
            onSuitesChanged={loadSuites}
            runs={runs}
            selectedRun={selectedRun}
            onSelectRun={setSelectedRunId}
            onRunStarted={(run) => {
              setCurrentRun(run);
              setSelectedRunId(run.id);
              loadRuns().catch(() => {});
            }}
            onPauseRun={handlePauseRun}
            onResumeRun={handleResumeRun}
            onStopRun={handleStopRun}
            onOpenReport={(reportId) => {
              setSelectedReportId(reportId);
              setActiveNav('reports');
            }}
          />
        )}

        {activeNav === 'reports' && (
          <ReportsPage
            reports={reports}
            selectedReportId={selectedReportId}
            onSelectReport={setSelectedReportId}
            onRefresh={loadReports}
          />
        )}
      </main>
    </div>
  );
}
