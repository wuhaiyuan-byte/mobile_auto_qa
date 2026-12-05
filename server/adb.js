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

async function setKeepAlive(serial, enabled) {
  const s = String(serial);
  if (enabled) {
    const [wifiRes, idleRes] = await Promise.all([
      runAdb(['-s', s, 'shell', 'settings', 'put', 'global', 'wifi_sleep_policy', '2'], { timeout: 6000 }),
      runAdb(['-s', s, 'shell', 'dumpsys', 'deviceidle', 'disable'], { timeout: 6000 }),
    ]);
    const wifiOk = wifiRes.ok && !/SecurityException|Permission denial|error:/i.test(`${wifiRes.stdout} ${wifiRes.stderr}`);
    const idleOk = idleRes.ok && !/SecurityException|Permission denial|error:/i.test(`${idleRes.stdout} ${idleRes.stderr}`);
    const parts = [];
    parts.push(wifiOk ? 'Wi-Fi 息屏不断连 ✓' : 'Wi-Fi 策略受限');
    parts.push(idleOk ? 'Doze 打盹已关闭 ✓' : 'Doze 关闭受限');
    parts.push('45s 无感心跳已开启 ✓');
    return {
      ok: true,
      wifiOk,
      idleOk,
      message: `防休眠保活已开启（${parts.join(' · ')}）`,
    };
  } else {
    const idleRes = await runAdb(['-s', s, 'shell', 'dumpsys', 'deviceidle', 'enable'], { timeout: 6000 });
    return {
      ok: true,
      message: idleRes.ok
        ? '已关闭防休眠保活，并恢复系统默认 Doze 省电策略'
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
 * 设备掉线后自动重连。
 * 先用记录里的 ip:port 直连；端口变了（手机重开无线调试会随机换端口）就用 mDNS 重新发现。
 */
async function reconnectDevice(record) {
  if (!record) return { ok: false, message: '没有设备记录' };

  if (record.ip && record.port) {
    const direct = await connectWifi(record.ip, record.port);
    if (direct.ok) {
      return { ok: true, endpoint: `${record.ip}:${record.port}`, ip: record.ip, port: record.port, via: 'ip-port' };
    }
  }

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
  pairWifi,
  disconnectWifi,
  enableTcpip,
  captureScreenshot,
  performDeviceAction,
  runShellCommand,
  getScreenSize,
  getDeviceInfo,
  setKeepAlive,
  pingHeartbeat,
  prepareDeviceForRun,
  restoreDeviceAfterRun,
  reconnectDevice,
  isDeviceOnline,
  readScreenOffTimeout,
  readDeviceMemory,
  generateDemoScreenSvg,
};
