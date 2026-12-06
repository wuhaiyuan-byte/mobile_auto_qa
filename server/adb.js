const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function resolveAdbBinary() {
  const candidates = [
    process.env.MIDSCENE_ADB_PATH,
    process.env.ADB_PATH,
    path.join(__dirname, '..', '.runtime', 'platform-tools', 'adb'),
    path.join(os.homedir(), 'opencode', 'android-sdk', 'platform-tools', 'adb'),
    path.join(os.homedir(), 'Android', 'Sdk', 'platform-tools', 'adb'),
    path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
    '/usr/bin/adb',
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return 'adb';
}

const ADB_BIN = resolveAdbBinary();

function runAdb(args, options = {}) {
  const timeout = options.timeout || 10000;
  return new Promise((resolve) => {
    const child = execFile(
      ADB_BIN,
      args,
      {
        timeout,
        killSignal: 'SIGKILL',
        encoding: options.encoding || 'utf8',
        maxBuffer: 25 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const timedOut = Boolean(err.killed || err.signal === 'SIGKILL' || err.code === 'ETIMEDOUT');
          resolve({
            ok: false,
            timedOut,
            code: err.code,
            stdout: stdout || '',
            stderr: timedOut
              ? `操作超时 (${Math.round(timeout / 1000)}s)，请检查 IP、端口或配对码是否正确`
              : stderr || err.message || 'ADB command failed',
          });
        } else {
          resolve({
            ok: true,
            timedOut: false,
            code: 0,
            stdout: stdout || '',
            stderr: stderr || '',
          });
        }
      }
    );
    // Close stdin immediately so adb pair/connect never hangs waiting for interactive input
    if (child && child.stdin) {
      try { child.stdin.end(); } catch {}
    }
  });
}

async function checkAdbInstalled() {
  const res = await runAdb(['version'], { timeout: 4000 });
  if (!res.ok) {
    return { installed: false, version: null, error: res.stderr };
  }
  const firstLine = (res.stdout || '').split('\n')[0] || 'adb available';
  return { installed: true, version: firstLine.trim(), error: null };
}

async function listLiveDevices() {
  const res = await runAdb(['devices', '-l'], { timeout: 6000 });
  if (!res.ok) {
    return { ok: false, devices: [], error: res.stderr };
  }
  const lines = res.stdout.split('\n').slice(1);
  const devices = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] || 'unknown';
    const meta = {};
    for (const token of parts.slice(2)) {
      const [k, v] = token.split(':');
      if (k && v) meta[k] = v;
    }
    const isWifi = /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(serial) || serial.includes('_adb-tls-connect');
    devices.push({
      serial,
      state,
      mode: isWifi ? 'wifi' : 'usb',
      model: meta.model || meta.product || 'Android Device',
      transportId: meta.transport_id || '',
    });
  }
  return { ok: true, devices };
}

function isValidHostPort(ip, port) {
  const ipOk = /^[a-zA-Z0-9._-]+$/.test(String(ip || '').trim());
  const portNum = Number(port);
  return ipOk && Number.isInteger(portNum) && portNum > 0 && portNum <= 65535;
}

async function connectWifi(ip, port = 5555) {
  if (!isValidHostPort(ip, port)) {
    return { ok: false, message: 'IP 或端口格式无效' };
  }
  const target = `${String(ip).trim()}:${Number(port)}`;
  const res = await runAdb(['connect', target], { timeout: 10000 });
  const output = `${res.stdout} ${res.stderr}`.trim();
  const connected = res.ok && /connected to|already connected/i.test(output);
  return {
    ok: connected,
    target,
    message: output || (connected ? `已连接 ${target}` : `无法连接 ${target}`),
  };
}

async function pairWifi(ip, port, pairingCode) {
  if (!isValidHostPort(ip, port)) {
    return { ok: false, message: '配对 IP 或端口格式无效' };
  }
  const code = String(pairingCode || '').trim();
  if (!/^[\x21-\x7e]{4,64}$/.test(code)) {
    return { ok: false, message: '配对码格式无效（应为 6 位数字或有效二维码密码）' };
  }
  const target = `${String(ip).trim()}:${Number(port)}`;
  const res = await runAdb(['pair', target, code], { timeout: 8000 });
  const output = `${res.stdout} ${res.stderr}`.trim();
  const paired = res.ok && /successfully paired/i.test(output);
  if (res.timedOut) {
    return {
      ok: false,
      target,
      message: `配对超时（8 秒）：${target} 无响应或配对码错误，请重新打开手机配对弹窗再试`,
    };
  }
  return {
    ok: paired,
    target,
    message: paired
      ? `配对成功 ${target}`
      : `配对失败：${output || '请确认配对端口与 6 位配对码是否正确'}`,
  };
}

