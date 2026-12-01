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
  Link2,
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
} from 'lucide-react';
import { api } from '../api';
import type { DeviceDisplaySettings, DeviceItem } from '../types';
import { ScrcpyPlayer } from './ScrcpyPlayer';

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
  const [connectTab, setConnectTab] = useState<'wifi' | 'pair' | 'usb'>('wifi');
  const firstReal = devices.find((d) => d.mode !== 'demo' && d.ip);
  const [wifiIp, setWifiIp] = useState(firstReal?.ip || '192.168.3.78');
  const [wifiPort, setWifiPort] = useState(String(firstReal?.port || 5555));
  const [wifiName, setWifiName] = useState('');

  const [pairIp, setPairIp] = useState(firstReal?.ip || '192.168.3.78');
  const [pairPort, setPairPort] = useState('');
  const [pairCode, setPairCode] = useState('');

  useEffect(() => {
    const real = devices.find((d) => d.mode !== 'demo' && d.ip);
    if (real?.ip) {
      setWifiIp((prev) => (prev === '192.168.3.78' || !prev ? real.ip! : prev));
      setPairIp((prev) => (prev === '192.168.3.78' || !prev ? real.ip! : prev));
    }
  }, [devices]);

  const [busy, setBusy] = useState(false);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [screenNonce, setScreenNonce] = useState(Date.now());
  const [lastTapInfo, setLastTapInfo] = useState<string>('');

  // Per-device display & resolution settings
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

  // Default COLLAPSED so settings never obstruct the phone screen
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);
  // Default 1:1 logical ppx size matching actual phone proportions
  const [sizeMode, setSizeMode] = useState<'ppx' | 'fit'>('ppx');

  const dragStartRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Explicitly abort open MJPEG HTTP socket on unmount so Chrome never leaks connection slots
  useEffect(() => {
    return () => {
      if (imgRef.current) {
        imgRef.current.src = '';
      }
    };
  }, []);

  useEffect(() => {
    if (!activeDevice) return;
    let cancelled = false;
    api
      .getDeviceSettings(activeDevice.serial)
      .then((res) => {
        if (!cancelled) {
          setSettings(res);
          setScreenNonce(Date.now());
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeDevice?.serial]);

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
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
      setScreenNonce(Date.now());
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setReconnectingId(null);
    }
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

  const handleWifiConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.connectWifi({
        ip: wifiIp,
        port: Number(wifiPort) || 5555,
        name: wifiName,
        save: true,
      });
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleWifiPair = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.pairWifi({
        ip: pairIp,
        port: Number(pairPort),
        pairingCode: pairCode,
      });
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleTcpip = async (serial: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.enableTcpip(serial, 5555);
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (serial: string) => {
    setBusy(true);
    try {
      const res = await api.disconnectWifi(serial);
      setFeedback({ ok: res.ok, text: res.message });
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSaved = async (id: string) => {
    await api.deleteSavedDevice(id);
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

  // Compute exact logical ppx (dp) dimensions matching real phone proportions
  const dpr = Math.max(1, (settings.density || 480) / 160);
  const logicalWidth = Math.max(260, Math.min(480, Math.round(settings.screenWidth / dpr)));
  const logicalHeight = Math.round((logicalWidth * settings.screenHeight) / Math.max(1, settings.screenWidth));

  const isLiveScrcpy = Boolean(
    activeDevice && activeDevice.mode !== 'demo' && activeDevice.online && settings.streamMode === 'scrcpy'
  );
  const isLiveMjpeg = Boolean(
    activeDevice && activeDevice.mode !== 'demo' && activeDevice.online && settings.streamMode === 'mjpeg'
  );

  const previewSrc = activeDevice
    ? isLiveMjpeg
      ? `/api/devices/${encodeURIComponent(activeDevice.serial)}/stream?w=${settings.streamWidth}&bitrate=${settings.streamBitrate}&t=${screenNonce}`
      : `/api/devices/${encodeURIComponent(activeDevice.serial)}/screenshot?t=${screenNonce}`
    : '';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-zinc-200">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-zinc-400">
            DEVICES // USB & WI-FI ADB · LIVE H.264 STREAM
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-950 mt-1">
            设备连通中心
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            支持已信任指纹设备一键免配对重连、单机独立分辨率设置与真实 ppx 比例实时流预览。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onRefresh()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新设备列表
          </button>
        </div>
      </div>

      {/* ADB Status + Feedback */}
      <div className="bg-white border border-zinc-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center">
            <Terminal className="w-4 h-4 text-zinc-800" />
          </div>
          <div className="text-xs text-zinc-600">
            <span className="font-medium text-zinc-950">ADB 状态：</span>
            <span className="font-mono">{adbInstalled ? adbVersion || 'READY' : '未安装'}</span>
            {feedback && (
              <span className="ml-3 px-2 py-0.5 rounded bg-zinc-100 border border-zinc-300 font-mono text-zinc-900">
                {feedback.text}
              </span>
            )}
          </div>
        </div>
        <span
          className={`text-[10px] font-mono px-2 py-0.5 rounded ${
            adbInstalled ? 'bg-zinc-950 text-white' : 'bg-zinc-100 text-zinc-600 border border-zinc-300'
          }`}
        >
          {adbInstalled ? 'ADB ONLINE' : 'DEMO READY'}
        </span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Connection & Device List */}
        <div className="xl:col-span-6 space-y-5">
          {/* Connection Panel */}
          <div className="bg-white border border-zinc-200 rounded-lg overflow-hidden">
            <div className="flex border-b border-zinc-200 bg-zinc-50">
              {[
                { id: 'wifi', label: 'Wi-Fi 连接', icon: Wifi },
                { id: 'pair', label: '首次无线配对', icon: Link2 },
                { id: 'usb', label: 'USB 直连指南', icon: Usb },
              ].map((t) => {
                const Icon = t.icon;
                const active = connectTab === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setConnectTab(t.id as any)}
                    className={`flex-1 flex items-center justify-center gap-2 py-3 text-xs font-medium border-b-2 transition-colors ${
                      active
                        ? 'border-zinc-950 bg-white text-zinc-950'
                        : 'border-transparent text-zinc-500 hover:text-zinc-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            <div className="p-4">
              {connectTab === 'wifi' && (
                <form onSubmit={handleWifiConnect} className="space-y-3">
                  <div className="text-xs text-zinc-500">
                    已配对过指纹的手机无需二次配对，直接点击顶部<strong>「一键重连已信任设备」</strong>自动发现端口，或手动填入 IP 与端口连接。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">手机 IP</label>
                      <input
                        type="text"
                        value={wifiIp}
                        onChange={(e) => setWifiIp(e.target.value)}
                        placeholder="192.168.3.78"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">端口</label>
                      <input
                        type="number"
                        value={wifiPort}
                        onChange={(e) => setWifiPort(e.target.value)}
                        placeholder="5555"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">备注名</label>
                      <input
                        type="text"
                        value={wifiName}
                        onChange={(e) => setWifiName(e.target.value)}
                        placeholder="iQOO Z9"
                        className="w-full px-2.5 py-1.5 text-xs border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Wifi className="w-3.5 h-3.5" />
                    {busy ? '连接中...' : '手动连接并保存'}
                  </button>
                </form>
              )}

              {connectTab === 'pair' && (
                <form onSubmit={handleWifiPair} className="space-y-3">
                  <div className="text-xs text-zinc-500">
                    仅新手机首次建立指纹信任时需要配对一次；之后在手机「无线调试」中开启即可免配对重连。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">IP 地址</label>
                      <input
                        type="text"
                        value={pairIp}
                        onChange={(e) => setPairIp(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">配对端口</label>
                      <input
                        type="number"
                        value={pairPort}
                        onChange={(e) => setPairPort(e.target.value)}
                        placeholder="37145"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">6 位配对码</label>
                      <input
                        type="text"
                        value={pairCode}
                        onChange={(e) => setPairCode(e.target.value)}
                        placeholder="123456"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-zinc-300 rounded focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    {busy ? '配对中...' : '发起首次配对'}
                  </button>
                </form>
              )}

              {connectTab === 'usb' && (
                <div className="space-y-2 text-xs text-zinc-600 leading-relaxed">
                  <p>1. 手机「关于手机 → 版本信息」连点软件版本号 7 次开启开发者模式。</p>
                  <p>2. 开发者选项开启 <strong>USB 调试</strong> 与 <strong>USB 模拟点击 / 禁止权限监控</strong>。</p>
                  <p>3. 插线授权后点「刷新列表」，可点 <strong>「转无线 5555」</strong> 后拔线运行。</p>
                </div>
              )}

              {feedback && (
                <div
                  className={`mt-3 px-3 py-2 rounded text-xs font-mono border ${
                    feedback.ok
                      ? 'bg-zinc-950 text-white border-zinc-950'
                      : 'bg-zinc-100 text-zinc-900 border-zinc-400'
                  }`}
                >
                  {feedback.text}
                </div>
              )}
            </div>
          </div>

          {/* Device Roster */}
          <div className="bg-white border border-zinc-200 rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-zinc-950">设备列表</h2>
              <span className="text-[11px] font-mono text-zinc-400">{devices.length} DEVICES</span>
            </div>
            <div className="space-y-2.5">
              {devices.map((d) => {
                const selected = activeDevice?.serial === d.serial;
                return (
                  <div
                    key={d.id}
                    className={`p-3.5 rounded-lg border transition-colors ${
                      selected ? 'border-zinc-950 bg-zinc-50' : 'border-zinc-200 hover:border-zinc-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded bg-zinc-100 border border-zinc-200 flex items-center justify-center shrink-0">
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
                            <span className="text-sm font-semibold text-zinc-950">{d.name}</span>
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
                          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 break-all">{d.serial}</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {d.mode !== 'demo' && !d.online && (
                          <button
                            onClick={() => handleReconnectDevice(d)}
                            disabled={reconnectingId === d.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-950 text-xs font-medium text-zinc-950 hover:bg-zinc-950 hover:text-white disabled:opacity-50 transition-colors"
                          >
                            <Fingerprint className="w-3 h-3" />
                            {reconnectingId === d.id ? '重连中...' : '一键重连'}
                          </button>
                        )}
                        <button
                          onClick={() => onSelectDevice(d)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                            selected
                              ? 'bg-zinc-950 text-white'
                              : 'border border-zinc-300 text-zinc-700 hover:border-zinc-950'
                          }`}
                        >
                          {selected && <Check className="w-3 h-3" />}
                          {selected ? '当前目标' : '设为目标'}
                        </button>

                        {d.mode === 'usb' && d.online && (
                          <button
                            onClick={() => handleTcpip(d.serial)}
                            className="px-2 py-1 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                          >
                            转无线
                          </button>
                        )}
                        {d.mode === 'wifi' && d.online && (
                          <button
                            onClick={() => handleDisconnect(d.serial)}
                            title="断开连接"
                            className="p-1 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {d.mode !== 'demo' && !d.isEphemeral && (
                          <button
                            onClick={() => handleDeleteSaved(d.id)}
                            title="删除记录"
                            className="p-1 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950"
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
          </div>
        </div>

        {/* Right: Unobstructed Phone Preview (Exact Logical ppx Proportions) + Collapsible Settings */}
        <div className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 flex flex-col">
          {/* Preview Header */}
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
              {/* Size Mode Toggle */}
              <button
                onClick={() => setSizeMode((m) => (m === 'ppx' ? 'fit' : 'ppx'))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 text-[11px] font-mono text-zinc-700 hover:border-zinc-950"
                title="切换 1:1 逻辑 ppx 尺寸 / 适应窗口高度"
              >
                <Maximize2 className="w-3 h-3" />
                {sizeMode === 'ppx' ? `1:1 (${logicalWidth}ppx)` : '适应窗口'}
              </button>

              {/* Collapsible Settings Toggle */}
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
                onClick={() => setScreenNonce(Date.now())}
                className="p-1.5 rounded border border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-950"
                title="重连实时流 / 刷新截屏"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Collapsible Settings Drawer (Hidden by default so it NEVER blocks the phone) */}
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
                      onClick={() => handleSaveSettings({ ...settings, streamMode: 'scrcpy' })}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        settings.streamMode === 'scrcpy'
                          ? 'bg-zinc-950 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      <Radio className="w-2.5 h-2.5" />
                      极速H.264
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveSettings({ ...settings, streamMode: 'mjpeg' })}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        settings.streamMode === 'mjpeg'
                          ? 'bg-zinc-950 text-white'
                          : 'text-zinc-500 hover:text-zinc-900'
                      }`}
                    >
                      MJPEG
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveSettings({ ...settings, streamMode: 'snapshot' })}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
                        settings.streamMode === 'snapshot'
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

          {/* Phone Screen Canvas */}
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
                          height: '72vh',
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
                        已配对过指纹的手机无需二次配对，请确认手机已开启「无线调试」后直接点击下方重连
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
                        setSettings((s) => ({ ...s, streamMode: 'mjpeg' }));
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
              请先在左侧选择一台设备
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
