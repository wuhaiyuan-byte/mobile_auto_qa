/**
 * iPhone 无线连接管理器。
 *
 * 平台原本要求「用户自己在 Mac + Xcode 里跑 WebDriverAgent，再手填 IP:8100」。
 * 但 iOS 的 WDA 只绑设备回环，Wi-Fi 直连 8100 会被丢 SYN
 * （见 vendor/wda-remote-min/README.md「为什么必须建隧道」）。
 * 唯一通路是 CoreDevice 隧道。
 *
 * 这里不重造轮子：直接复用 vendor/wda-remote-min 里已经验证过的方案 ——
 *   sudo bash wifi.sh   →  建内核 TUN + 通过隧道起 WDA runner + 等就绪
 * 之后设备在主机上表现为一个真实可路由的 IPv6（TUN 侧 ::2 是本机，::1 是设备），
 * 所以平台侧可以直接连 http://[fdXX::1]:8100，无需任何额外中继。
 *
 * 地址推算规则与包里的 wda-http.py 保持一致：
 *   `ip -6 addr show` 里匹配 `inet6 (fd[0-9a-f:]+)::2/\d+` → 设备侧是同前缀的 ::1
 *
 * 连接生命周期：
 *   start()  →  拉起 wifi.sh（常驻） → 解析出 WDA 地址 → ready
 *   stop()   →  结束进程，隧道随之拆除
 */
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

const VENDOR_DIR = path.join(__dirname, '..', 'vendor', 'wda-remote-min');
const WIFI_SH = path.join(VENDOR_DIR, 'wifi.sh');
const FIND_DEVICE_SH = path.join(VENDOR_DIR, 'find-device.sh');
// mDNS 不可靠时的回退：按 mobdev2 端口（62078）扫本机所在网段
const SCAN_IOS_SCRIPT = path.join(__dirname, '..', 'deploy', 'scan-ios.py');

// pymobiledevice3 的解释器：优先用已装好的 venv
function resolvePmdPython() {
  const candidates = [
    process.env.PYMOBILEDEVICE3_PYTHON,
    path.join(os.homedir(), '.venvs', 'pymobiledevice3', 'bin', 'python'),
    path.join(os.homedir(), '.venv-pymobiledevice3', 'bin', 'python'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return 'python3';
}

function resolvePmdBin() {
  const candidates = [
    process.env.PYMOBILEDEVICE3_BIN,
    path.join(os.homedir(), '.venvs', 'pymobiledevice3', 'bin', 'pymobiledevice3'),
    path.join(os.homedir(), '.venv-pymobiledevice3', 'bin', 'pymobiledevice3'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return null;
}

/** 配对记录是否就位（没有它连不上设备） */
function hasPairingRecord(udid) {
  const dirs = [
    path.join(os.homedir(), '.local', 'share', 'pymobiledevice3'),
    path.join(os.homedir(), '.pymobiledevice3'),
    path.join(VENDOR_DIR, 'pair-record'),
  ];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.plist'));
      if (!udid) {
        if (files.length) return { ok: true, udid: files[0].replace(/\.plist$/, ''), path: path.join(dir, files[0]) };
        continue;
      }
      const hit = files.find((f) => f.replace(/\.plist$/, '') === udid);
      if (hit) return { ok: true, udid, path: path.join(dir, hit) };
    } catch {}
  }
  return { ok: false, udid: udid || null, path: null };
}

/** 列出已配对的设备（从配对记录反推） */
function listPairedDevices() {
  const out = new Map();
  const dirs = [
    path.join(os.homedir(), '.local', 'share', 'pymobiledevice3'),
    path.join(os.homedir(), '.pymobiledevice3'),
    path.join(VENDOR_DIR, 'pair-record'),
  ];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.plist'))) {
        const udid = f.replace(/\.plist$/, '');
        if (!out.has(udid)) out.set(udid, { udid, recordPath: path.join(dir, f) });
      }
    } catch {}
  }
  return Array.from(out.values());
}

/**
 * 从 `ip -6 addr show` 推算隧道内设备地址。
 * 与 vendor/wda-remote-min/wda-http.py 的 discover_host 同一规则：
 * TUN 接口的 ::2 是本机侧，同前缀的 ::1 就是设备侧。
 */