async function disconnectWifi(target) {
  const args = target ? ['disconnect', String(target).trim()] : ['disconnect'];
  const res = await runAdb(args, { timeout: 6000 });
  return {
    ok: res.ok,
    message: `${res.stdout} ${res.stderr}`.trim() || '已断开连接',
  };
}

/**
 * 用 **mDNS 实例名**直连一台设备。
 *
 * 为什么需要这条路：
 * Android 无线调试的端口是手机端**随机分配**的，而且 vivo 等机型会
 * **周期性重启无线调试服务并换端口**（实测 33325 → 41733 → 45773）。
 * 记 IP:port 必然过时。
 *
 * 而 mDNS 实例名（`adb-XXX._adb-tls-connect._tcp`）**不含端口**，
 * 由 adb 自己解析出当前端口 —— 所以端口变了也不用管。
 *
 * 注意：必须先 `adb connect` 建立 transport，
 * 之后 `adb -s <mDNS名>` 才能正常操作（否则报 device not found）。
 */
async function connectWifiByMdnsName(mdnsName) {
  const name = String(mdnsName || '').trim();
  if (!name) return { ok: false, message: '空的 mDNS 实例名' };
  const res = await runAdb(['connect', name], { timeout: 10000 });
  const output = `${res.stdout} ${res.stderr}`.trim();
  // "already connected to ..." / "connected to ..." 都算成功
  const ok = res.ok && !/failed to connect|unable to connect|error:/i.test(output);
  // ⚠ 但「already connected」**可能只是 adb server 里的僵尸记录** ——
  //   手机端已经关掉无线调试了。这时真正连不通。
  //   所以调用方必须再探一次活（见 probeAdbDevice）。
  return { ok, message: output || `已连接 ${name}`, stale: /already connected/i.test(output) };
}

async function enableTcpip(serial, port = 5555) {
  const portNum = Number(port);
  if (!serial || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
    return { ok: false, message: '无效的设备序列号或端口' };
  }
  const res = await runAdb(['-s', String(serial), 'tcpip', String(portNum)], { timeout: 8000 });
  const output = `${res.stdout} ${res.stderr}`.trim();
  return {
    ok: res.ok && !/error:/i.test(output),
    message: output || `已在端口 ${portNum} 开启无线 ADB，请拔掉 USB 并使用局域网 IP:${portNum} 连接`,
  };
}

async function captureScreenshot(serial) {
  return new Promise((resolve) => {
    execFile(
      ADB_BIN,
      ['-s', String(serial), 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', timeout: 10000, maxBuffer: 25 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err || !stdout || stdout.length < 100) {
          resolve({ ok: false, error: (stderr && stderr.toString()) || (err && err.message) || '截屏失败' });
        } else {
          resolve({ ok: true, buffer: stdout, contentType: 'image/png' });
        }
      }
    );
  });
}

