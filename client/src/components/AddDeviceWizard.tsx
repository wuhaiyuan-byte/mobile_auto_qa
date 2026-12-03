import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  QrCode,
  KeyRound,
  Wifi,
  Usb,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Smartphone,
  ArrowRight,
} from 'lucide-react';
import { api } from '../api';
import type { ConnectedDeviceInfo, DeviceItem } from '../types';

type ConnectMethod = 'qr' | 'pair' | 'wifi' | 'usb' | 'ios';

interface AddDeviceWizardProps {
  open: boolean;
  defaultIp?: string;
  onClose: () => void;
  onDeviceAdded: (device: DeviceItem) => void;
}

export const AddDeviceWizard: React.FC<AddDeviceWizardProps> = ({
  open,
  defaultIp = '192.168.3.78',
  onClose,
  onDeviceAdded,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [method, setMethod] = useState<ConnectMethod>('qr');

  // Step 2 states: QR
  const [qrSessionId, setQrSessionId] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string>('');
  const [qrPhase, setQrPhase] = useState<string>('waiting_scan');
  const [qrMessage, setQrMessage] = useState<string>('');
  const qrIdRef = useRef<string | null>(null);

  // Step 2 states: Pair code
  const [pairEndpoint, setPairEndpoint] = useState<string>(`${defaultIp}:`);
  const [pairCode, setPairCode] = useState<string>('');
  const [pairNeedConnectPort, setPairNeedConnectPort] = useState<boolean>(false);
  const [pairConnectPort, setPairConnectPort] = useState<string>('');

  // Step 2 states: Wi-Fi direct
  const [wifiEndpoint, setWifiEndpoint] = useState<string>(`${defaultIp}:5555`);

  // Step 2 states: iOS WDA
  const [iosEndpoint, setIosEndpoint] = useState<string>(`${defaultIp}:8100`);
  const [iosMjpegPort, setIosMjpegPort] = useState<string>('9100');

  // Step 2 states: USB
  const [usbDevices, setUsbDevices] = useState<ConnectedDeviceInfo[]>([]);
  const [scanningUsb, setScanningUsb] = useState(false);

  // Shared Step 2/3 state
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [confirmedInfo, setConfirmedInfo] = useState<ConnectedDeviceInfo | null>(null);
  const [customName, setCustomName] = useState<string>('');

  const cleanupQr = () => {
    if (qrIdRef.current) {
      api.cancelQrSession(qrIdRef.current).catch(() => {});
      qrIdRef.current = null;
      setQrSessionId(null);
    }
  };

  useEffect(() => {
    if (!open) {
      cleanupQr();
      setStep(1);
      setErrorMsg('');
      setConfirmedInfo(null);
      setPairNeedConnectPort(false);
      return;
    }
    return () => cleanupQr();
  }, [open]);

  // Poll QR session when in step 2 + method === 'qr'
  useEffect(() => {
    if (!open || step !== 2 || method !== 'qr' || !qrSessionId) return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getQrSession(qrSessionId);
        setQrPhase(res.phase);
        setQrMessage(res.message);
        if (res.phase === 'ready' && res.device) {
          clearInterval(timer);
          cleanupQr();
          setConfirmedInfo(res.device);
          setCustomName(res.device.displayName);
          setStep(3);
        } else if (res.phase === 'error' || res.phase === 'expired') {
          clearInterval(timer);
        }
      } catch {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, step, method, qrSessionId]);

  if (!open) return null;

  const startQrFlow = async () => {
    cleanupQr();
    setErrorMsg('');
    setQrSvg('');
    setQrPhase('waiting_scan');
    setQrMessage('正在生成配对二维码...');
    try {
      const res = await api.startQrSession();
      qrIdRef.current = res.id;
      setQrSessionId(res.id);
      setQrSvg(res.qrSvg);
      setQrPhase(res.phase);
      setQrMessage(res.message);
    } catch (err: any) {
      setErrorMsg(err.message || '生成二维码失败');
    }
  };

  const scanUsbFlow = async () => {
    setScanningUsb(true);
    setErrorMsg('');
    try {
      const res = await api.scanUsbDevices();
      setUsbDevices(res.devices || []);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setScanningUsb(false);
    }
  };

  const handleChooseMethod = (m: ConnectMethod) => {
    setMethod(m);
    setErrorMsg('');
    setPairNeedConnectPort(false);
    setStep(2);
    if (m === 'qr') startQrFlow();
    if (m === 'usb') scanUsbFlow();
  };

  const parseHostPort = (raw: string, fallbackPort = 0) => {
    const cleaned = raw
      .trim()
      .replace(/：/g, ':')
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '');
    const [ip, portStr] = cleaned.split(':');
    return {
      ip: (ip || '').trim(),
      port: Number(portStr) || fallbackPort,
    };
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const { ip, port } = parseHostPort(pairEndpoint, 0);
    if (!ip || !port) {
      setErrorMsg('请按「IP:配对端口」格式填写，例如 192.168.3.78:37145');
      return;
    }
    setBusy(true);
    try {
      const res = await api.pairWifi({ ip, port, pairingCode: pairCode.trim() });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      if (res.autoConnected && res.device) {
        setConfirmedInfo(res.device);
        setCustomName(res.device.displayName);
        setStep(3);
      } else {
        setPairNeedConnectPort(true);
        setErrorMsg('');
      }
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePairManualConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const { ip } = parseHostPort(pairEndpoint, 0);
    const port = Number(pairConnectPort);
    if (!ip || !port) {
      setErrorMsg('请填写手机「无线调试」主页面上方的连接端口');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.connectWifi({ ip, port, save: false });
      if (!res.ok || !res.device) {
        setErrorMsg(res.message || '连接失败');
        return;
      }
      setConfirmedInfo(res.device);
      setCustomName(res.device.displayName);
      setStep(3);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleWifiDirectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const { ip, port } = parseHostPort(wifiEndpoint, 5555);
    if (!ip || !port) {
      setErrorMsg('请按「IP:端口」格式填写，例如 192.168.3.78:46073');
      return;
    }
    setBusy(true);
    try {
      const res = await api.connectWifi({ ip, port, save: false });
      if (!res.ok || !res.device) {
        setErrorMsg(res.message || '连接失败，请确认手机已开启无线调试');
        return;
      }
      setConfirmedInfo(res.device);
      setCustomName(res.device.displayName);
      setStep(3);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleIosWdaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const { ip, port } = parseHostPort(iosEndpoint, 8100);
    if (!ip) {
      setErrorMsg('请填写 iPhone 或 Mac 的局域网 IP:8100，例如 192.168.3.90:8100');
      return;
    }
    setBusy(true);
    try {
      const res = await api.connectIosWda({
        host: ip,
        wdaPort: port || 8100,
        mjpegPort: Number(iosMjpegPort) || 9100,
        save: false,
      });
      if (!res.ok || !res.device) {
        setErrorMsg(res.message || '连接 iOS WDA 失败，请确认 Xcode 中的 WebDriverAgentRunner 正在运行');
        return;
      }
      setConfirmedInfo(res.device);
      setCustomName(res.device.displayName);
      setStep(3);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleFinalConfirmAdd = async () => {
    if (!confirmedInfo) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.confirmAddDevice({
        ...confirmedInfo,
        name: customName.trim() || confirmedInfo.displayName,
      });
      if (res.ok) {
        onDeviceAdded(res.device);
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const stepsMeta = [
    { num: 1, label: '选择连接方式' },
    { num: 2, label: '建立连接与配对' },
    { num: 3, label: '确认设备并添加' },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white border border-zinc-200 rounded-xl shadow-2xl overflow-hidden">
        {/* Top Mode Banner */}
        <div className="px-6 py-4 bg-zinc-950 text-white flex items-center justify-between">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-widest text-zinc-400">
              ADD DEVICE MODE // 新增测试设备向导
            </div>
            <h2 className="text-base font-semibold mt-0.5">添加测试机（Android / iOS）</h2>
          </div>
          <button
            onClick={() => {
              cleanupQr();
              onClose();
            }}
            className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-zinc-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3-Step Progress Indicator */}
        <div className="px-6 py-3 bg-zinc-50 border-b border-zinc-200 flex items-center justify-between">
          {stepsMeta.map((s, idx) => {
            const active = step === s.num;
            const done = step > s.num;
            return (
              <React.Fragment key={s.num}>
                <div className="flex items-center gap-2">
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-mono font-semibold flex items-center justify-center ${
                      done || active
                        ? 'bg-zinc-950 text-white'
                        : 'bg-zinc-200 text-zinc-500'
                    }`}
                  >
                    {done ? '✓' : s.num}
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      active ? 'text-zinc-950' : done ? 'text-zinc-700' : 'text-zinc-400'
                    }`}
                  >
                    {s.label}
                  </span>
                </div>
                {idx < stepsMeta.length - 1 && (
                  <div className={`flex-1 h-px mx-3 ${done ? 'bg-zinc-950' : 'bg-zinc-200'}`} />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Step Body */}
        <div className="p-6">
          {/* STEP 1: Choose Connection Method */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="text-xs text-zinc-500">
                请选择你要添加这台手机的连接方式（推荐 Android 11+ 直接用「扫码极速添加」）：
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  onClick={() => handleChooseMethod('qr')}
                  className="text-left p-4 rounded-lg border-2 border-zinc-950 bg-zinc-50/70 hover:bg-zinc-100 transition-colors group"
                >
                  <div className="flex items-center justify-between">
                    <div className="w-9 h-9 rounded-md bg-zinc-950 text-white flex items-center justify-center">
                      <QrCode className="w-5 h-5" />
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-zinc-950 text-white">
                      推荐 · 最省事
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-zinc-950 mt-3 flex items-center justify-between">
                    扫码极速添加
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950" />
                  </div>
                  <div className="text-xs text-zinc-500 mt-1 leading-relaxed">
                    手机「无线调试 → 使用二维码配对设备」扫一扫，自动完成配对与连接，无需手输 IP 和端口。
                  </div>
                </button>

                <button
                  onClick={() => handleChooseMethod('pair')}
                  className="text-left p-4 rounded-lg border border-zinc-200 hover:border-zinc-950 bg-white transition-colors group"
                >
                  <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 text-zinc-800 flex items-center justify-center">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div className="text-sm font-semibold text-zinc-950 mt-3 flex items-center justify-between">
                    6 位配对码添加
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950" />
                  </div>
                  <div className="text-xs text-zinc-500 mt-1 leading-relaxed">
                    输入手机显示的 IP:配对端口 和 6 位配对码，配对成功后自动连接手机并进入确认。
                  </div>
                </button>

                <button
                  onClick={() => handleChooseMethod('wifi')}
                  className="text-left p-4 rounded-lg border border-zinc-200 hover:border-zinc-950 bg-white transition-colors group"
                >
                  <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 text-zinc-800 flex items-center justify-center">
                    <Wifi className="w-4 h-4" />
                  </div>
                  <div className="text-sm font-semibold text-zinc-950 mt-3 flex items-center justify-between">
                    Wi-Fi 地址直连
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950" />
                  </div>
                  <div className="text-xs text-zinc-500 mt-1 leading-relaxed">
                    适合已信任指纹的手机或已开 `adb tcpip 5555` 的设备，直接粘贴 `IP:端口` 一键连通。
                  </div>
                </button>

                <button
                  onClick={() => handleChooseMethod('usb')}
                  className="text-left p-4 rounded-lg border border-zinc-200 hover:border-zinc-950 bg-white transition-colors group"
                >
                  <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 text-zinc-800 flex items-center justify-center">
                    <Usb className="w-4 h-4" />
                  </div>
                  <div className="text-sm font-semibold text-zinc-950 mt-3 flex items-center justify-between">
                    USB 数据线直连
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950" />
                  </div>
                  <div className="text-xs text-zinc-500 mt-1 leading-relaxed">
                    手机通过 USB 线直连服务器，自动扫描已授权设备并直接添加。
                  </div>
                </button>

                <button
                  onClick={() => handleChooseMethod('ios')}
                  className="sm:col-span-2 text-left p-4 rounded-lg border border-zinc-300 bg-white hover:border-zinc-950 transition-colors group"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-md bg-zinc-950 text-white flex items-center justify-center">
                        <Smartphone className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-zinc-950 flex items-center gap-2">
                          iOS 无线 WDA 连接
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 border border-zinc-300 text-zinc-700">
                            iPhone / iPad
                          </span>
                        </div>
                        <div className="text-xs text-zinc-500 mt-0.5">
                          通过局域网 WebDriverAgent（默认 8100 控制 + 9100 投屏）无线接入 iPhone，复用全部测试用例。
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950 shrink-0" />
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: Connect / Pair */}
          {step === 2 && (
            <div className="space-y-4">
              <button
                onClick={() => {
                  cleanupQr();
                  setErrorMsg('');
                  setStep(1);
                }}
                className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-950"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                返回重新选择连接方式
              </button>

              {/* 2A: QR Code Pairing */}
              {method === 'qr' && (
                <div className="flex flex-col items-center text-center py-2 space-y-4">
                  <div className="text-xs text-zinc-600 max-w-md leading-relaxed">
                    在手机上进入 <strong>开发者选项 → 无线调试 → 使用二维码配对设备</strong>，直接扫描下方二维码（扫码后会自动完成配对、连接并跳到确认页）：
                  </div>

                  <div className="p-4 rounded-xl border-2 border-zinc-950 bg-white shadow-sm">
                    {qrSvg ? (
                      <div
                        className="w-[210px] h-[210px] flex items-center justify-center [&>svg]:w-full [&>svg]:h-full"
                        dangerouslySetInnerHTML={{ __html: qrSvg }}
                      />
                    ) : (
                      <div className="w-[210px] h-[210px] flex items-center justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-zinc-400" />
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs font-mono px-3 py-2 rounded-md bg-zinc-100 border border-zinc-200 text-zinc-800">
                    {(qrPhase === 'waiting_scan' || qrPhase === 'pairing' || qrPhase === 'connecting') && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    )}
                    <span>{qrMessage || '等待手机扫码...'}</span>
                  </div>

                  <button
                    type="button"
                    onClick={startQrFlow}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    刷新二维码
                  </button>
                </div>
              )}

              {/* 2B: Manual 6-digit Pairing Code */}
              {method === 'pair' && (
                <div className="space-y-4">
                  {!pairNeedConnectPort ? (
                    <form onSubmit={handlePairSubmit} className="space-y-4">
                      <div className="text-xs text-zinc-500">
                        在手机「无线调试 → 使用配对码配对设备」弹窗中查看地址和 6 位数字，配对成功后会自动尝试连接：
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                            IP 地址和配对端口（直接整段输入）
                          </label>
                          <input
                            type="text"
                            value={pairEndpoint}
                            onChange={(e) => setPairEndpoint(e.target.value)}
                            placeholder="192.168.3.78:37145"
                            className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                            6 位配对码
                          </label>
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
                        className="w-full py-2.5 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50 flex items-center justify-center gap-2"
                      >
                        {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {busy ? '正在配对并自动连接...' : '配对并自动连接'}
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handlePairManualConnect} className="space-y-4">
                      <div className="p-3 rounded-md bg-zinc-950 text-white text-xs">
                        ✓ 指纹配对成功！局域网未自动广播连接端口，请看手机「无线调试」主界面上方的<strong>连接端口</strong>（不是刚才的配对端口）填在下面即可完成最后一步：
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                          手机主界面连接端口（IP: {parseHostPort(pairEndpoint).ip}）
                        </label>
                        <input
                          type="number"
                          value={pairConnectPort}
                          onChange={(e) => setPairConnectPort(e.target.value)}
                          placeholder="如 46073"
                          className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                          required
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full py-2.5 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {busy ? '正在连接...' : '完成连接并进入确认'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {/* 2C: Wi-Fi Direct */}
              {method === 'wifi' && (
                <form onSubmit={handleWifiDirectSubmit} className="space-y-4">
                  <div className="text-xs text-zinc-500">
                    查看手机「无线调试」主界面上方的 <strong>IP 地址和端口</strong>（或 `adb tcpip 5555` 的 IP:5555），直接整段填入：
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                      IP:端口
                    </label>
                    <input
                      type="text"
                      value={wifiEndpoint}
                      onChange={(e) => setWifiEndpoint(e.target.value)}
                      placeholder="192.168.3.78:46073"
                      className="w-full px-3 py-2 text-sm font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {busy ? '正在连接并探测机型...' : '测试连接并下一步'}
                  </button>
                </form>
              )}

              {/* 2D: USB Direct */}
              {method === 'usb' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-zinc-500">
                      请用数据线连接手机并在手机上点击「允许 USB 调试」：
                    </span>
                    <button
                      type="button"
                      onClick={scanUsbFlow}
                      disabled={scanningUsb}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-300 text-xs text-zinc-700 hover:border-zinc-950"
                    >
                      <RefreshCw className={`w-3 h-3 ${scanningUsb ? 'animate-spin' : ''}`} />
                      重新扫描
                    </button>
                  </div>

                  {usbDevices.length === 0 ? (
                    <div className="py-10 text-center text-xs text-zinc-400 border border-dashed border-zinc-300 rounded-lg">
                      暂未检测到 USB 设备，请插好数据线并点击「重新扫描」
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {usbDevices.map((d) => (
                        <button
                          key={d.serial}
                          onClick={() => {
                            setConfirmedInfo(d);
                            setCustomName(d.displayName);
                            setStep(3);
                          }}
                          className="w-full text-left p-3.5 rounded-lg border border-zinc-200 hover:border-zinc-950 flex items-center justify-between"
                        >
                          <div>
                            <div className="text-sm font-semibold text-zinc-950">{d.displayName}</div>
                            <div className="text-xs font-mono text-zinc-500 mt-0.5">
                              {d.serial} · {d.screenWidth}×{d.screenHeight}
                            </div>
                          </div>
                          <span className="text-xs font-medium text-zinc-950">选择 →</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 2E: iOS WDA */}
              {method === 'ios' && (
                <form onSubmit={handleIosWdaSubmit} className="space-y-4">
                  <div className="p-3 rounded-lg bg-zinc-50 border border-zinc-200 text-xs text-zinc-600 leading-relaxed">
                    请先用 Mac + Xcode 在 iPhone 上运行 <strong>WebDriverAgentRunner (⌘+U)</strong>，确认控制台打印出{' '}
                    <code className="font-mono text-zinc-900">http://&lt;iPhone_IP&gt;:8100</code> 后，在下方填入地址即可无线连通。
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-zinc-700 mb-1">
                        WDA 控制地址（IP:端口）
                      </label>
                      <input
                        value={iosEndpoint}
                        onChange={(e) => setIosEndpoint(e.target.value)}
                        placeholder="例如 192.168.3.90:8100"
                        className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700 mb-1">
                        实时投屏端口（MJPEG）
                      </label>
                      <input
                        value={iosMjpegPort}
                        onChange={(e) => setIosMjpegPort(e.target.value)}
                        placeholder="9100"
                        className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-md bg-zinc-950 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {busy ? '正在探测 WDA 状态...' : '检测并连接 iOS 设备'}
                  </button>
                </form>
              )}

              {errorMsg && (
                <div className="px-3.5 py-2.5 rounded-md bg-zinc-100 border border-zinc-400 text-xs font-mono text-zinc-900">
                  {errorMsg}
                </div>
              )}
            </div>
          )}

          {/* STEP 3: Confirm & Add */}
          {step === 3 && confirmedInfo && (
            <div className="space-y-5">
              <div className="p-4 rounded-lg border-2 border-zinc-950 bg-zinc-50 flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-lg bg-zinc-950 text-white flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-zinc-950 shrink-0" />
                    <span className="text-sm font-semibold text-zinc-950">
                      设备已成功连通！请确认信息后添加
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-y-1.5 text-xs font-mono text-zinc-600">
                    <div>机型：{confirmedInfo.displayName}</div>
                    <div>
                      系统：
                      {confirmedInfo.mode === 'ios-wda'
                        ? confirmedInfo.androidVersion || 'iOS'
                        : `Android ${confirmedInfo.androidVersion || '-'}`}
                    </div>
                    <div>分辨率：{confirmedInfo.screenWidth}×{confirmedInfo.screenHeight}</div>
                    <div>密度：{confirmedInfo.density} dpi</div>
                    <div className="col-span-2 truncate">连接标识：{confirmedInfo.serial}</div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                  为这台测试机起个名字（便于在列表中区分）
                </label>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="例如：iPhone 15 Pro 测试机"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                />
              </div>

              {errorMsg && (
                <div className="px-3.5 py-2 rounded bg-zinc-100 border border-zinc-400 text-xs font-mono text-zinc-900">
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-2 rounded-md border border-zinc-300 text-xs font-medium text-zinc-700 hover:border-zinc-950"
                >
                  上一步
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleFinalConfirmAdd}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-md bg-zinc-950 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  确认添加并设为当前目标
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
