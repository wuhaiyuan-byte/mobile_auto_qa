import React, { useState } from 'react';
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
} from 'lucide-react';
import { api } from '../api';
import type { DeviceItem } from '../types';

interface DevicesPageProps {
  devices: DeviceItem[];
  adbInstalled: boolean;
  adbVersion: string | null;
  activeDevice: DeviceItem | null;
  onSelectDevice: (device: DeviceItem) => void;
  onRefresh: () => Promise<void>;
}

export const DevicesPage: React.FC<DevicesPageProps> = ({
  devices,
  adbInstalled,
  adbVersion,
  activeDevice,
  onSelectDevice,
  onRefresh,
}) => {
  const [connectTab, setConnectTab] = useState<'wifi' | 'pair' | 'usb'>('wifi');
  const [wifiIp, setWifiIp] = useState('192.168.1.100');
  const [wifiPort, setWifiPort] = useState('5555');
  const [wifiName, setWifiName] = useState('');

  const [pairIp, setPairIp] = useState('192.168.1.100');
  const [pairPort, setPairPort] = useState('');
  const [pairCode, setPairCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [screenNonce, setScreenNonce] = useState(Date.now());
  const [lastTapInfo, setLastTapInfo] = useState<string>('');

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

  const handleScreenClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!activeDevice) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / rect.width;
    const ry = (e.clientY - rect.top) / rect.height;
    const x = Math.round(rx * 1080);
    const y = Math.round(ry * 2400);
    setLastTapInfo(`下发点击 (${x}, ${y})...`);
    const res = await api.deviceAction(activeDevice.serial, { type: 'tap', x, y });
    setLastTapInfo(res.message);
    setScreenNonce(Date.now());
  };

  const handleQuickAction = async (type: string) => {
    if (!activeDevice) return;
    const res = await api.deviceAction(activeDevice.serial, { type });
    setLastTapInfo(res.message);
    setScreenNonce(Date.now());
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-zinc-200">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-zinc-400">
            DEVICES // USB & WI-FI ADB
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-950 mt-1">
            设备连通中心
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            管理 USB 直连真机、ESXi/局域网 Wi-Fi 无线调试设备，并支持实时截屏预览与触控调试。
          </p>
        </div>
        <button
          onClick={() => onRefresh()}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          重新扫描设备
        </button>
      </div>

      {/* ADB Environment Banner */}
      <div className="bg-white border border-zinc-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center">
            <Terminal className="w-4 h-4 text-zinc-800" />
          </div>
          <div>
            <div className="text-sm font-medium text-zinc-900">
              ADB 运行状态：
              <span className="font-mono ml-1.5">
                {adbInstalled ? adbVersion || '已就绪' : '当前宿主机未检测到 adb'}
              </span>
            </div>
            <div className="text-xs text-zinc-500 mt-0.5">
              {adbInstalled
                ? '支持直连 USB 手机与局域网 Wi-Fi 无线调试。'
                : '安装命令：macOS 运行 brew install android-platform-tools ｜ Ubuntu/Debian 运行 sudo apt install adb（未安装时可使用下方虚拟演示机体验完整功能）'}
            </div>
          </div>
        </div>
        <span
          className={`text-[11px] font-mono px-2.5 py-1 rounded ${
            adbInstalled ? 'bg-zinc-950 text-white' : 'bg-zinc-100 text-zinc-600 border border-zinc-300'
          }`}
        >
          {adbInstalled ? 'ADB ONLINE' : 'DEMO READY'}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Connection & Device List */}
        <div className="lg:col-span-7 space-y-6">
          {/* Connection Panel */}
          <div className="bg-white border border-zinc-200 rounded-lg overflow-hidden">
            <div className="flex border-b border-zinc-200 bg-zinc-50">
              {[
                { id: 'wifi', label: 'Wi-Fi 固定端口连接', icon: Wifi },
                { id: 'pair', label: 'Android 11+ 无线配对', icon: Link2 },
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

            <div className="p-5">
              {connectTab === 'wifi' && (
                <form onSubmit={handleWifiConnect} className="space-y-4">
                  <div className="text-xs text-zinc-500">
                    适用于 ESXi 虚拟机 / 局域网 Linux 主机免 USB 线连接真机。首次需用 USB 执行一次{' '}
                    <code className="font-mono bg-zinc-100 px-1.5 py-0.5 rounded text-zinc-800">
                      adb tcpip 5555
                    </code>
                    。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        手机局域网 IP
                      </label>
                      <input
                        type="text"
                        value={wifiIp}
                        onChange={(e) => setWifiIp(e.target.value)}
                        placeholder="192.168.1.100"
                        className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        端口
                      </label>
                      <input
                        type="number"
                        value={wifiPort}
                        onChange={(e) => setWifiPort(e.target.value)}
                        placeholder="5555"
                        className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        设备备注名（可选）
                      </label>
                      <input
                        type="text"
                        value={wifiName}
                        onChange={(e) => setWifiName(e.target.value)}
                        placeholder="如：红米测试机"
                        className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Wifi className="w-3.5 h-3.5" />
                    {busy ? '连接中...' : '连接并保存设备'}
                  </button>
                </form>
              )}

              {connectTab === 'pair' && (
                <form onSubmit={handleWifiPair} className="space-y-4">
                  <div className="text-xs text-zinc-500">
                    在手机「开发者选项 → 无线调试 → 使用配对码配对设备」中查看配对端口与 6 位配对码。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">IP 地址</label>
                      <input
                        type="text"
                        value={pairIp}
                        onChange={(e) => setPairIp(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">配对端口</label>
                      <input
                        type="number"
                        value={pairPort}
                        onChange={(e) => setPairPort(e.target.value)}
                        placeholder="如 37145"
                        className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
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
                        className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                        required
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    {busy ? '配对中...' : '发起无线配对'}
                  </button>
                </form>
              )}

              {connectTab === 'usb' && (
                <div className="space-y-2.5 text-xs text-zinc-600 leading-relaxed">
                  <p>1. 手机「设置 → 关于手机」连续点击版本号 7 次开启开发者模式。</p>
                  <p>2. 进入「开发者选项」，开启 <strong>USB 调试</strong>（小米/OPPO/vivo 请同时开启 <strong>USB 调试（安全设置）</strong> 或禁止权限监控）。</p>
                  <p>3. 使用数据线连接宿主机，在手机弹窗勾选「一律允许」后点击右上角 <strong>重新扫描设备</strong>。</p>
                  <p>4. 识别到 USB 设备后，可点击设备卡片上的 <strong>「转为无线 5555」</strong>，随后即可拔线走局域网 Wi-Fi 运行。</p>
                </div>
              )}

              {feedback && (
                <div
                  className={`mt-4 px-3 py-2 rounded text-xs font-mono border ${
                    feedback.ok
                      ? 'bg-zinc-950 text-white border-zinc-950'
                      : 'bg-zinc-100 text-zinc-800 border-zinc-400'
                  }`}
                >
                  {feedback.text}
                </div>
              )}
            </div>
          </div>

          {/* Device Roster */}
          <div className="bg-white border border-zinc-200 rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-zinc-950">设备列表</h2>
              <span className="text-[11px] font-mono text-zinc-400">{devices.length} DEVICES</span>
            </div>
            <div className="space-y-3">
              {devices.map((d) => {
                const selected = activeDevice?.serial === d.serial;
                return (
                  <div
                    key={d.id}
                    className={`p-4 rounded-lg border transition-colors ${
                      selected ? 'border-zinc-950 bg-zinc-50/70' : 'border-zinc-200 hover:border-zinc-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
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
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-zinc-950">{d.name}</span>
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200">
                              {d.mode}
                            </span>
                            <span
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                d.online
                                  ? 'bg-zinc-900 text-white'
                                  : 'bg-zinc-200 text-zinc-600'
                              }`}
                            >
                              {d.online ? 'ONLINE' : d.state.toUpperCase()}
                            </span>
                          </div>
                          <div className="text-xs font-mono text-zinc-500 mt-1">{d.serial}</div>
                          {d.note && <div className="text-xs text-zinc-400 mt-1">{d.note}</div>}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => {
                            onSelectDevice(d);
                            setScreenNonce(Date.now());
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium transition-colors ${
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
                            title="开启 5555 端口转为 Wi-Fi 无线调试"
                            className="px-2.5 py-1.5 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                          >
                            转无线 5555
                          </button>
                        )}

                        {d.mode === 'wifi' && d.online && (
                          <button
                            onClick={() => handleDisconnect(d.serial)}
                            title="断开 Wi-Fi ADB"
                            className="p-1.5 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950 hover:border-zinc-950"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {d.mode !== 'demo' && !d.isEphemeral && (
                          <button
                            onClick={() => handleDeleteSaved(d.id)}
                            title="删除已保存设备"
                            className="p-1.5 rounded border border-zinc-200 text-zinc-500 hover:text-zinc-950 hover:border-zinc-950"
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

        {/* Right: Live Screen Preview & Remote Control */}
        <div className="lg:col-span-5 bg-white border border-zinc-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">实时画面与触控调试</h2>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                直接点击下方手机预览图，可向设备下发真实坐标点击
              </p>
            </div>
            <button
              onClick={() => setScreenNonce(Date.now())}
              className="p-2 rounded border border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-950"
              title="刷新截屏"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {activeDevice ? (
            <>
              <div className="flex-1 flex items-center justify-center bg-zinc-100 rounded-lg border border-zinc-200 p-4">
                <div className="w-[240px] rounded-[22px] border-[5px] border-zinc-900 bg-white overflow-hidden shadow-sm">
                  <img
                    src={`/api/devices/${encodeURIComponent(activeDevice.serial)}/screenshot?t=${screenNonce}`}
                    alt="Device screen"
                    onClick={handleScreenClick}
                    className="w-full h-auto block cursor-crosshair select-none"
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-4 gap-2">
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
                <div className="mt-3 px-3 py-2 rounded bg-zinc-50 border border-zinc-200 text-[11px] font-mono text-zinc-600 truncate">
                  {lastTapInfo}
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-400">
              请先在左侧选择一台设备
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