async function performDeviceAction(serial, action) {
  const s = String(serial);
  let args = null;
  switch (action.type) {
    case 'tap': {
      const x = Math.round(Number(action.x));
      const y = Math.round(Number(action.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, message: '无效坐标' };
      args = ['-s', s, 'shell', 'input', 'tap', String(x), String(y)];
      break;
    }
    case 'swipe': {
      const coords = [action.x1, action.y1, action.x2, action.y2].map((v) => Math.round(Number(v)));
      if (coords.some((v) => !Number.isFinite(v))) return { ok: false, message: '无效滑动坐标' };
      const dur = Math.round(Number(action.duration || 300));
      args = ['-s', s, 'shell', 'input', 'swipe', ...coords.map(String), String(dur)];
      break;
    }
    case 'home':
      args = ['-s', s, 'shell', 'input', 'keyevent', '3'];
      break;
    case 'back':
      args = ['-s', s, 'shell', 'input', 'keyevent', '4'];
      break;
    case 'wakeup':
      args = ['-s', s, 'shell', 'input', 'keyevent', '224'];
      break;
    case 'launch_wechat':
      args = ['-s', s, 'shell', 'am', 'start', '-n', 'com.tencent.mm/.ui.LauncherUI'];
      break;
    default:
      return { ok: false, message: `未知操作类型: ${action.type}` };
  }
  const res = await runAdb(args, { timeout: 8000 });
  return {
    ok: res.ok,
    message: res.ok ? `指令已执行: ${action.type}` : res.stderr,
  };
}

function generateDemoScreenSvg(state = {}) {
  const timeStr = new Date().toTimeString().slice(0, 5);
  const lastAction = state.lastAction || '就绪 · 等待指令';
  const tapMarker =
    typeof state.lastX === 'number' && typeof state.lastY === 'number'
      ? `<circle cx="${Math.round((state.lastX / 1080) * 360)}" cy="${Math.round((state.lastY / 2400) * 780)}" r="16" fill="none" stroke="#18181b" stroke-width="2" stroke-dasharray="4 3"/>
         <circle cx="${Math.round((state.lastX / 1080) * 360)}" cy="${Math.round((state.lastY / 2400) * 780)}" r="4" fill="#18181b"/>`
      : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="780" viewBox="0 0 360 780">
  <rect width="360" height="780" fill="#fafafa"/>
  <!-- Status bar -->
  <rect width="360" height="36" fill="#ffffff"/>
  <text x="20" y="23" font-family="monospace" font-size="12" fill="#18181b" font-weight="600">${timeStr}</text>
  <text x="275" y="23" font-family="monospace" font-size="11" fill="#52525b">5G  98%</text>
  <line x1="0" y1="36" x2="360" y2="36" stroke="#e4e4e7"/>

  <!-- MiniApp Header -->
  <rect y="36" width="360" height="52" fill="#ffffff"/>
  <text x="20" y="68" font-family="sans-serif" font-size="16" font-weight="700" fill="#09090b">示例商城小程序</text>
  <rect x="268" y="48" width="76" height="28" rx="14" fill="#f4f4f5" stroke="#d4d4d8"/>
  <circle cx="290" cy="62" r="2.5" fill="#18181b"/>
  <circle cx="298" cy="62" r="3.5" fill="#18181b"/>
  <circle cx="306" cy="62" r="2.5" fill="#18181b"/>
  <line x1="316" y1="54" x2="316" y2="70" stroke="#d4d4d8"/>
  <circle cx="329" cy="62" r="5" fill="none" stroke="#18181b" stroke-width="1.5"/>
  <circle cx="329" cy="62" r="2" fill="#18181b"/>
  <line x1="0" y1="88" x2="360" y2="88" stroke="#e4e4e7"/>

  <!-- Search bar -->
  <rect x="16" y="102" width="328" height="38" rx="6" fill="#ffffff" stroke="#d4d4d8"/>
  <text x="32" y="126" font-family="sans-serif" font-size="13" fill="#71717a">搜索商品 · 如“拿铁咖啡”</text>

  <!-- Hero Banner -->
  <rect x="16" y="154" width="328" height="128" rx="8" fill="#18181b"/>
  <text x="34" y="196" font-family="monospace" font-size="11" fill="#a1a1aa">SEASONAL COLLECTION // 2026</text>
  <text x="34" y="226" font-family="sans-serif" font-size="22" font-weight="700" fill="#ffffff">极简精品咖啡季</text>
  <rect x="34" y="242" width="88" height="24" rx="4" fill="#ffffff"/>
  <text x="52" y="258" font-family="sans-serif" font-size="11" font-weight="600" fill="#09090b">立即选购 →</text>

  <!-- Product Grid -->
  <text x="16" y="312" font-family="sans-serif" font-size="14" font-weight="700" fill="#18181b">热门推荐</text>

  <rect x="16" y="326" width="156" height="176" rx="8" fill="#ffffff" stroke="#e4e4e7"/>
  <rect x="28" y="338" width="132" height="88" rx="4" fill="#f4f4f5"/>
  <text x="64" y="386" font-family="monospace" font-size="11" fill="#71717a">ITEM #01</text>
  <text x="28" y="450" font-family="sans-serif" font-size="13" font-weight="600" fill="#18181b">冰生椰拿铁 480ml</text>
  <text x="28" y="484" font-family="monospace" font-size="15" font-weight="700" fill="#09090b">¥19.9</text>
  <rect x="128" y="468" width="32" height="22" rx="4" fill="#18181b"/>
  <text x="140" y="483" font-family="sans-serif" font-size="14" fill="#ffffff">+</text>

  <rect x="188" y="326" width="156" height="176" rx="8" fill="#ffffff" stroke="#e4e4e7"/>
  <rect x="200" y="338" width="132" height="88" rx="4" fill="#f4f4f5"/>
  <text x="236" y="386" font-family="monospace" font-size="11" fill="#71717a">ITEM #02</text>
  <text x="200" y="450" font-family="sans-serif" font-size="13" font-weight="600" fill="#18181b">冷萃黑咖啡 350ml</text>
  <text x="200" y="484" font-family="monospace" font-size="15" font-weight="700" fill="#09090b">¥16.0</text>
  <rect x="300" y="468" width="32" height="22" rx="4" fill="#18181b"/>
  <text x="312" y="483" font-family="sans-serif" font-size="14" fill="#ffffff">+</text>

  <!-- Demo Telemetry Strip -->
  <rect x="16" y="524" width="328" height="72" rx="8" fill="#f4f4f5" stroke="#d4d4d8" stroke-dasharray="4 2"/>
  <text x="30" y="548" font-family="monospace" font-size="10" fill="#71717a">DEMO DEVICE TELEMETRY (1080×2400)</text>
  <text x="30" y="574" font-family="sans-serif" font-size="12" font-weight="600" fill="#18181b">${lastAction.replace(/[<>&"]/g, '')}</text>

  <!-- Bottom Tab Bar -->
  <rect y="716" width="360" height="64" fill="#ffffff"/>
  <line x1="0" y1="716" x2="360" y2="716" stroke="#e4e4e7"/>
  <text x="38" y="752" font-family="sans-serif" font-size="12" font-weight="700" fill="#09090b">首页</text>
  <text x="128" y="752" font-family="sans-serif" font-size="12" fill="#71717a">分类</text>
  <text x="210" y="752" font-family="sans-serif" font-size="12" fill="#71717a">购物车 (1)</text>
  <text x="304" y="752" font-family="sans-serif" font-size="12" fill="#71717a">我的</text>
  ${tapMarker}
</svg>`;
}

async function listMdnsServices() {
  const res = await runAdb(['mdns', 'services'], { timeout: 5000 });
  if (!res.ok) return { ok: false, services: [] };
  const lines = res.stdout.split('\n').slice(1);
  const services = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const instance = parts[0];
      const serviceType = parts[1];
      const endpoint = parts[2];
      const [ip, portStr] = endpoint.split(':');
      services.push({
        instance,
        serviceType,
        endpoint,
        ip,
        port: Number(portStr) || 0,
        isConnectable: serviceType.includes('_adb-tls-connect'),
        isPairing: serviceType.includes('_adb-tls-pairing'),
      });
    }
  }
  return { ok: true, services };
}

async function getScreenSize(serial) {
  if (String(serial).startsWith('DEMO-')) {
    return { ok: true, width: 1080, height: 2400, density: 480 };
  }
  const [sizeRes, densityRes] = await Promise.all([
    runAdb(['-s', String(serial), 'shell', 'wm', 'size'], { timeout: 5000 }),
    runAdb(['-s', String(serial), 'shell', 'wm', 'density'], { timeout: 5000 }),
  ]);
  let width = 1080;
  let height = 2400;
  let ok = false;
  if (sizeRes.ok) {
    const overrideMatch = sizeRes.stdout.match(/Override size:\s*(\d+)x(\d+)/i);
    const physicalMatch = sizeRes.stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    const m = overrideMatch || physicalMatch;
    if (m) {
      width = Number(m[1]);
      height = Number(m[2]);
      ok = true;
    }
  }
  let density = 480;
  if (densityRes.ok) {
    const ovD = densityRes.stdout.match(/Override density:\s*(\d+)/i);
    const phD = densityRes.stdout.match(/Physical density:\s*(\d+)/i);
    const dm = ovD || phD;
    if (dm) density = Number(dm[1]);
  }
  return { ok, width, height, density };
}

async function runShellCommand(serial, shellCmd) {
  return runAdb(['-s', String(serial), 'shell', String(shellCmd || '')], { timeout: 12000 });
}

async function getDeviceInfo(serial) {
  const [size, modelRes, brandRes, verRes] = await Promise.all([
    getScreenSize(serial),
    runAdb(['-s', String(serial), 'shell', 'getprop', 'ro.product.model'], { timeout: 4000 }),
    runAdb(['-s', String(serial), 'shell', 'getprop', 'ro.product.brand'], { timeout: 4000 }),
    runAdb(['-s', String(serial), 'shell', 'getprop', 'ro.build.version.release'], { timeout: 4000 }),
  ]);
  const model = (modelRes.stdout || '').trim() || 'Android Device';
  const brand = (brandRes.stdout || '').trim();
  const androidVersion = (verRes.stdout || '').trim();
  return {
    serial: String(serial),
    model,
    brand,
    displayName: brand && !model.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${model}` : model,
    androidVersion,
    screenWidth: size.width,
    screenHeight: size.height,
    density: size.density,
  };
}

/**
 * 确保设备屏幕是亮的（保持无线调试会话的活性）。
 *
 * 为什么需要：
 * vivo 这类机型在**熄屏一段时间后会自己关掉无线调试**（端口随之重置），
 * 设备就从 adb 里消失了 → 预览黑屏、跑测中断。
 * 而 `settings put system screen_off_timeout 2147483647` 在 vivo 上会被钳制
 * （读回仍是 1800000 = 30 分钟），`svc power stayon true` 又要求设备在充电
 * （测试机通常没插电）→ 两条常规路都失效。
 *
 * 可靠做法：定期发 `input keyevent KEYCODE_WAKEUP`（224）。
 * 这会重置系统的 user-activity 计时器 —— 只要每轮都发，屏幕就不会进入休眠，
 * 无线调试也就不会被系统回收。
 *
 * @returns {Promise<{ok:boolean, wasAsleep:boolean, error?:string}>}
 */
async function keepScreenAwake(serial) {
  const s = String(serial);
  try {
    const wake = await runAdb(
      ['-s', s, 'shell', 'dumpsys power | grep -oE "mWakefulness=[A-Za-z]+"'],
      { timeout: 6000 }
    );
    const state = (wake.stdout || '').trim();
    // 已经是 Awake 就什么都不做 —— 不打扰用户
    if (state && !/Asleep/.test(state)) {
      return { ok: true, wasAsleep: false };
    }
    const wakeRes = await runAdb(['-s', s, 'shell', 'input keyevent 224'], { timeout: 6000 });
    if (!wakeRes.ok) {
      return { ok: false, wasAsleep: true, error: (wakeRes.stderr || wakeRes.stdout || '').trim() };
    }
    return { ok: true, wasAsleep: true };
  } catch (err) {
    return { ok: false, wasAsleep: false, error: err?.message || String(err) };
  }
}

async function setKeepAlive(serial, enabled) {
  const s = String(serial);
  if (enabled) {
    // 关键：**不让屏幕自动熄灭**，并且**不让 Wi-Fi 在息屏后被挂起**。
    //
    // vivo 这类机器息屏后系统会直接关掉「无线调试」，端口随之重置，
    // 于是设备就从 adb 里消失了（预览黑屏、跑测中断）。
    // 只做 wifi_sleep_policy=2 + 关 Doze 不够 —— 屏幕一黑，无线调试照样被关。
    //
    // wifi_suspend_optimizations=0 是 Android 12+ 的关键项：
    // 默认（未设置）允许在息屏后**挂起 Wi-Fi** → TCP 连接断 → adb 掉线。
    // 设备上的 dumpsys wifi 能直接看到 `CMD_SET_SUSPEND_OPT_ENABLED 1`（挂起动作）。
    const [wifiRes, idleRes, timeoutRes, stayOnRes, suspendRes] = await Promise.all([
      runAdb(['-s', s, 'shell', 'settings', 'put', 'global', 'wifi_sleep_policy', '2'], { timeout: 6000 }),
      runAdb(['-s', s, 'shell', 'dumpsys', 'deviceidle', 'disable'], { timeout: 6000 }),
      runAdb(['-s', s, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', '2147483647'], {
        timeout: 6000,
      }),
      runAdb(['-s', s, 'shell', 'svc', 'power', 'stayon', 'true'], { timeout: 6000 }),
      runAdb(['-s', s, 'shell', 'settings', 'put', 'global', 'wifi_suspend_optimizations', '0'], {
        timeout: 6000,
      }),
    ]);
    const denied = (r) => /SecurityException|Permission denial|error:/i.test(`${r.stdout} ${r.stderr}`);
    const wifiOk = wifiRes.ok && !denied(wifiRes);
    const idleOk = idleRes.ok && !denied(idleRes);
    const timeoutOk = timeoutRes.ok && !denied(timeoutRes);
    const stayOnOk = stayOnRes.ok && !denied(stayOnRes);
    const suspendOk = suspendRes.ok && !denied(suspendRes);

    // ⚠ 关键：**读回**实际值，别只看命令返回码。
    // vivo 会把 screen_off_timeout 钳制到 1800000（30 分钟），
    // 写入返回「成功」但读回还是 30 分钟 —— 只看返回码会误报「屏幕不再自动熄灭 ✓」。
    let realTimeout = '';
    try {
      const back = await runAdb(
        ['-s', s, 'shell', 'settings get system screen_off_timeout'],
        { timeout: 6000 }
      );
      realTimeout = (back.stdout || '').trim();
    } catch {}
    const timeoutEffective = timeoutOk && /^\d+$/.test(realTimeout) && Number(realTimeout) >= 3600000;

    const parts = [];
    parts.push(wifiOk ? 'Wi-Fi 息屏不断连 ✓' : 'Wi-Fi 策略受限');
    parts.push(suspendOk ? '息屏不挂起 Wi-Fi ✓' : 'Wi-Fi 挂起限制');
    parts.push(idleOk ? 'Doze 打盹已关闭 ✓' : 'Doze 关闭受限');
    if (timeoutEffective) {
      parts.push('屏幕不再自动熄灭 ✓');
    } else if (realTimeout && /^\d+$/.test(realTimeout)) {
      // 被 ROM 钳制了 —— 用「唤醒保活」兜底（见 keepScreenAwake）
      const mins = Math.round(Number(realTimeout) / 60000);
      parts.push(`屏幕超时被系统限制为 ${mins} 分钟（改用唤醒保活兜底）`);
    } else {
      parts.push('屏幕超时设置受限（改用唤醒保活兜底）');
    }
    if (stayOnOk) parts.push('充电时保持常亮 ✓');
    parts.push('熄屏自动唤醒保活 ✓');
    parts.push('45s 无感心跳已开启 ✓');
    return {
      ok: true,
      wifiOk,
      idleOk,
      timeoutOk: timeoutEffective,
      timeoutReal: realTimeout,
      stayOnOk,
      message: `防休眠保活已开启（${parts.join(' · ')}）`,
    };
  } else {
    // 关闭时把屏幕超时恢复成系统默认（原来记的值优先）
    const restore = await readScreenOffTimeout(s);
    const idleRes = await runAdb(['-s', s, 'shell', 'dumpsys', 'deviceidle', 'enable'], { timeout: 6000 });
    const restored =
      restore && restore !== 'null' && restore !== 'undefined'
        ? await runAdb(
            ['-s', s, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', String(restore)],
            { timeout: 6000 }
          )
        : { ok: false };
    return {
      ok: true,
      message: idleRes.ok
        ? '已关闭防休眠保活，恢复系统默认 Doze 省电策略' +
          (restored.ok ? ' 与屏幕超时' : '（屏幕超时未能恢复）')
        : '已关闭防休眠保活（停止后台心跳）',
    };
  }
}

async function pingHeartbeat(serial) {
  const res = await runAdb(['-s', String(serial), 'shell', 'true'], { timeout: 3000 });
  return res.ok;
}

/** 读取当前的息屏超时（毫秒），用于跑完测试后恢复。 */
async function readScreenOffTimeout(serial) {
  const res = await runAdb(
    ['-s', String(serial), 'shell', 'settings', 'get', 'system', 'screen_off_timeout'],
    { timeout: 6000 }
  );
  const value = parseInt(String(res.stdout || '').trim(), 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 读取设备可用内存（KB）。
 */
async function readDeviceMemory(serial) {
  const res = await runAdb(['-s', String(serial), 'shell', 'cat', '/proc/meminfo'], { timeout: 6000 });
  if (!res.ok) return null;
  const text = String(res.stdout || '');
  const available = /MemAvailable:\s+(\d+)/i.exec(text);
  const total = /MemTotal:\s+(\d+)/i.exec(text);
  return {
    availableKb: available ? Number(available[1]) : null,
    totalKb: total ? Number(total[1]) : null,
  };
}

/**
 * 跑测试前的设备准备。
 *
 * 关键背景 1：Android 的「无线调试」在息屏一段时间后会被系统自动关闭
 * （部分机型默认开启「息屏后关闭无线调试」），表现为 adb 端口直接消失、设备变 offline。
 * 只做 wifi_sleep_policy / deviceidle 并不能阻止它 —— 必须让屏幕保持亮着。
 *
 * 关键背景 2：设备内存吃紧时，scrcpy server 会被 OOM 杀掉（表现为设备端 app_process
 * 直接 "Aborted"、会话连上了却一帧不发）。连续跑测后手机内存/swap 很容易被吃满，
 * 所以跑测前要先体检并回收。
 */
async function prepareDeviceForRun(serial) {
  const s = String(serial);
  const actions = [];
  const shell = async (label, args, timeout = 8000) => {
    const res = await runAdb(['-s', s, 'shell', ...args], { timeout });
    const output = `${res.stdout || ''}${res.stderr || ''}`;
    const denied = /SecurityException|Permission denial|Unknown command|error:/i.test(output);
    actions.push({ label, ok: res.ok && !denied, detail: denied ? output.trim().slice(0, 120) : '' });
    return res.ok && !denied;
  };

  const previousTimeout = await readScreenOffTimeout(s);

  // 1) 清理设备上残留的 scrcpy server（会占住屏幕编码器，导致新会话拿不到帧）
  //    pkill 没有匹配到进程时返回非 0，属于正常情况，不计入失败项
  await runAdb(['-s', s, 'shell', "pkill -f 'com.genymobile.scrcpy[.]Server'"], { timeout: 6000 });

  // 2) 内存体检：不够就先回收，避免 scrcpy 被 OOM 杀掉
  const memBefore = await readDeviceMemory(s);
  let memFreed = false;
  if (memBefore?.availableKb != null && memBefore.availableKb < 1.5 * 1024 * 1024) {
    await runAdb(['-s', s, 'shell', 'am', 'force-stop', 'com.tencent.mm'], { timeout: 6000 });
    await runAdb(['-s', s, 'shell', "pkill -f 'com.genymobile.scrcpy[.]Server'"], { timeout: 6000 });
    memFreed = true;
  }
  const memAfter = await readDeviceMemory(s);

  // 3) 回到桌面，保证每次跑测的起点一致
  await shell('回到桌面', ['input', 'keyevent', 'KEYCODE_HOME']);
  await shell('唤醒屏幕', ['input', 'keyevent', 'KEYCODE_WAKEUP']);
  await shell('解除锁屏', ['wm', 'dismiss-keyguard']);
  await shell('充电时保持常亮', ['svc', 'power', 'stayon', 'true']);
  await shell('延长息屏时间', ['settings', 'put', 'system', 'screen_off_timeout', '1800000']);
  await shell('Wi-Fi 息屏不断连', ['settings', 'put', 'global', 'wifi_sleep_policy', '2']);
  await shell('关闭 Doze', ['dumpsys', 'deviceidle', 'disable']);

  // 确认屏幕确实是亮的（Android 上 mWakefulness 取值是 Awake / Asleep / Dozing）
  const power = await runAdb(['-s', s, 'shell', 'dumpsys', 'power'], { timeout: 8000 });
  const screenAwake = /mWakefulness=(Awake|true)/i.test(String(power.stdout || ''));

  const failed = actions.filter((item) => !item.ok);
  const parts = actions.map((item) => `${item.label}${item.ok ? ' ✓' : ' ✗'}`);
  const memText = memAfter?.availableKb
    ? ` · 可用内存 ${(memAfter.availableKb / 1024 / 1024).toFixed(1)}G${memFreed ? '（已回收前台应用）' : ''}`
    : '';
  return {
    ok: failed.length === 0,
    screenAwake,
    previousTimeout,
    actions,
    memory: memAfter,
    message:
      `设备已就绪（${parts.join(' · ')}）` +
      (screenAwake ? ' · 屏幕常亮 ✓' : ' · 屏幕未唤醒（可能需要手动解锁）') +
      memText,
  };
}

/** 测试结束后恢复设备的息屏策略。 */
async function restoreDeviceAfterRun(serial, previousTimeout) {
  const s = String(serial);
  await runAdb(['-s', s, 'shell', 'svc', 'power', 'stayon', 'false'], { timeout: 6000 });
  if (previousTimeout) {
    await runAdb(
      ['-s', s, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', String(previousTimeout)],
      { timeout: 6000 }
    );
  }
  return { ok: true };
}

/**
 * 探活：某个 serial 现在真的能用吗？
 *
 * 为什么需要：
 *   `adb connect` 回「already connected」**不代表设备还在线** ——
 *   手机端关掉「无线调试」后，adb server 里仍留着连接记录，
 *   于是平台会以为重连成功（实测每 45 秒谎报一次），
 *   而 `adb devices` 里其实空无一物。
 *   所以凡是「以为连上了」的地方都要再探一次活。
 *
 * @param {string} serial
 * @returns {Promise<boolean>}
 */
async function probeAdbDevice(serial) {
  try {
    const res = await runAdb(['-s', String(serial), 'shell', 'echo ok'], { timeout: 8000 });
    return Boolean(res.ok && /ok/.test(res.stdout || ''));
  } catch {
    return false;
  }
}

/**
 * 设备掉线后自动重连。
 *
 * 为什么要这么多层：
 * vivo 这类机型会**周期性重启无线调试并换一个随机端口**
 * （实测 33325 → 41733 → 45773，每次间隔 18-20 分钟）。
 * 记录里的 ip:port 于是很快失效，直连必然失败。
 *
 * 三层策略：
 *   ① 用记录里的 ip:port 直连 —— 最快，端口没变时命中
 *   ② 用 **mDNS 实例名**直连 —— 实例名（adb-XXX._adb-tls-connect._tcp）
 *      **不含端口**，端口变了也认得出同一台设备；由 adb 自己解析当前端口
 *   ③ 扫 mDNS 服务列表拿到当前 ip:port 再连 —— 兜底
 *
 * ② 是关键：它把「端口变了」这个问题从根上消掉了。
 */
async function reconnectDevice(record) {
  if (!record) return { ok: false, message: '没有设备记录' };

  // ① mDNS 实例名直连 —— **抗端口变化**，放最前面
  //
  // 为什么优先：Android 无线调试的端口是手机端随机分配的，
  // vivo 等机型掉线重连时会换一个端口（实测 33325 → 41733 → 45773）。
  // 记下来的 ip:port 很可能已经过期，直连必然失败。
  // 而 mDNS 实例名（adb-XXX._adb-tls-connect._tcp）**不含端口**，
  // 由 adb 自己解析出当前端口 —— 永远有效。
  const instance = String(record.mdnsInstance || '').trim();  if (instance) {
    const mdnsSerial = instance.includes('._adb-tls-connect._tcp')
      ? instance
      : `${instance}._adb-tls-connect._tcp`;
    const res = await connectWifiByMdnsName(mdnsSerial);
    if (res.ok) {
      // ⚠ adb 的 transport 可能是「僵尸」：
      //   手机端已经关掉无线调试了，但 adb server 里还留着连接记录，
      //   `adb connect` 会回「already connected」—— 看着像成功，其实根本不通。
      //   （实测手机关掉无线调试后，平台每 45 秒就「自动重连成功」一次，
      //     而 adb devices 里其实空无一物。）
      //   所以必须**探活**，不通就强制断开重连，再不通才算失败。
      let alive = await probeAdbDevice(mdnsSerial);
      if (!alive) {
        await runAdb(['disconnect', mdnsSerial], { timeout: 6000 }).catch(() => {});
        await connectWifiByMdnsName(mdnsSerial).catch(() => {});
        alive = await probeAdbDevice(mdnsSerial);
      }
      if (!alive) {
        return {
          ok: false,
          endpoint: mdnsSerial,
          message:
            `连不上 ${mdnsSerial} —— 手机端的「无线调试」可能已关闭` +
            `（无线调试关闭时手机不广播 mDNS，adb 里也不会有它）`,
        };
      }
      // 拿当前真实端口（mDNS 列表里会有）
      let ip = record.ip || '';
      let port = record.port || 0;
      try {
        const mdns = await listMdnsServices();
        const svc = (mdns.services || []).find((s) => s.instance === instance);
        if (svc?.ip) ip = svc.ip;
        if (svc?.port) port = svc.port;
      } catch {}
      return {
        ok: true,
        endpoint: ip && port ? `${ip}:${port}` : mdnsSerial,
        ip,
        port,
        mdnsInstance: instance,
        via: 'mdns-name',
      };
    }
  }

  // ② 用记录里的 ip:port 直连
  if (record.ip && record.port) {
    const direct = await connectWifi(record.ip, record.port);
    if (direct.ok) {
      return { ok: true, endpoint: `${record.ip}:${record.port}`, ip: record.ip, port: record.port, via: 'ip-port' };
    }
  }

  // ③ 扫 mDNS 服务列表
  const mdns = await listMdnsServices();
  const services = (mdns.services || []).filter((item) => item.isConnectable);
  const target =
    services.find((item) => record.ip && item.ip === record.ip) ||
    services.find((item) => record.mdnsInstance && item.instance === record.mdnsInstance);
  if (target) {
    const res = await connectWifi(target.ip, target.port);
    if (res.ok) {
      return {
        ok: true,
        endpoint: target.endpoint,
        ip: target.ip,
        port: target.port,
        mdnsInstance: target.instance,
        via: 'mdns',
      };
    }
  }

  return {
    ok: false,
    message: '未找到该设备的无线调试端口 —— 手机可能已关闭「无线调试」或息屏后被系统自动关闭，请点亮解锁手机后重试',
  };
}

/** 检查设备当前是否在线（online = adb state 为 device）。 */
async function isDeviceOnline(serial) {
  const live = await listLiveDevices();
  if (!live.ok) return false;
  return (live.devices || []).some((item) => item.serial === String(serial) && item.state === 'device');
}

module.exports = {
  ADB_BIN,
  checkAdbInstalled,
  listLiveDevices,
  listMdnsServices,
  connectWifi,
  connectWifiByMdnsName,
  pairWifi,
  disconnectWifi,
  enableTcpip,
  captureScreenshot,
  performDeviceAction,
  runShellCommand,
  getScreenSize,
  getDeviceInfo,
  setKeepAlive,
  keepScreenAwake,
  pingHeartbeat,
  prepareDeviceForRun,
  restoreDeviceAfterRun,
  reconnectDevice,
  isDeviceOnline,
  readScreenOffTimeout,
  readDeviceMemory,
  generateDemoScreenSvg,
};
