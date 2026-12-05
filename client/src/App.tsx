import React, { useCallback, useEffect, useState } from 'react';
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

  useEffect(() => {
    api.getSystemStatus().then(setSystemStatus).catch(() => {});
    loadDevices().catch(() => {});
    api.getModelConfig().then(setModelConfig).catch(() => {});
    loadSuites().catch(() => {});
    loadReports().catch(() => {});
    api.getActiveRun().then((res) => {
      if (res.active) setCurrentRun(res.active);
    }).catch(() => {});
  }, [loadDevices, loadSuites, loadReports]);

  // Global polling for active/paused run so switching pages NEVER interrupts or loses the task
  useEffect(() => {
    if (!currentRun || (currentRun.status !== 'running' && currentRun.status !== 'paused')) return;
    const timer = setInterval(async () => {
      try {
        const updated = await api.getRun(currentRun.id);
        setCurrentRun(updated);
        if (updated.status !== 'running' && updated.status !== 'paused') {
          clearInterval(timer);
          await loadReports();
          setSelectedReportId(updated.id);
        }
      } catch {
        clearInterval(timer);
      }
    }, 700);
    return () => clearInterval(timer);
  }, [currentRun?.id, currentRun?.status, loadReports]);

  const handlePauseRun = async () => {
    if (!currentRun) return;
    const res = await api.pauseRun(currentRun.id);
    setCurrentRun(res.run);
  };

  const handleResumeRun = async () => {
    if (!currentRun) return;
    const res = await api.resumeRun(currentRun.id);
    setCurrentRun(res.run);
  };

  const handleStopRun = async () => {
    if (!currentRun) return;
    const res = await api.stopRun(currentRun.id);
    setCurrentRun(res.run);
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
        currentRun={currentRun}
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
            currentRun={currentRun}
            onRunStarted={(run) => setCurrentRun(run)}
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