function detectTunnelDeviceAddress() {
  try {
    const out = require('child_process').execFileSync('ip', ['-6', 'addr', 'show'], {
      encoding: 'utf8',
      timeout: 4000,
    });
    const m = out.match(/inet6 (fd[0-9a-f:]+)::2\/\d+/);
    if (m) return m[1] + '::1';
  } catch {}
  return null;
}

/**
 * 一个正在运行的无线连接。
 */
class WirelessConnection extends EventEmitter {
  constructor(options) {
    super();
    this.id = `ioswifi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.host = String(options.host || '').trim();
    this.udid = options.udid || null;
    this.bundle = options.bundle || 'com.wuhy.wda.runner.xctrunner';

    this.state = 'idle'; // idle | starting | ready | error | stopped
    this.progress = []; // 面向用户的一行行进展说明
    this.error = null;
    this.wdaHost = null; // 形如 [fd00::1]
    this.wdaPort = 8100;
    this.deviceAddress = null;

    this._child = null;
    this._stopped = false;
    this._sudoHinted = false;
  }

  _say(line) {
    this.progress.push(line);
    this.emit('progress', line);
  }

  _setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('state', { state, error });
  }

  async start() {
    if (!this.host) {
      this._setState('error', '请填写 iPhone 的 Wi-Fi IP 地址');
      throw new Error(this.error);
    }

    const pairing = hasPairingRecord(this.udid);
    if (!pairing.ok) {
      this._setState('error', '这台主机还没有该 iPhone 的配对记录，无法建立无线连接');
      throw new Error(this.error);
    }
    this.udid = this.udid || pairing.udid;

    this._setState('starting');
    this._say(`正在通过 Wi-Fi 连接 ${this.host}…`);

    try {
      await this._startTunnel();
    } catch (err) {
      // 失败必须落到状态上，否则前端会一直停在「连接中」
      await this._cleanup();
      this._setState('error', err?.message || '无线连接失败');
      throw err;
    }

    this._setState('ready');
    return this.info();
  }

  /**
   * 拉起 vendor 的 wifi.sh（需要 root —— 只内核 TUN 这一处要）。
   *
   * wifi.sh 会依次完成：建隧道 → 通过隧道起 WDA runner → 轮询等就绪，
   * 最后打印「WDA 地址 : http://[ADDR]:8100」。我们直接解析这个地址。
   *
   * root 的取得方式：平台服务本身通常就是 root 跑的（这时直接执行）；
   * 否则用 sudo 提权。wifi.sh 内部还有一处 sudo —— 在 root 下是空操作。
   */
  async _startTunnel() {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    this._say(isRoot ? '正在建立无线隧道…' : '正在建立无线隧道（需要 root 权限，正在提权）…');

    const python = resolvePmdPython();
    const pmdBin = resolvePmdBin();
    const cmd = isRoot ? 'bash' : 'sudo';

    // sudo 必须带 -E：wifi.sh 内部还有一层 sudo，且它靠 WDA_PYTHON /
    // WDA_PMD 环境变量定位 pymobiledevice3 —— 不保留环境就会退回脚本里的
    // 写死路径，在别的机器上必然失败。
    const args = cmd === 'sudo' ? ['-E', 'bash', WIFI_SH] : ['bash', WIFI_SH];
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      // 独立进程组：wifi.sh 会再拉起 tun-wifi.py（孙进程）。
      // 只杀 wifi.sh 的话，SIGKILL 来不及跑它的 trap，孙进程就变孤儿了 ——
      // 隧道进程还在跑，但平台以为已经停了，设备侧的 CoreDeviceProxy 还被占着。
      detached: true,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        WDA_DEVICE_HOST: this.host,
        WDA_XCTRUNNER: this.bundle,
        // 每条隧道一份独立的日志 —— wifi.sh 默认写死 /tmp/tun-wifi.log，
        // 两台设备同时建隧道时会互相覆盖，双方都读到对方的地址，
        // 结果是一台通一台不通（画面随机黑屏）。
        WDA_TUN_LOG: `/tmp/autoqa-tun-${this.id}.log`,
        // 覆盖脚本里写死的解释器路径（换机器/换 venv 时也能用）
        ...(python ? { WDA_PYTHON: python } : {}),
        ...(pmdBin ? { WDA_PMD: pmdBin } : {}),
      },
    });
    this._child = child;

    // 隧道进程随时可能死（设备息屏、锁屏、网络抖动、被系统回收）。
    // 不盯着的话，这个连接会一直假装「已就绪」，而地址早就连不上了 ——
    // 设备列表会显示在线、点进去却是黑屏。
    child.on('exit', (code, signal) => {
      if (this._stopped) return;
      this._child = null;
      const reason =
        signal === 'SIGKILL' || signal === 'SIGTERM'
          ? '隧道进程被结束'
          : `隧道进程退出（code ${code}）`;
      this._setState('error', `${reason} —— 请重建无线隧道`);
      this.emit('died', reason);
    });

    const address = await new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('隧道建立超时（90s）')), 90000);
      let settled = false;
      // WDA 是否真的就绪 —— wifi.sh 的「WDA 地址 : ...」那行是**无条件打印**的
      // （不管 WDA 起没起来都会打印），只有「✅ WDA 就绪」才代表它真的活了。
      // 之前只看地址行 → 隧道通了但 WDA 没起也判成功 →
      // 后面读设备信息连不上 → 设备存不进去 → 「iPhone 加不进去」。
      let wdaReady = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };

      child.stdout.on('data', (buf) => {
        buffer += buf.toString();
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const text = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!text) continue;

          if (/WDA\s*就绪/.test(text)) {
            wdaReady = true;
            this._say('WebDriverAgent 已就绪');
            continue;
          }

          // wifi.sh 最后的地址块：「WDA 地址 : http://[fd00::1]:8100」
          const m = text.match(/WDA\s*地址\s*:\s*(\S+)/);
          if (m) {
            if (wdaReady) {
              done(resolve, m[1]);
            } else {
              // 隧道建好了，但 WDA 没起来 —— 最常见的原因是设备锁屏
              // （iOS 要求解锁才能启动 XCTest/WDA runner）
              done(
                reject,
                new Error(
                  '无线隧道已建立，但 WebDriverAgent 没能启动。' +
                    '最常见的原因是设备处于锁屏状态 —— iOS 要求解锁后才能启动 WDA。' +
                    '请点亮并解锁 iPhone 后重试。'
                )
              );
            }
            return;
          }
          // 隧道失败时 wifi.sh 会打印「!! ...」
          if (/^!!/.test(text)) {
            done(reject, new Error(text.replace(/^!!\s*/, '').slice(0, 160)));
            return;
          }
          // 中途的进度提示
          if (/^==>/.test(text)) this._say(text.replace(/^==>\s*/, '').slice(0, 120));
        }
      });

      // stderr 单独累积：exit 可能先于 stderr 事件到达，判定要等两者都齐
      let stderrText = '';
      child.stderr.on('data', (b) => {
        const text = String(b).trim();
        if (!text) return;
        stderrText += `\n${text}`;
        const last = text.split('\n').slice(-1)[0].slice(0, 160);
        this._say(`[隧道] ${last}`);
        if (/sudo|no new privileges|permission denied/i.test(text) && !this._sudoHinted) {
          this._sudoHinted = true;
          this._say('提示：建立内核隧道需要 root 权限。请用有 sudo 权限的账号启动平台服务。');
        }
      });

      child.on('error', (err) => {
        done(reject, new Error(`无法启动隧道：${err.message}`));
      });
      child.on('exit', (code) => {
        // 隧道进程退出通常就是 sudo 不可用 —— 给一句用户看得懂的话
        const sudoIssue =
          this._sudoHinted ||
          /no new privileges|not in the sudoers|permission denied/i.test(stderrText);
        const detail = sudoIssue
          ? '建立无线隧道需要 root 权限。请用有 sudo 权限的账号启动平台服务后重试。'
          : `隧道进程意外退出（code ${code}）。请确认 iPhone 已解锁、已开启「无线连接」，且与本机同一 Wi-Fi。`;
        done(reject, new Error(detail));
      });
    });

    // 地址形如 http://[fd00::1]:8100
    let host = address;
    let port = 8100;
    const urlMatch = address.match(/^(?:https?:\/\/)?\[([^\]]+)\](?::(\d+))?/);
    if (urlMatch) {
      host = `[${urlMatch[1]}]`;
      port = Number(urlMatch[2]) || 8100;
    }
    this.deviceAddress = host.replace(/^\[|\]$/g, '');
    this.wdaHost = host;
    this.wdaPort = port;
    this._say(`WDA 已就绪：${this.wdaHost}:${this.wdaPort}`);

    // 起一个本地代理指向这台设备的 WDA。
    // 作用：把 Midscene 的 WebDriver 请求超时从硬编码的 30 秒压到 10 秒
    // （实测 iOS 上 getWindowSize 正常 0.5s，30 秒是偶发卡死时的兜底，
    //   一旦触发就是「30 秒 + 重试 30 秒」，一个动作吃掉一分钟）。
    // 提前起好，跑测时就直接能用（否则第一次会回退直连）。
    try {
      const proxy = require('./iosWdaProxy');
      proxy
        .ensureIosWdaProxy(this.deviceAddress || this.wdaHost, this.wdaPort)
        .then((p) => {
          if (p) this._say(`已启用 WDA 请求代理（超时 ${p.timeoutMs}ms）：${p.baseUrl}`);
        })
        .catch(() => {});
    } catch {}

    // 把这条连接登记给代理层 —— 隧道重建后地址会变，
    // 代理靠这个映射把请求转到**当前**地址，而不是死绑旧地址。
    try {
      const proxy = require('./iosWdaProxy');
      proxy.registerConnectionTarget(this.udid, this.deviceAddress || this.wdaHost, this.wdaPort);
    } catch {}

    // 兜底：wifi.sh 的输出若没解析出来，用与 wda-http.py 相同规则反推
    if (!this.deviceAddress) {
      const detected = detectTunnelDeviceAddress();
      if (detected) {
        this.deviceAddress = detected;
        this.wdaHost = `[${detected}]`;
        this._say(`已从 TUN 接口推算设备地址：${this.wdaHost}`);
      }
    }
  }

  info() {
    return {
      id: this.id,
      host: this.host,
      udid: this.udid,
      state: this.state,
      wdaHost: this.wdaHost,
      wdaPort: this.wdaPort,
      deviceAddress: this.deviceAddress,
      progress: this.progress,
      error: this.error,
    };
  }

  async _cleanup() {
    const child = this._child;
    this._child = null;
    if (!child) return;

    // ⚠ 必须按**进程树**杀，不能只杀进程组。
    // wifi.sh 内部还有一层 `sudo -E python tun-wifi.py`，而 sudo 会给自己的子命令
    // 开新的进程组 —— 所以 `process.kill(-pgid)` 只杀得到外层 sudo/bash，
    // 内层的 tun-wifi.py 会活下来变成**孤儿隧道**：
    //   - 它继续占着设备的 CoreDeviceProxy
    //   - 和平台新建的隧道互相踩（同设备两条隧道，第二条必然不通）
    // 这正是「iPad 时好时坏 / iPhone 连不上」的根因。
    const pids = await collectProcessTree(child.pid);
    const killAll = (signal) => {
      // 先杀子孙、再杀自己（子孙在前，避免它被父进程带走后失控）
      for (const pid of [...pids].reverse()) {
        try {
          process.kill(pid, signal);
        } catch {}
      }
      try {
        child.kill(signal);
      } catch {}
    };

    killAll('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 800));
    killAll('SIGKILL');

    // 兜底：按「隧道脚本 + 目标 IP」精确清掉可能残留的进程
    // （正则加了 $ 结尾，避免 192.168.3.4 误伤 192.168.3.40）
    try {
      const escaped = String(this.host).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      execFile('pkill', ['-f', `tun-wifi\\.py ${escaped}$`], { timeout: 5000 });
    } catch {
      /* 没有残留就算了 */
    }
    // 顺手删掉这条隧道的日志文件
    try {
      fs.unlinkSync(`/tmp/autoqa-tun-${this.id}.log`);
    } catch {
      /* 可能还没生成 */
    }
  }

  async stop() {
    if (this._stopped) return;
    this._stopped = true;
    await this._cleanup();
    this._setState('stopped');
  }
}

/** 活跃连接表 */
const connections = new Map();

function getConnection(id) {
  return connections.get(id) || null;
}

function listConnections() {
  // 顺带清掉已经死掉的连接 —— 隧道进程没了的连接留着只会让人以为还有几条隧道。
  // ⚠ 必须先真正停掉它（连同进程），不能只把表项删了 ——
  //    只删表项会留下还在跑的孤儿隧道，占着设备还让列表显示不出来。
  for (const [id, c] of connections) {
    if (c.state === 'error' || c.state === 'stopped') {
      connections.delete(id);
      c.stop().catch(() => {});
    }
  }
  return Array.from(connections.values()).map((c) => c.info());
}

/**
 * 收集一个进程及其所有子孙的 PID。
 *
 * 为什么不能只靠进程组：wifi.sh 内部还有一层 sudo，而 sudo 会给自己的子命令
 * 开新的进程组 —— 组杀漏掉孙进程，tun-wifi.py 会活下来变成孤儿隧道。
 */
function collectProcessTree(rootPid) {
  return new Promise((resolve) => {
    if (!rootPid) {
      resolve([]);
      return;
    }
    let out = '';
    try {
      out = execFileSync('ps', ['-eo', 'pid=,ppid='], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve([rootPid]);
      return;
    }

    // pid -> 子 pid 列表
    const children = new Map();
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }

    const result = [];
    const seen = new Set();
    const walk = (pid) => {
      if (seen.has(pid)) return;
      seen.add(pid);
      result.push(pid);
      for (const kid of children.get(pid) || []) walk(kid);
    };
    walk(rootPid);
    resolve(result);
  });
}

/**
 * 找出某台设备已有的连接。
 *
 * 限制是**每台设备一条**：同一台 iOS 设备的 CoreDeviceProxy 是独占的，
 * 重建隧道前必须先把旧的那条拆掉，否则：
 *   - 隧道越积越多（每重连一次多一条）
 *   - 新旧隧道互相踩，记录里的地址指向一条已经死掉的隧道
 *
 * ⚠ 注意：**不同设备之间是可以同时连的**（实测 iPhone + iPad 两条隧道并存、
 * 各自独立前缀、互不影响）。不要把限制理解成「全局只能一条」。
 */
function findByUdid(udid) {
  if (!udid) return null;
  // 取**最新**的那条 —— Map 按插入序遍历，最后插入的才是当前这条。
  // （之前取第一个匹配，会把刚建好的新连接当成「旧的」而误停 —— 那正是
  //   「新增 iPhone 连不上」的根因。）
  let hit = null;
  for (const c of connections.values()) {
    if (c.udid === udid && c.state !== 'stopped' && c.state !== 'error') hit = c;
  }
  return hit;
}

/**
 * 找出某条活跃连接对应的 WDA 地址。
 *
 * iOS 的隧道地址每次重建都会变，所以运行时（截图/投屏/点击）不能只认
 * serial 里的地址 —— 隧道重建后那个地址已经废了。
 * 用隧道地址反查活跃连接，拿到当前真正能用的那个。
 */
function findByWdaHost(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h) return null;
  let hit = null;
  for (const c of connections.values()) {
    if (!c.wdaHost) continue;
    if (String(c.wdaHost).replace(/^\[|\]$/g, '') === h) hit = c;
  }
  return hit;
}

/**
 * 清理服务重启后遗留的孤儿隧道进程。
 *
 * 隧道是 wifi.sh 拉起的独立进程 —— 服务重启（systemd restart）不会带走它，
 * 结果就是：平台内存里没有这条隧道，但设备侧还占着 CoreDeviceProxy，
 * 这时候再连同一台设备就会撞车（每台设备只能有一条隧道）。
 */
async function cleanupOrphanTunnels() {
  const killed = [];
  for (const pattern of ['tun-wifi.py', 'wda-remote-min/wifi.sh']) {
    try {
      await new Promise((resolve) => {
        execFile(
          'pkill',
          ['-f', pattern],
          { timeout: 8000 },
          (err) => {
            // pkill 没匹配到时退出码是 1 —— 那不是错误
            if (!err) killed.push(pattern);
            resolve();
          }
        );
      });
    } catch {
      /* 忽略 */
    }
  }
  if (killed.length) {
    console.log(`[AutoQA] 已清理 ${killed.length} 条遗留的无线隧道进程`);
  }
  return killed;
}

/**
 * 幂等地确保某台设备有一条可用连接。
 *
 * 自动重连靠它 —— 定时器每轮调一次：
 *   - 已有活跃连接 → 直接用（不重复建）
 *   - 没有 → 建一条（并先拆掉同设备的旧连接）
 *
 * 带退避：iPhone 息屏会关无线连接，如果一直失败就一直重试会把
 * 设备和网络拖垮 —— 所以同一台设备失败后要等一段时间再试。
 */
const reconnectBackoffMs = 90000;
const lastAttemptAt = new Map(); // udid -> { at, failed }

// 同一台设备的建隧道动作必须串行 ——
// 守护器和手动连接可能同时触发，各自建一条隧道就会互相踩。
const udidLocks = new Map();

async function withUdidLock(udid, fn) {
  const prev = udidLocks.get(udid) || Promise.resolve();
  let release;
  const next = new Promise((r) => {
    release = r;
  });
  udidLocks.set(udid, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (udidLocks.get(udid) === next) udidLocks.delete(udid);
  }
}

async function ensureConnection({ udid, host, bundle }) {
  if (!udid || !host) return { ok: false, reason: 'missing-info' };
  return withUdidLock(udid, () => ensureConnectionLocked({ udid, host, bundle }));
}

async function ensureConnectionLocked({ udid, host, bundle }) {

  const existing = findByUdid(udid);
  if (existing) {
    // 已经在建或已就绪 → 不动它
    if (existing.state === 'ready' || existing.state === 'starting' || existing.state === 'idle') {
      return { ok: true, connection: existing, created: false };
    }
  }

  // 退避：刚失败过就别急着再试
  const last = lastAttemptAt.get(udid);
  if (last?.failed && Date.now() - last.at < reconnectBackoffMs) {
    return { ok: false, reason: 'backoff', connection: existing || null };
  }
  if (last && !last.failed && Date.now() - last.at < 5000) {
    return { ok: false, reason: 'too-soon', connection: existing || null };
  }
  // 用户刚手动取消过 → 别急着又拉起来
  if (isSuppressed(udid)) {
    return { ok: false, reason: 'suppressed', connection: existing || null };
  }

  // 先拆这台设备的旧隧道（每台设备只能有一条）
  await stopByUdid(udid);

  const conn = new WirelessConnection({ host, udid, bundle });
  connections.set(conn.id, conn);
  lastAttemptAt.set(udid, { at: Date.now(), failed: false });

  conn
    .start()
    .then(() => {
      lastAttemptAt.set(udid, { at: Date.now(), failed: false });
    })
    .catch((err) => {
      lastAttemptAt.set(udid, { at: Date.now(), failed: true });
      console.log(`[AutoQA] 自动重连 ${udid} 失败：${err?.message || err}`);
    });

  return { ok: true, connection: conn, created: true };
}

/** 拆掉某台设备的旧连接（重建隧道前调用） */
async function stopByUdid(udid, options = {}) {
  // ⚠ 要把**这台设备的所有**连接都停掉 —— 只停最新的一条的话，
  // 其余的连接只会被从表里删掉，隧道进程却还活着 → 孤儿隧道 → 互相踩。
  const targets = [];
  for (const [id, c] of connections) {
    if (c.udid === udid) targets.push(c);
  }
  for (const c of targets) {
    connections.delete(c.id);
    await c.stop().catch(() => {});
  }
  // 用户主动取消 → 抑制一段时间的自动重连，
  // 否则守护器会立刻把它拉起来，等于「取消」没生效
  if (options.manual && targets.length) {
    suppressedUntil.set(udid, Date.now() + MANUAL_SUPPRESS_MS);
  }
  return targets[0] || null;
}

/** 手动取消后，多久之内不自动重连 */
const MANUAL_SUPPRESS_MS = 5 * 60 * 1000;
const suppressedUntil = new Map();

/** 这台设备是否被手动抑制了自动重连 */
function isSuppressed(udid) {
  const until = suppressedUntil.get(udid);
  if (!until) return false;
  if (Date.now() > until) {
    suppressedUntil.delete(udid);
    return false;
  }
  return true;
}

/** 清理所有连接（服务退出时用） */
async function stopAll() {
  const list = Array.from(connections.values());
  connections.clear();
  await Promise.all(list.map((c) => c.stop().catch(() => {})));
}

/**
 * 扫描局域网里的 Apple 设备。
 *
 * 两条路：
 *   1. mDNS（avahi-browse）—— 快，但很多网络环境里被 AP 隔离 / 防火墙挡掉
 *   2. 端口扫描（62078 = mobdev2，只有 iPhone 开）—— 稳，只要三层可达就能找到
 *
 * 实测：mDNS 收不到时，端口扫描在 1.7 秒内找到了 4 台设备。
 * 所以 mDNS 失败时自动回退到端口扫描，别让用户去路由器后台翻 IP。
 *
 * 返回 [{ ip, name, port }]。
 */
function scanLocalDevices() {
  return new Promise((resolve) => {
    const hasAvahi = (() => {
      try {
        return require('child_process').execFileSync('which', ['avahi-browse'], {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim().length > 0;
      } catch {
        return false;
      }
    })();

    // mDNS 路径
    const runMdns = () =>
      new Promise((done) => {
        if (!hasAvahi) {
          done({ ok: false, devices: [], reason: 'no-avahi' });
          return;
        }
        execFile('bash', [FIND_DEVICE_SH], { timeout: 40000 }, (err, stdout) => {
          const text = String(stdout || '');
          const out = [];
          for (const line of text.split('\n')) {
            const m = line.match(/IP=(\S+)\s+name=(.*?)\s+port=(\d+)/);
            if (m) out.push({ ip: m[1], name: m[2].trim(), port: Number(m[3]) || 0 });
          }
          if (out.length) {
            done({ ok: true, devices: out });
            return;
          }
          done({ ok: false, devices: [], reason: err ? 'mdns-failed' : 'mdns-empty' });
        });
      });

    // 端口扫描回退
    const runPortScan = () =>
      new Promise((done) => {
        execFile(
          'python3',
          [SCAN_IOS_SCRIPT, '--timeout', '0.4'],
          { timeout: 120000 },
          (err, stdout) => {
            const ips = String(stdout || '')
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => /^\d+\.\d+\.\d+\.\d+$/.test(l));
            done({
              ok: ips.length > 0,
              devices: ips.map((ip) => ({ ip, name: `iPhone (${ip})`, port: 62078 })),
              reason: err ? 'scan-failed' : 'scan-empty',
            });
          }
        );
      });

    runMdns().then(async (mdns) => {
      // 端口扫描总是跑 —— mDNS 经常只报一半（实测 4 台里只报了 1 台），
      // 而端口扫描能扫全（62078 是 iPhone 专属端口）。
      const scan = await runPortScan();

      // 合并：mDNS 提供设备名，端口扫描保证不漏
      const byIp = new Map();
      for (const d of scan.devices) byIp.set(d.ip, { ...d, name: '' });
      for (const d of mdns.devices) {
        const prev = byIp.get(d.ip);
        byIp.set(d.ip, { ip: d.ip, port: d.port || 62078, name: d.name || (prev ? prev.name : '') });
      }
      const devices = Array.from(byIp.values()).sort((a, b) =>
        a.ip.localeCompare(b.ip, undefined, { numeric: true })
      );

      if (devices.length) {
        const viaScan = devices.length - mdns.devices.filter((d) => byIp.has(d.ip)).length;
        resolve({
          ok: true,
          devices,
          message:
            viaScan > 0
              ? `找到 ${devices.length} 台 Apple 设备（mDNS 少报了 ${viaScan} 台，已用端口扫描补全）`
              : `找到 ${devices.length} 台 Apple 设备`,
        });
        return;
      }
      resolve({
        ok: false,
        devices: [],
        message:
          mdns.reason === 'no-avahi'
            ? '未安装 avahi-utils 且端口扫描也没找到设备。请手动填写 iPhone 的 Wi-Fi IP。'
            : '没扫到设备。可能是 iPhone 不在本机所在网段 —— 请手动填写它的 Wi-Fi IP（不影响使用）。',
      });
    });
  });
}

module.exports = {
  WirelessConnection,
  connections,
  getConnection,
  listConnections,
  findByUdid,
  findByWdaHost,
  ensureConnection,
  stopByUdid,
  isSuppressed,
  cleanupOrphanTunnels,
  stopAll,
  listPairedDevices,
  hasPairingRecord,
  scanLocalDevices,
  detectTunnelDeviceAddress,
  resolvePmdPython,
  resolvePmdBin,
};
