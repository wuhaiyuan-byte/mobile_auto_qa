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

  const loadDevices = useCallback(async () => {
    const res = await api.getDevices();
    setAdbInstalled(res.adbInstalled);
    setAdbVersion(res.adbVersion);
    setDevices(res.devices);
    setActiveDevice((prev) => {
      const remembered = localStorage.getItem('autoqa_active_device');
      if (prev) {
        const still = res.devices.find((d) => d.serial === prev.serial || (prev.ip && d.ip === prev.ip));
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
  }, [loadDevices, loadSuites, loadReports]);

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
      />

      <main className="flex-1 min-w-0 p-6 lg:p-8 max-w-[1440px]">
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
            onRunFinished={async (reportId) => {
              await loadReports();
              setSelectedReportId(reportId);
            }}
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
