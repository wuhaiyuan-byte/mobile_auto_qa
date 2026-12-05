import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Upload,
  Search,
  Radar,
} from 'lucide-react';
import { api } from '../api';
import type { ConnectedDeviceInfo, DeviceItem } from '../types';

type ConnectMethod = 'qr' | 'pair' | 'wifi' | 'usb' | 'ios' | 'ioswireless' | 'iosregister';

interface AddDeviceWizardProps {
  open: boolean;
  defaultIp?: string;
  onClose: () => void;
  onDeviceAdded: (device: DeviceItem) => void;
}

export const AddDeviceWizard: React.FC<AddDeviceWizardProps> = ({
  open,
  defaultIp = '192.168.1.100',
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

  // Step 2 states: iOS 无线连接（唯一的 iOS 入口 —— 上传配对记录）
  const [regFileName, setRegFileName] = useState<string>('');
  const [regUdid, setRegUdid] = useState<string>('');
  const [regPhase, setRegPhase] = useState<'idle' | 'uploading' | 'registered' | 'probing' | 'probed' | 'connecting'>('idle');
  const [regWarnings, setRegWarnings] = useState<string[]>([]);
  const [regHost, setRegHost] = useState<string>('');
  const [regDevice, setRegDevice] = useState<{
    name: string | null;
    iosVersion: string | null;
    productType?: string | null;
  } | null>(null);
  const [regWda, setRegWda] = useState<{
    bundleId: string;
    displayName: string;
    signerIdentity: string;
    teamId: string;
  } | null>(null);
  const [regOtherApps, setRegOtherApps] = useState<{ bundleId: string; signerIdentity: string }[]>([]);
  // 「怎么拿到配对记录」的提示（命令按本机真实路径拼）
  const [regHint, setRegHint] = useState<{
    hasPmd: boolean;
    pairCommand: string;
    pairRecordDir: string;
    dumpCommand: string;
    hasDumpScript: boolean;
  } | null>(null);

  // 建隧道期间的连接状态（注册流程用）
  const [connId, setConnId] = useState<string | null>(null);
  // 卸载兜底用：effect 闭包里拿到的 connId 可能是旧的
  const connIdRef = useRef<string | null>(null);
  const [connProgress, setConnProgress] = useState<string[]>([]);
  const [connStatus, setConnStatus] = useState<string>('');
  const [connPhase, setConnPhase] = useState<
    'idle' | 'connecting' | 'ready' | 'failed' | 'cancelled'
  >('idle');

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

  // 进入注册面板时拉一次「怎么拿到配对记录」的提示
  useEffect(() => {
    if (!open || step !== 2 || method !== 'iosregister') return;
    let cancelled = false;
    api
      .iosRegisterHint()
      .then((res) => {
        if (!cancelled) setRegHint(res);
      })
      .catch(() => {
        if (!cancelled) setRegHint(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, method]);

  /**
   * 取消正在进行的无线连接。
   *
   * 建隧道可能卡很久（设备没解锁、签名过期…）。用户关窗口或点「停止」时，
   * 必须把后台那个连接**真的停掉** —— 否则隧道进程会留着占着
   * iOS 的 CoreDeviceProxy（独占资源），下次连接直接撞车。
   */
  const cancelConnection = useCallback(
    async (id?: string | null) => {
      const target = id || connIdRef.current;
      connIdRef.current = null;
      setConnId(null);
      setConnPhase('cancelled');
      setConnStatus('已取消');
      // 回到「已探测」这一步，按钮才能重新出现（可以再连一次）
      setRegPhase((prev) => (prev === 'connecting' ? 'probed' : prev));
      if (!target) return;
      try {
        await api.iosWirelessDisconnect(target);
      } catch {
        /* 后端已经不在了也算取消成功 */
      }
    },
    []
  );

  // 关窗口 / 切换连接方式 → 取消后台那个连接
  const handleCancel = useCallback(() => {
    cancelConnection();
  }, [cancelConnection]);

  // 向导关闭时（无论是点 X、按 ESC 还是父组件把它关掉）一律取消
  useEffect(() => {
    if (open) return;
    // 关掉了：如果还有连接在跑，停掉它
    const id = connIdRef.current;
    if (id) {
      api.iosWirelessDisconnect(id).catch(() => {});
      connIdRef.current = null;
    }
    setConnId(null);
    setConnPhase('idle');
    setConnProgress([]);
    setConnStatus('');
    // 如果是在「连接中」被关掉的，回到「已探测」—— 下次打开还能直接重连
    setRegPhase((prev) => (prev === 'connecting' ? 'probed' : prev));
  }, [open]);

  // 卸载时也要兜底
  useEffect(() => {
    return () => {
      // 组件卸载时 connId 可能已被清空，这里用 ref 兜底
      const id = connIdRef.current;
      if (id) api.iosWirelessDisconnect(id).catch(() => {});
    };
  }, []);

  // 无线连接进度轮询（建隧道 30~90s，必须给用户实时反馈）
  useEffect(() => {
    if (!open || !connId) return;
    const timer = setInterval(async () => {
      try {
        const res = await api.iosWirelessStatus(connId);
        const conn = res.connection;
        if (!conn) return;
        setConnProgress(conn.progress || []);
        if (conn.state === 'ready') {
          clearInterval(timer);
          setConnPhase('ready');
          setConnStatus(`已连通：${conn.wdaHost}:${conn.wdaPort}`);
          // 拿到 WDA 地址后直接入库并跳到画面 —— 设备信息已经自动探测过了，
          // 再让用户点一次「确认并添加」是多余的。
          try {
            const info = await api.connectIosWda({
              host: conn.wdaHost || '',
              wdaPort: conn.wdaPort,
              mjpegPort: 9100,
              udid: regUdid || undefined,
              deviceName: regDevice?.name || undefined,
              productType: regDevice?.productType || undefined,
            });
            if (!info?.device) throw new Error('未读取到设备信息');
            setConfirmedInfo(info.device);
            setCustomName(info.device.displayName);
            const added = await api.confirmAddDevice({
              ...info.device,
              name: info.device.displayName,
            });
            if (added?.device) {
              onDeviceAdded(added.device);
              onClose();
            } else {
              setStep(3);
            }
          } catch {
            setConnPhase('failed');
            setErrorMsg('隧道已建立，但读取设备信息失败');
          }
        } else if (conn.state === 'error') {
          clearInterval(timer);
          setConnPhase('failed');
          setErrorMsg(conn.error || '无线连接失败');
        }
      } catch {
        /* 单次轮询失败不中断，等下一次 */
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [open, connId]);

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

  // ---- iPhone 无线连接 ----

  const handleRegFile = async (file: File) => {
    setErrorMsg('');
    setRegPhase('uploading');
    setRegUdid('');
    setRegWarnings([]);
    setRegDevice(null);
    setRegWda(null);
    setRegOtherApps([]);
    try {
      const buf = await file.arrayBuffer();
      let binary = '';
      const bytes = new Uint8Array(buf);
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const res = await api.iosRegisterPair({
        filename: file.name,
        contentBase64: btoa(binary),
      });
      if (!res.ok) {
        setRegPhase('idle');
        setErrorMsg(res.message || '配对记录注册失败');
        return;
      }
      setRegFileName(file.name);
      setRegUdid(res.udid || '');
      setRegWarnings(res.warnings || []);
      setRegPhase('registered');
    } catch (err: any) {
      setRegPhase('idle');
      setErrorMsg(err?.message || '配对记录上传失败');
    }
  };

  const handleRegProbe = async () => {
    setErrorMsg('');
    const host = regHost.trim();
    if (!host) {
      setErrorMsg('请填写 iPhone 的 Wi-Fi IP 地址');
      return;
    }
    setRegPhase('probing');
    try {
      const res = await api.iosRegisterProbe(host, regUdid);
      if (!res.ok) {
        setRegPhase('registered');
        setErrorMsg(res.message || '设备探测失败');
        return;
      }
      setRegDevice(res.device);
      setRegWda(res.wda);
      setRegOtherApps((res.wdaCandidates || []).filter((c) => !c.isWda).slice(0, 3));
      setRegPhase('probed');
    } catch (err: any) {
      setRegPhase('registered');
      setErrorMsg(err?.message || '设备探测失败');
    }
  };

  /** 上传配对记录后自动找 IP：后端按「已知 IP 优先 → 匹配不到再扫+按 plist 探测」定位 */
  const handleRegAutoFind = async () => {
    setErrorMsg('');
    setRegPhase('probing');
    try {
      // 不传 host —— 后端会先试已登记过的 IP，不行再扫网段并按这份 plist 认机器
      const res = await api.iosRegisterProbe('', regUdid || undefined);
      if (!res.ok || !res.device) {
        setRegPhase('registered');
        setErrorMsg(res.message || '没找到这台 iPhone —— 请手动填写它的 Wi-Fi IP');
        return;
      }
      if (res.device.udid) setRegUdid(res.device.udid);
      setRegHost(res.ip || res.device.ip || '');
      setRegDevice({
        name: res.device.name,
        iosVersion: res.device.iosVersion,
        productType: res.device.productType || res.device.model || null,
      });
      setRegWda(res.wda);
      setRegOtherApps((res.wdaCandidates || []).filter((c) => !c.isWda).slice(0, 3));
      setRegPhase('probed');
    } catch (err: any) {
      setRegPhase('registered');
      setErrorMsg(err?.message || '自动查找失败，请手动填写 IP');
    }
  };

  const handleRegConnect = async () => {
    setErrorMsg('');
    const host = regHost.trim();
    if (!host) {
      setErrorMsg('请填写 iPhone 的 Wi-Fi IP 地址');
      return;
    }
    setRegPhase('connecting');
    setConnProgress([]);
    setConnStatus('正在准备…');
    setConnPhase('connecting');
    try {
      const res = await api.iosWirelessConnect({
        host,
        udid: regUdid || undefined,
        bundle: regWda?.bundleId || undefined,
        deviceName: regDevice?.name || undefined,
        productType: regDevice?.productType || undefined,
        save: true,
      });
      if (!res.ok) {
        setRegPhase('probed');
        setConnPhase('failed');
        setErrorMsg(res.message || '发起无线连接失败');
        return;
      }
      connIdRef.current = res.connectionId || null;
      setConnId(res.connectionId || null);
    } catch (err: any) {
      setRegPhase('probed');
      setConnPhase('failed');
      setErrorMsg(err?.message || '发起无线连接失败');
    }
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const { ip, port } = parseHostPort(pairEndpoint, 0);
    if (!ip || !port) {
      setErrorMsg('请按「IP:配对端口」格式填写，例如 192.168.1.100:37145');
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
      setErrorMsg('请按「IP:端口」格式填写，例如 192.168.1.100:46073');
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
            data-testid="wizard-close"
            onClick={() => {
              cleanupQr();
              // 关窗口 = 取消正在进行的连接（否则后台隧道会一直占着设备）
              handleCancel();
              onClose();
            }}
            className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-zinc-800"
            title="关闭（会取消正在进行的连接）"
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
                  onClick={() => handleChooseMethod('iosregister')}
                  className="sm:col-span-2 text-left p-4 rounded-lg border-2 border-zinc-950 bg-white hover:bg-zinc-50 transition-colors group"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-md bg-zinc-950 text-white flex items-center justify-center">
                        <Smartphone className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-zinc-950 flex items-center gap-2">
                          iPhone / iPad 无线连接
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-950 text-white">
                            唯一入口
                          </span>
                        </div>
                        <div className="text-xs text-zinc-500 mt-0.5">
                          传一个 <code className="font-mono">&lt;UDID&gt;.plist</code> 配对记录，平台自动认设备、
                          认出 WDA 与签名、建隧道接管它 —— 不用插 USB、不用 Mac。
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
                  handleCancel();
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
                            placeholder="192.168.1.100:37145"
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
                      placeholder="192.168.1.100:46073"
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

              {/* 2G: 注册新 iPhone */}
              {method === 'iosregister' && (
                <div className="space-y-4">
                  {/* ① 上传配对记录 */}
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      ① 配对记录文件（<code className="font-mono">&lt;UDID&gt;.plist</code>）
                    </label>
                    {regPhase === 'registered' || regPhase === 'probing' || regPhase === 'probed' || regPhase === 'connecting' ? (
                      <div className="p-3 rounded-lg border border-zinc-950 bg-zinc-50 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-950 font-mono truncate">
                            {regFileName}
                          </div>
                          <div className="text-[11px] text-zinc-500 mt-0.5 font-mono">UDID {regUdid}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setRegPhase('idle');
                            setRegUdid('');
                            setRegWarnings([]);
                          }}
                          className="p-1.5 rounded border border-zinc-300 bg-white text-zinc-500 hover:border-zinc-950 hover:text-zinc-950 shrink-0"
                          title="换一个文件"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <label
                        className="block py-6 rounded-lg border border-dashed border-zinc-300 hover:border-zinc-950 text-center cursor-pointer transition-colors"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const f = e.dataTransfer.files?.[0];
                          if (f) handleRegFile(f);
                        }}
                      >
                        <Upload className="w-5 h-5 mx-auto text-zinc-400" />
                        <div className="text-xs font-medium text-zinc-700 mt-2">
                          点击选择，或把文件拖到这里
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-1 font-mono">
                          例：00008030-001122334455.plist
                        </div>
                        <input
                          type="file"
                          accept=".plist"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleRegFile(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                    {regWarnings.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {regWarnings.map((w, i) => (
                          <div
                            key={i}
                            className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 leading-relaxed"
                          >
                            {w}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* 还没有配对记录？给出拿文件的命令（按本机真实路径拼） */}
                    {regPhase === 'idle' && regHint && (
                      <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50 p-3 space-y-2.5">
                        <div className="text-xs font-semibold text-zinc-950">还没有配对记录？</div>

                        <div className="space-y-1.5">
                          <div className="text-[11px] text-zinc-600 leading-relaxed">
                            <span className="font-medium text-zinc-800">① 插一次 USB 配对</span>
                            （不需要 Mac，配对一次就永久无线）
                          </div>
                          <div className="px-2.5 py-1.5 rounded bg-zinc-900 text-zinc-100 font-mono text-[11px] overflow-x-auto whitespace-pre">
                            {regHint.pairCommand}
                          </div>
                          <div className="text-[11px] text-zinc-500 leading-relaxed">
                            手机上点「信任此电脑」并输入锁屏密码。配对记录会存到{' '}
                            <code className="font-mono text-zinc-700">{regHint.pairRecordDir}</code>
                            ，文件名就是 UDID。
                          </div>
                        </div>

                        {regHint.hasDumpScript && (
                          <div className="space-y-1.5 pt-2 border-t border-zinc-200">
                            <div className="text-[11px] text-zinc-600 leading-relaxed">
                              <span className="font-medium text-zinc-800">② 从已信任的 Mac 导出</span>
                              （配对记录跟机器无关，复制到任何主机都能用）
                            </div>
                            <div className="px-2.5 py-1.5 rounded bg-zinc-900 text-zinc-100 font-mono text-[11px] overflow-x-auto whitespace-pre">
                              {regHint.dumpCommand}
                            </div>
                          </div>
                        )}

                        {!regHint.hasPmd && (
                          <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 leading-relaxed">
                            本机还没装 pymobiledevice3 —— 先执行{' '}
                            <code className="font-mono">bash setup.sh &lt;设备IP&gt;</code> 安装。
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ② 填 IP + 探测 */}
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      ② iPhone 的 Wi-Fi IP
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={regHost}
                        onChange={(e) => setRegHost(e.target.value)}
                        placeholder="例如 192.168.1.101"
                        className="flex-1 px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                      />
                      <button
                        type="button"
                        onClick={handleRegAutoFind}
                        disabled={!regUdid || regPhase === 'probing'}
                        title="扫描局域网，自动找出这台 iPhone"
                        className="px-3 py-2 rounded-md border border-zinc-300 text-xs font-medium text-zinc-700 hover:border-zinc-950 hover:bg-zinc-50 disabled:opacity-40 shrink-0 inline-flex items-center gap-1.5"
                      >
                        {regPhase === 'probing' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Radar className="w-3.5 h-3.5" />
                        )}
                        自动查找
                      </button>
                      <button
                        type="button"
                        onClick={handleRegProbe}
                        disabled={!regUdid || !regHost.trim() || regPhase === 'probing'}
                        className="px-3 py-2 rounded-md border border-zinc-950 text-xs font-medium text-zinc-950 hover:bg-zinc-950 hover:text-white disabled:opacity-40 shrink-0 inline-flex items-center gap-1.5"
                      >
                        {regPhase === 'probing' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Search className="w-3.5 h-3.5" />
                        )}
                        探测
                      </button>
                    </div>
                  </div>

                  {/* 探测结果 */}
                  {regDevice && (
                    <div className="p-3.5 rounded-lg border border-zinc-200 bg-zinc-50 space-y-2.5">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-zinc-950 shrink-0" />
                        <span className="text-xs font-semibold text-zinc-950">
                          {regDevice.name || 'iPhone'}
                          {regDevice.iosVersion ? ` · iOS ${regDevice.iosVersion}` : ''}
                        </span>
                      </div>

                      {regWda ? (
                        <div className="text-[11px] font-mono text-zinc-600 space-y-1">
                          <div>
                            <span className="text-zinc-400">WDA 包名　</span>
                            {regWda.bundleId}
                          </div>
                          {regWda.signerIdentity && (
                            <div>
                              <span className="text-zinc-400">签名身份　</span>
                              {regWda.signerIdentity}
                            </div>
                          )}
                          {regWda.teamId && (
                            <div>
                              <span className="text-zinc-400">开发团队　</span>
                              {regWda.teamId}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 leading-relaxed">
                          设备上没有找到 WebDriverAgent —— 需要先装一个（Xcode
                          <code className="font-mono"> Product &gt; Test</code> 或 appium
                          <code className="font-mono"> download-wda</code>）。
                          没有 WDA 就无法跑自动化，但可以先连上看画面。
                        </div>
                      )}

                      {regOtherApps.length > 0 && (
                        <div className="text-[11px] text-zinc-400 font-mono">
                          其他签名：{regOtherApps.map((a) => a.bundleId).join('、')}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ③ 连接 */}
                  {regPhase === 'probed' && connPhase !== 'connecting' && (
                    <button
                      type="button"
                      onClick={handleRegConnect}
                      className="w-full py-2.5 rounded-md bg-zinc-950 text-white text-xs font-semibold hover:bg-zinc-800 inline-flex items-center justify-center gap-2"
                    >
                      {connPhase === 'cancelled' ? '重新连接' : '注册并连接'}
                    </button>
                  )}

                  {/* 已取消 */}
                  {connPhase === 'cancelled' && (
                    <div className="text-[11px] text-zinc-600 bg-zinc-50 border border-zinc-200 rounded px-2.5 py-1.5 leading-relaxed">
                      已取消这次连接 —— 后台的隧道进程也一并停掉了，不会占着设备。
                    </div>
                  )}

                  {/* 建隧道进度（30~90 秒，必须给实时反馈） */}
                  {connPhase === 'connecting' && (
                    <div className="p-3.5 rounded-lg border border-zinc-950 bg-zinc-50 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-950 shrink-0" />
                          <span className="text-xs font-semibold text-zinc-950 truncate">
                            正在建立无线隧道…
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => cancelConnection()}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-400 bg-white text-[11px] font-medium text-zinc-700 hover:border-zinc-950 hover:text-zinc-950"
                        >
                          <X className="w-3 h-3" />
                          停止
                        </button>
                      </div>
                      <div className="text-[11px] text-zinc-500 leading-relaxed">
                        需要 30~90 秒：平台会建 Wi-Fi 隧道、启动设备上的 WebDriverAgent，
                        再接管它。请保持设备解锁且在屏幕上。
                      </div>
                      {connProgress.length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-zinc-200">
                          {connProgress.map((line, i) => (
                            <div key={i} className="text-[11px] font-mono text-zinc-600 leading-relaxed">
                              {line}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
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
