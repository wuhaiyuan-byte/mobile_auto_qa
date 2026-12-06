import React, { useEffect, useRef, useState } from 'react';
import {
  Usb,
  Wifi,
  RefreshCw,
  Trash2,
  Power,
  Home,
  ArrowLeft,
  MessageSquare,
  Check,
  Terminal,
  Unlink,
  Smartphone,
  SlidersHorizontal,
  Radio,
  Camera,
  Scan,
  Save,
  ChevronUp,
  Fingerprint,
  Maximize2,
  Plus,
  QrCode,
  Pencil,
  X,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api';
import type { DeviceDisplaySettings, DeviceItem } from '../types';
import { ScrcpyPlayer } from './ScrcpyPlayer';
import { AddDeviceWizard } from './AddDeviceWizard';

interface DevicesPageProps {
  devices: DeviceItem[];
  adbInstalled: boolean;
  adbVersion: string | null;
  activeDevice: DeviceItem | null;
  onSelectDevice: (device: DeviceItem) => void;
  onRefresh: () => Promise<void>;
}

const STREAM_WIDTH_PRESETS = [
  { label: '360p 极速', value: 360 },
  { label: '480p 均衡', value: 480 },
  { label: '640p 高清', value: 640 },
  { label: '720p 超清', value: 720 },
];

export const DevicesPage: React.FC<DevicesPageProps> = ({
  devices,
  adbInstalled,
  adbVersion,
  activeDevice,
  onSelectDevice,
  onRefresh,
}) => {
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [togglingKeepAliveId, setTogglingKeepAliveId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [screenNonce, setScreenNonce] = useState(Date.now());
  const [lastTapInfo, setLastTapInfo] = useState<string>('');

  const [settings, setSettings] = useState<DeviceDisplaySettings>({
    screenWidth: 1080,
    screenHeight: 2400,
    density: 480,
    streamWidth: 480,
    streamFps: 30,
    streamBitrate: 2000000,
    streamMode: 'scrcpy',
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [detectingRes, setDetectingRes] = useState(false);
  const [settingsSavedHint, setSettingsSavedHint] = useState(false);
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);
  const [sizeMode, setSizeMode] = useState<'ppx' | 'fit'>('fit');
  const [settingsReadySerial, setSettingsReadySerial] = useState<string | null>(null);
  const [tempMjpegFallback, setTempMjpegFallback] = useState(false);
  // iPhone 无线隧道会话（隧道地址会随重建变化，用于触发设备列表刷新）
  const [wirelessConnections, setWirelessConnections] = useState<
    {
      id: string;
      host: string;
      udid: string | null;
      state: string;
      wdaHost: string | null;
      wdaPort: number;
      progress: string[];
      error: string | null;
    }[]
  >([]);
  const lastTunnelKeyRef = useRef<string>('');

  const dragStartRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    return () => {
      if (imgRef.current) imgRef.current.src = '';
    };
  }, []);

  useEffect(() => {
    if (!activeDevice) return;
    let cancelled = false;
    setTempMjpegFallback(false);
    setSettingsReadySerial(null);
    api
      .getDeviceSettings(activeDevice.serial)
      .then((res) => {
        if (!cancelled) {
          setSettings(res);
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

  // 无线连接会话：进入页面时拉一次，之后每 5s 刷新（建隧道期间状态会变）
  useEffect(() => {
    loadWirelessConnections();
    const timer = setInterval(loadWirelessConnections, 5000);
    return () => clearInterval(timer);
  }, []);

  // 定时刷新设备列表 —— **必须**。
  // Android 无线调试的端口会变（设备息屏后重连就换，实测 33325 → 41733），
  // 前端拿到的 serial 若是旧的，推 scrcpy-server 就会报「device not found」→ 画面黑着。
  // /api/devices 实测只要 0.1 秒，10 秒一次完全无压力。
  useEffect(() => {
    const timer = setInterval(() => {
      onRefresh().catch(() => {});
    }, 10000);
    return () => clearInterval(timer);
  }, [onRefresh]);

  const loadWirelessConnections = async () => {
    try {
      const res = await api.iosWirelessConnections();
      const list = res.connections || [];
      setWirelessConnections(list);
      // 隧道是自动重建的 —— 地址会变。前端如果还拿着旧 serial，
      // 预览就会一直连到死地址（黑屏）。所以隧道状态一变就刷新设备列表，
      // App 会按 UDID 把当前设备重新匹配到新的地址上。
      const key = list
        .map((c) => `${c.udid || ''}:${c.state}:${c.wdaHost || ''}`)
        .sort()
        .join('|');
      if (key !== lastTunnelKeyRef.current) {
        lastTunnelKeyRef.current = key;
        await onRefresh();
        setScreenNonce(Date.now());
      }
    } catch {
      /* 拉不到就当没有 */
    }
  };

  const handleReconnectDevice = async (d: DeviceItem) => {
    setReconnectingId(d.id);
    setFeedback(null);
    try {
      const res = await api.reconnectDevice({
        serial: d.serial,
        ip: d.ip,
        port: d.port,
        mdnsInstance: d.mdnsInstance,
      });

      // iOS：重建隧道是异步的（30~90s），要等它真的建好
      if (res.async && res.connectionId) {
        setFeedback({ ok: true, text: res.message || '正在重建无线隧道…' });
        const done = await waitForWirelessReady(res.connectionId);
        if (!done.ok) {
          setFeedback({ ok: false, text: done.message || '重建无线隧道失败' });
          await onRefresh();
          return;
        }
        setFeedback({ ok: true, text: done.message || '无线隧道已重建' });
        await onRefresh();
        setScreenNonce(Date.now());
        return;
      }

      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
      setScreenNonce(Date.now());
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setReconnectingId(null);
    }
  };

  /** 等无线隧道重建完成（轮询连接状态） */
  const waitForWirelessReady = async (connectionId: string) => {
    const deadline = Date.now() + 150000;
    let lastLine = '';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await api.iosWirelessStatus(connectionId);
        const conn = res.connection;
        if (!conn) continue;
        const line = (conn.progress || [])[conn.progress.length - 1] || '';
        if (line && line !== lastLine) {
          lastLine = line;
          setFeedback({ ok: true, text: line });
        }
        if (conn.state === 'ready') {
          return { ok: true, message: `无线隧道已重建：${conn.wdaHost}:${conn.wdaPort}` };
        }
        if (conn.state === 'error') {
          return { ok: false, message: conn.error || '重建无线隧道失败' };
        }
      } catch {
        /* 单次失败不中断 */
      }
    }
    return { ok: false, message: '重建无线隧道超时（150 秒）' };
  };

  const handleSaveSettings = async (override?: DeviceDisplaySettings) => {
    if (!activeDevice) return;
    const toSave = override || settings;
    setSavingSettings(true);
    try {
      const res = await api.saveDeviceSettings(activeDevice.serial, toSave);
      setSettings(res.settings);
      setScreenNonce(Date.now());
      setSettingsSavedHint(true);
      setTimeout(() => setSettingsSavedHint(false), 1800);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDetectResolution = async () => {
    if (!activeDevice) return;
    setDetectingRes(true);
    try {
      const res = await api.detectDeviceResolution(activeDevice.serial);
      setSettings(res.settings);
      const dpr = (res.settings.density || 480) / 160;
      const lw = Math.round(res.settings.screenWidth / dpr);
      const lh = Math.round(res.settings.screenHeight / dpr);
      setLastTapInfo(
        `已探测：物理 ${res.settings.screenWidth}×${res.settings.screenHeight} @ ${res.settings.density}dpi（逻辑 ${lw}×${lh} ppx）`
      );
    } finally {
      setDetectingRes(false);
    }
  };

  const handleTcpip = async (serial: string) => {
    setFeedback(null);
    try {
      const res = await api.enableTcpip(serial, 5555);
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    }
  };

  const handleDisconnect = async (serial: string) => {
    const res = await api.disconnectWifi(serial);
    setFeedback({ ok: res.ok, text: res.message });
    await onRefresh();
  };

  const handleToggleKeepAlive = async (d: DeviceItem) => {
    setTogglingKeepAliveId(d.id);
    setFeedback(null);
    try {
      const next = !d.keepAlive;
      const res = await api.setDeviceKeepAlive(d.serial, next);
      setFeedback({ ok: res.ok, text: `${d.name}：${res.message}` });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setTogglingKeepAliveId(null);
    }
  };

  const handleDeleteSaved = async (id: string) => {
    await api.deleteSavedDevice(id);
    await onRefresh();
  };

  const handleRenameSubmit = async (id: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    await api.renameSavedDevice(id, trimmed);
    setEditingId(null);
    await onRefresh();
  };

  const mapPointerToDevice = (e: React.MouseEvent<HTMLImageElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(rx * settings.screenWidth),
      y: Math.round(ry * settings.screenHeight),
    };
  };

  const handlePointerDown = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!activeDevice) return;
    const pt = mapPointerToDevice(e);
    dragStartRef.current = { x: pt.x, y: pt.y, clientX: e.clientX, clientY: e.clientY };
  };

  const handlePointerUp = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!activeDevice || !dragStartRef.current) return;
    const start = dragStartRef.current;
    dragStartRef.current = null;
    const end = mapPointerToDevice(e);
    const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);

    if (dist > 14) {
      setLastTapInfo(`滑动 (${start.x}, ${start.y}) → (${end.x}, ${end.y})`);
      await api.deviceAction(activeDevice.serial, {
        type: 'swipe',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y,
        duration: 260,
      });
    } else {
      setLastTapInfo(`点击 (${end.x}, ${end.y}) [${settings.screenWidth}×${settings.screenHeight}]`);
      await api.deviceAction(activeDevice.serial, {
        type: 'tap',
        x: end.x,
        y: end.y,
      });
    }

    if (activeDevice.mode === 'demo' || settings.streamMode === 'snapshot') {
      setScreenNonce(Date.now());
    }
  };

  const handleQuickAction = async (type: string) => {
    if (!activeDevice) return;
    const res = await api.deviceAction(activeDevice.serial, { type });
    setLastTapInfo(res.message);
    if (activeDevice.mode === 'demo' || settings.streamMode === 'snapshot') {
      setScreenNonce(Date.now());
    }
  };

  const dpr = Math.max(1, (settings.density || 480) / 160);
  const logicalWidth = Math.max(260, Math.min(480, Math.round(settings.screenWidth / dpr)));
  const logicalHeight = Math.round(
    (logicalWidth * settings.screenHeight) / Math.max(1, settings.screenWidth)
  );

  const settingsReady = Boolean(activeDevice && settingsReadySerial === activeDevice.serial);
  const effectiveMode = tempMjpegFallback ? 'mjpeg' : settings.streamMode;
  const isLiveScrcpy = Boolean(
    settingsReady && activeDevice && activeDevice.mode !== 'demo' && activeDevice.online && effectiveMode === 'scrcpy'
  );
  const isLiveMjpeg = Boolean(
    settingsReady && activeDevice && activeDevice.mode !== 'demo' && activeDevice.online && effectiveMode === 'mjpeg'
  );

  const previewSrc = activeDevice
    ? isLiveMjpeg
      ? `/api/devices/${encodeURIComponent(activeDevice.serial)}/stream?w=${settings.streamWidth}&fps=${settings.streamFps || 30}&bitrate=${settings.streamBitrate}&t=${screenNonce}`
      : `/api/devices/${encodeURIComponent(activeDevice.serial)}/screenshot?fast=1&t=${screenNonce}`
    : '';

  const firstRealIp = devices.find((d) => d.mode !== 'demo' && d.ip)?.ip || '192.168.1.100';

  return (
    <div className="space-y-4">
      {/* Compact Header with inline ADB status pill */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200">
        <div className="flex items-center gap-3 flex-wrap min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950">
            设备连通中心
          </h1>
          <span
            title={adbVersion || 'ADB 状态'}
            className={`inline-flex items-center gap-1.5 text-[10px] font-mono px-2 py-0.5 rounded ${
              adbInstalled ? 'bg-zinc-950 text-white' : 'bg-zinc-100 text-zinc-600 border border-zinc-300'
            }`}
          >
            <Terminal className="w-3 h-3" />
            {adbInstalled ? 'ADB ONLINE' : 'DEMO MODE'}
          </span>
          {feedback && (
            <span className="text-xs font-mono px-2 py-0.5 rounded bg-zinc-100 border border-zinc-300 text-zinc-800 truncate max-w-md">
              {feedback.text}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setWizardOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-950 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            新增测试设备
          </button>
          <button
            onClick={() => onRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Clean Device Roster */}
        <div className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">已添加设备</h2>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                点击设备「设为目标」在右侧实时投屏调试；离线设备可直接点「一键重连」
              </p>
            </div>
            <span className="text-[11px] font-mono text-zinc-400">{devices.length} DEVICES</span>
          </div>

          <div className="space-y-2.5">
            {devices.map((d) => {
              const selected = activeDevice?.serial === d.serial;
              return (
                <div
                  key={d.id}
                  className={`p-4 rounded-lg border transition-colors ${
                    selected ? 'border-zinc-950 bg-zinc-50' : 'border-zinc-200 hover:border-zinc-400'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center shrink-0">
                        {d.mode === 'wifi' ? (
                          <Wifi className="w-4 h-4 text-zinc-700" />
                        ) : d.mode === 'usb' ? (
                          <Usb className="w-4 h-4 text-zinc-700" />
                        ) : (
                          <Smartphone className="w-4 h-4 text-zinc-700" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {editingId === d.id ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                handleRenameSubmit(d.id);
                              }}
                              className="inline-flex items-center gap-1"
                            >
                              <input
                                autoFocus
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                className="px-2 py-0.5 text-xs border border-zinc-950 rounded bg-white focus:outline-none w-36"
                              />
                              <button
                                type="submit"
                                className="p-1 rounded bg-zinc-950 text-white"
                                title="保存名称"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="p-1 rounded border border-zinc-300 text-zinc-500"
                                title="取消"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </form>
                          ) : (
                            <>
                              <span className="text-sm font-semibold text-zinc-950">{d.name}</span>
                              {d.mode === 'ios-wda' && (
                                // 隧道标记：图标 + 两个字。隧道是绑这台设备的，
                                // 状态直接标在卡片上，不用在下面单列一堆会话。
                                // 图标承担状态：脉冲=通、旋转=正在重建、静止=断了
                                <span
                                  className={`inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                    d.tunnelState === 'live'
                                      ? 'border-zinc-950 bg-zinc-950 text-white'
                                      : d.tunnelState === 'reconnecting'
                                        ? 'border-zinc-400 bg-white text-zinc-600'
                                        : 'border-zinc-300 bg-white text-zinc-400'
                                  }`}
                                  title={
                                    d.tunnelState === 'live'
                                      ? '无线隧道已建立 —— 设备通过 Wi-Fi 隧道接入'
                                      : d.tunnelState === 'reconnecting'
                                        ? '无线隧道正在自动重建…'
                                        : '无线隧道已断开 —— 正在自动重连，或点「一键重连」'
                                  }
                                >
                                  {d.tunnelState === 'reconnecting' ? (
                                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                                  ) : (
                                    <Radio
                                      className={`w-2.5 h-2.5 ${
                                        d.tunnelState === 'live' ? 'animate-pulse' : ''
                                      }`}
                                    />
                                  )}
                                  隧道
                                </span>
                              )}
                              {!d.isEphemeral && (
                                <button
                                  onClick={() => {
                                    setEditingId(d.id);
                                    setEditingName(d.name);
                                  }}
                                  className="p-0.5 text-zinc-400 hover:text-zinc-950"
                                  title="修改设备名称"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                              )}
                            </>
                          )}
                          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200">
                            {d.mode}
                          </span>
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                              d.online ? 'bg-zinc-900 text-white' : 'bg-zinc-200 text-zinc-600'
                            }`}
                          >
                            {d.online ? 'ONLINE' : d.state.toUpperCase()}
                          </span>
                        </div>
                        <div
                          className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed"
                          title={
                            d.deviceKey
                              ? `物理设备唯一编号：${d.deviceKey}\n（连接地址会变，这个不会）`
                              : undefined
                          }
                        >
                          {d.online ? (
                            <span className="font-mono">{d.serial}</span>
                          ) : (
                            <span>
                              已离线 —— 需在手机上
                              <strong className="text-zinc-400">点亮解锁并确认无线调试开启</strong>
                              ，然后点右侧「重连」
                            </span>
                          )}
                        </div>
                        {d.deviceKey && (
                          <div
                            className="text-[10px] font-mono text-zinc-400 mt-0.5 break-all"
                            title="物理设备唯一编号 —— 用来确认「列表里这条就是那台机器」"
                          >
                            ID {d.deviceKey}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {d.mode !== 'demo' && !d.online && (
                        <button
                          onClick={() => handleReconnectDevice(d)}
                          disabled={reconnectingId === d.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-950 text-xs font-medium text-zinc-950 hover:bg-zinc-950 hover:text-white disabled:opacity-50 transition-colors"
                        >
                          <Fingerprint className="w-3 h-3" />
                          {reconnectingId === d.id ? '重连中...' : '一键重连'}
                        </button>
                      )}
                      <button
                        onClick={() => onSelectDevice(d)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium transition-colors ${
                          selected
                            ? 'bg-zinc-950 text-white'
                            : 'border border-zinc-300 text-zinc-700 hover:border-zinc-950'
                        }`}
                      >
                        {selected && <Check className="w-3 h-3" />}
                        {selected ? '当前目标' : '设为目标'}
                      </button>

                      {d.mode !== 'demo' && d.mode !== 'ios-wda' && d.online && (
                        <button
                          onClick={() => handleToggleKeepAlive(d)}
                          disabled={togglingKeepAliveId === d.id}
                          title="开启后自动下发 wifi_sleep_policy=2 + 关闭 Doze 打盹 + 45s 无感心跳（不影响手机操控）"
                          className={`inline-flex items-center gap-1 px-2 py-1.5 rounded border text-xs font-medium transition-colors disabled:opacity-50 ${
                            d.keepAlive
                              ? 'border-zinc-950 bg-zinc-900 text-white hover:bg-zinc-800'
                              : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-950 hover:text-zinc-950'
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          {togglingKeepAliveId === d.id
                            ? '设置中...'
                            : d.keepAlive
                            ? '防休眠保活 · 开'
                            : '防休眠保活'}
                        </button>
                      )}
                      {d.mode === 'usb' && d.online && (
                        <button
                          onClick={() => handleTcpip(d.serial)}
                          className="px-2 py-1.5 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                        >
                          转无线
                        </button>
                      )}
                      {d.mode === 'wifi' && d.online && (
                        <button
                          onClick={() => handleDisconnect(d.serial)}
                          title="断开连接"
                          className="p-1.5 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950"
                        >
                          <Unlink className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {d.mode !== 'demo' && (
                        <button
                          onClick={() => handleDeleteSaved(d.id)}
                          title="删除设备"
                          className="p-1.5 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setWizardOpen(true)}
            className="w-full py-3.5 rounded-lg border border-dashed border-zinc-300 hover:border-zinc-950 text-xs font-medium text-zinc-600 hover:text-zinc-950 flex items-center justify-center gap-2 transition-colors"
          >
            <QrCode className="w-4 h-4" />
            新增测试设备（扫码配对 / 配对码 / Wi-Fi / USB / iPhone 无线）
          </button>
        </div>

        {/* Right: Unobstructed Phone Preview (Exact Logical ppx Proportions) + Collapsible Settings */}
        <div className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-100">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-950">
                  {activeDevice ? activeDevice.name : '实时画面'}
                </h2>
                {(isLiveScrcpy || isLiveMjpeg) && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-950 text-white text-[10px] font-mono">
                    <Radio className="w-2.5 h-2.5 animate-pulse" />
                    {isLiveScrcpy ? 'SCRCPY H.264' : 'MJPEG STREAM'}
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                物理 {settings.screenWidth}×{settings.screenHeight} · 逻辑 {logicalWidth}×{logicalHeight} ppx ({settings.density}dpi)
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setSizeMode((m) => (m === 'ppx' ? 'fit' : 'ppx'))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 text-[11px] font-mono text-zinc-700 hover:border-zinc-950"
              >
                <Maximize2 className="w-3 h-3" />
                {sizeMode === 'ppx' ? `1:1 (${logicalWidth}ppx)` : '适应窗口'}
              </button>

              <button
                onClick={() => setShowSettingsPanel((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded border text-[11px] font-medium transition-colors ${
                  showSettingsPanel
                    ? 'border-zinc-950 bg-zinc-950 text-white'
                    : 'border-zinc-200 text-zinc-700 hover:border-zinc-950'
                }`}
              >
                {showSettingsPanel ? (
                  <>
                    <ChevronUp className="w-3 h-3" />
                    收起设置
                  </>
                ) : (
                  <>
                    <SlidersHorizontal className="w-3 h-3" />
                    画面设置
                  </>
                )}
              </button>

              <button
                onClick={() => {
                  setTempMjpegFallback(false);
                  setScreenNonce(Date.now());
                }}
                className="p-1.5 rounded border border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-950"
                title="重连实时流"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {activeDevice && showSettingsPanel && (
            <div className="mt-3 p-3.5 rounded-lg border border-zinc-200 bg-zinc-50 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-600 font-semibold">
                  单机独立分辨率与流设置
                </span>
                {activeDevice.mode !== 'demo' && (
                  <div className="inline-flex rounded border border-zinc-300 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setTempMjpegFallback(false);
                        handleSaveSettings({ ...settings, streamMode: 'scrcpy' });
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        effectiveMode === 'scrcpy'
                          ? 'bg-zinc-950 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      <Radio className="w-2.5 h-2.5" />
                      极速H.264
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTempMjpegFallback(false);
                        handleSaveSettings({ ...settings, streamMode: 'mjpeg' });
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        effectiveMode === 'mjpeg'
                          ? 'bg-zinc-950 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      MJPEG
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTempMjpegFallback(false);
                        handleSaveSettings({ ...settings, streamMode: 'snapshot' });
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        effectiveMode === 'snapshot'
                          ? 'bg-zinc-950 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      <Camera className="w-2.5 h-2.5" />
                      截屏
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-12 gap-2 items-end">
                <div className="col-span-3">
                  <label className="block text-[10px] font-mono text-zinc-500 mb-1">物理宽</label>
                  <input
                    type="number"
                    value={settings.screenWidth}
                    onChange={(e) => setSettings({ ...settings, screenWidth: Number(e.target.value) })}
                    className="w-full px-2 py-1 text-xs font-mono border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div className="col-span-3">
                  <label className="block text-[10px] font-mono text-zinc-500 mb-1">物理高</label>
                  <input
                    type="number"
                    value={settings.screenHeight}
                    onChange={(e) => setSettings({ ...settings, screenHeight: Number(e.target.value) })}
                    className="w-full px-2 py-1 text-xs font-mono border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div className="col-span-3">
                  <label className="block text-[10px] font-mono text-zinc-500 mb-1">DPI 密度</label>
                  <input
                    type="number"
                    value={settings.density || 480}
                    onChange={(e) => setSettings({ ...settings, density: Number(e.target.value) })}
                    className="w-full px-2 py-1 text-xs font-mono border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div className="col-span-3">
                  <button
                    type="button"
                    disabled={detectingRes}
                    onClick={handleDetectResolution}
                    className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-zinc-300 bg-white text-[11px] font-medium text-zinc-700 hover:border-zinc-950 disabled:opacity-50"
                  >
                    <Scan className="w-3 h-3" />
                    {detectingRes ? '读取中' : '自动探测'}
                  </button>
                </div>
              </div>

              {activeDevice.mode !== 'demo' && (
                <div className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-8">
                    <label className="block text-[10px] font-mono text-zinc-500 mb-1">投屏清晰度</label>
                    <div className="grid grid-cols-4 gap-1">
                      {STREAM_WIDTH_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => setSettings({ ...settings, streamWidth: p.value })}
                          className={`py-1 rounded text-[10px] font-mono border transition-colors ${
                            settings.streamWidth === p.value
                              ? 'border-zinc-950 bg-zinc-950 text-white'
                              : 'border-zinc-300 bg-white text-zinc-700 hover:border-zinc-900'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] font-mono text-zinc-500 mb-1">码率</label>
                    <select
                      value={settings.streamBitrate}
                      onChange={(e) => setSettings({ ...settings, streamBitrate: Number(e.target.value) })}
                      className="w-full px-2 py-1 text-xs font-mono border border-zinc-300 rounded bg-white focus:outline-none focus:border-zinc-950"
                    >
                      <option value={1500000}>1.5 Mbps</option>
                      <option value={3000000}>3.0 Mbps</option>
                      <option value={5000000}>5.0 Mbps</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSettingsPanel(false)}
                  className="px-2.5 py-1 rounded border border-zinc-300 bg-white text-[11px] text-zinc-600 hover:border-zinc-950"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={async () => {
                    await handleSaveSettings();
                    setShowSettingsPanel(false);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded bg-zinc-950 text-white text-[11px] font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  {settingsSavedHint ? <Check className="w-3 h-3" /> : <Save className="w-3 h-3" />}
                  {settingsSavedHint ? '已应用' : '保存并收起'}
                </button>
              </div>
            </div>
          )}

          {activeDevice ? (
            <div className="mt-4 flex flex-col items-center">
              <div className="w-full flex items-center justify-center bg-zinc-100 rounded-lg border border-zinc-200 p-4 overflow-auto">
                <div
                  style={
                    sizeMode === 'ppx'
                      ? {
                          width: `${logicalWidth}px`,
                          aspectRatio: `${settings.screenWidth} / ${settings.screenHeight}`,
                        }
                      : {
                          height: '65vh',
                          maxWidth: '100%',
                          aspectRatio: `${settings.screenWidth} / ${settings.screenHeight}`,
                        }
                  }
                  className="rounded-[26px] border-[6px] border-zinc-900 bg-zinc-950 overflow-hidden shadow-md shrink-0 flex items-center justify-center relative"
                >
                  {activeDevice.mode !== 'demo' && !activeDevice.online ? (
                    <div className="flex flex-col items-center justify-center text-center px-6 space-y-3 text-zinc-300">
                      <Wifi className="w-7 h-7 text-zinc-500" />
                      <div className="text-sm font-medium text-white">设备当前已离线</div>
                      <div className="text-[11px] text-zinc-400 leading-relaxed">
                        {activeDevice.mode === 'wifi' ? (
                          <>
                            <p className="mb-1">
                              部分机型（如 vivo）在<strong className="text-zinc-300">熄屏后会由系统关闭无线调试</strong>，
                              这时任何工具都连不上，必须先在手机上重新开启。
                            </p>
                            <p>请先<strong className="text-zinc-300">点亮并解锁手机</strong>，确认「无线调试」开关仍打开，再点下方重连。</p>
                          </>
                        ) : (
                          <>请确认手机已开启「无线调试」后直接点击下方重连（免二次配对）</>
                        )}
                      </div>
                      <button
                        onClick={() => handleReconnectDevice(activeDevice)}
                        disabled={reconnectingId === activeDevice.id}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-white text-zinc-950 text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50 transition-colors"
                      >
                        <Fingerprint className="w-3.5 h-3.5" />
                        {reconnectingId === activeDevice.id ? '正在重连...' : '一键重连此手机'}
                      </button>
                    </div>
                  ) : isLiveScrcpy ? (
                    <ScrcpyPlayer
                      key={activeDevice.serial}
                      serial={activeDevice.serial}
                      maxSize={Math.max(720, Math.round(settings.streamWidth * 2))}
                      fps={settings.streamFps || 30}
                      bitrate={settings.streamBitrate || 2000000}
                      screenWidth={settings.screenWidth}
                      screenHeight={settings.screenHeight}
                      reconnectKey={screenNonce}
                      onTap={async (x, y) => {
                        setLastTapInfo(`点击 (${x}, ${y}) [${settings.screenWidth}×${settings.screenHeight}]`);
                        await api.deviceAction(activeDevice.serial, { type: 'tap', x, y });
                      }}
                      onSwipe={async (x1, y1, x2, y2) => {
                        setLastTapInfo(`滑动 (${x1}, ${y1}) → (${x2}, ${y2})`);
                        await api.deviceAction(activeDevice.serial, {
                          type: 'swipe',
                          x1,
                          y1,
                          x2,
                          y2,
                          duration: 240,
                        });
                      }}
                      onFallback={(reason) => {
                        setLastTapInfo(reason);
                        setTempMjpegFallback(true);
                      }}
                    />
                  ) : (
                    <img
                      ref={imgRef}
                      key={`${activeDevice.serial}-${settings.streamMode}-${settings.streamWidth}-${settings.streamBitrate}-${screenNonce}`}
                      src={previewSrc}
                      alt="Device live screen"
                      draggable={false}
                      onMouseDown={handlePointerDown}
                      onMouseUp={handlePointerUp}
                      onError={async () => {
                        // 取流失败 —— 最常见的是设备掉线（无线调试端口变了/设备断了）。
                        // 直接说清楚 + 刷新设备列表（拿到新端口）+ 提示一键重连，
                        // 而不是让用户对着黑屏猜。
                        setLastTapInfo('取流失败：设备可能已掉线，正在刷新设备列表…');
                        await onRefresh().catch(() => {});
                        setScreenNonce(Date.now());
                      }}
                      className="w-full h-full object-contain block cursor-crosshair select-none"
                    />
                  )}
                </div>
              </div>

              <div className="mt-3 w-full grid grid-cols-4 gap-2">
                <button
                  onClick={() => handleQuickAction('launch_wechat')}
                  className="flex flex-col items-center gap-1 py-2 px-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:border-zinc-950 hover:text-zinc-950"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  拉起微信
                </button>
                <button
                  onClick={() => handleQuickAction('home')}
                  className="flex flex-col items-center gap-1 py-2 px-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:border-zinc-950 hover:text-zinc-950"
                >
                  <Home className="w-3.5 h-3.5" />
                  返回桌面
                </button>
                <button
                  onClick={() => handleQuickAction('back')}
                  className="flex flex-col items-center gap-1 py-2 px-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:border-zinc-950 hover:text-zinc-950"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  返回键
                </button>
                <button
                  onClick={() => handleQuickAction('wakeup')}
                  className="flex flex-col items-center gap-1 py-2 px-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:border-zinc-950 hover:text-zinc-950"
                >
                  <Power className="w-3.5 h-3.5" />
                  唤醒亮屏
                </button>
              </div>

              {lastTapInfo && (
                <div className="mt-2.5 w-full px-3 py-1.5 rounded bg-zinc-50 border border-zinc-200 text-[11px] font-mono text-zinc-600 truncate">
                  {lastTapInfo}
                </div>
              )}
            </div>
          ) : (
            <div className="py-24 text-center text-xs text-zinc-400">
              请先在左侧选择一台设备或点击「新增测试设备」
            </div>
          )}
        </div>
      </div>

      <AddDeviceWizard
        open={wizardOpen}
        defaultIp={firstRealIp}
        onClose={() => setWizardOpen(false)}
        onDeviceAdded={async (added) => {
          await onRefresh();
          onSelectDevice({ ...added, online: true, state: 'device' });
          setFeedback({ ok: true, text: `已成功添加测试机：${added.name}` });
          setScreenNonce(Date.now());
        }}
      />
    </div>
  );
};
