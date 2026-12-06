/**
 * iOS WDA 反向代理 —— 用来**控制 WebDriver 请求超时**。
 *
 * 为什么要代理：
 *   Midscene 的 WebDriver 客户端超时**硬编码 30 秒**，
 *   而且没有任何环境变量/配置可以改（`IOSWebDriverClient` 的构造里
 *   根本没把 timeout 传下去）。
 *   实测 iOS 上 `getWindowSize` 正常只要 0.5 秒、截图 1 秒 ——
 *   30 秒超时是**偶发卡死**时的兜底，但一旦触发就是
 *   「等 30 秒 + 重试再等 30 秒 = 60 秒」，一个动作就吃掉一分钟。
 *   （实测有次盲测 103 个动作，其中大半栽在这上面。）
 *
 * 代理做什么：
 *   ① 把请求超时**从 30 秒压到 10 秒**（正常操作最慢 1.5 秒，余量 6.7 倍）
 *   ② 记录慢请求，便于诊断「到底是哪一步卡住」
 *
 * 怎么集成：
 *   Midscene 的 YAML 支持 `ios.wdaBaseUrl`（完整 base URL），
 *   于是让 **WDA 走代理、MJPEG 直连**：
 *     ios:
 *       wdaBaseUrl:  http://127.0.0.1:<代理端口>
 *       wdaMjpegUrl: http://[<ipv6>]:9100
 *   （注意 schema 校验：wdaBaseUrl 与 wdaHost/wdaPort 互斥，
 *     wdaMjpegUrl 与 wdaMjpegPort 互斥。）
 */

const http = require('http');

/** 请求超时（毫秒）。正常操作最慢 ~1.5s，这里留 6 倍余量。 */
const DEFAULT_TIMEOUT_MS = 10000;
/** 超过这个耗时就记一条慢请求日志 */
const SLOW_REQUEST_MS = 3000;

/** key: `${host}:${port}` -> { server, localPort, targetHost, targetPort, timeoutMs, slow: [] } */
const proxies = new Map();

/**
 * UDID → 当前 WDA 地址的映射。
 *
 * iOS 隧道重建后地址会变（实测 fd25:… → fdb5:… → fda7:…），
 * 代理如果死绑一个地址，隧道一重建就全部请求 ENETUNREACH。
 * 连接建立时登记一次，之后地址变了再更新 —— 代理就能一直跟着走。
 */
const connectionTargets = new Map(); // udid -> { host, port, at }

/**
 * 登记一台设备的当前 WDA 地址。
 * @param {string} udid
 * @param {string} host
 * @param {number} port
 */
function registerConnectionTarget(udid, host, port) {
  const u = String(udid || '').trim();
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!u || !h) return;
  connectionTargets.set(u, { host: h, port: Number(port) || 8100, at: Date.now() });
}

/**
 * 代理的**稳定身份**。
 *
 * 之前用地址做 key，但 iOS 隧道重建后地址会变 → 每次都变成「新代理」，
 * 旧代理堆积、而且 buildMidsceneBlocks 按地址查会查不到。
 * 改成按 **UDID** 归一 —— 同一台设备永远共用一个代理，
 * 地址变了代理内部自己跟上（resolveCurrentWdaTarget）。
 */
function proxyKeyFor(host, port) {
  const raw = String(host || '').trim().replace(/^\[|\]$/g, '');
  try {
    const iosWireless = require('./iosWireless');
    const list = iosWireless.listConnections ? iosWireless.listConnections() : [];
    for (const c of list || []) {
      const ch = String(c.wdaHost || '').replace(/^\[|\]$/g, '');
      if (ch === raw && c.udid) return `udid:${c.udid}`;
    }
  } catch {}
  return `addr:${raw}:${Number(port) || 8100}`;
}

/**
 * 取一台设备**当前**的 WDA 地址。
 *
 * 顺序：
 *   ① UDID 映射里登记的最新地址（最准 —— 连接层每次更新）
 *   ② 从连接列表里找（同设备）
 *   ③ 兜底用传入的地址
 *
 * @param {string} host 兜底地址
 */
function resolveCurrentWdaTarget(host, port) {
  const raw = String(host || '').trim().replace(/^\[|\]$/g, '');
  const fallback = raw ? { host: raw, port: Number(port) || 8100 } : null;

  // ① UDID 映射
  try {
    const iosWireless = require('./iosWireless');
    const list = iosWireless.listConnections ? iosWireless.listConnections() : [];
    for (const c of list || []) {
      if (!c?.wdaHost || c.state !== 'ready') continue;
      const mapped = c.udid ? connectionTargets.get(c.udid) : null;
      if (mapped) return { host: mapped.host, port: mapped.port };
      // 映射还没建（连接刚建立），直接用连接层的地址
      const ch = String(c.wdaHost).replace(/^\[|\]$/g, '');
      if (ch === raw || (list.length === 1 && !fallback)) {
        return { host: ch, port: Number(c.wdaPort) || 8100 };
      }
    }
  } catch {}
  return fallback;
}

/**
 * 起（或复用）一个指向某台设备 WDA 的本地代理。
 *
 * @param {string} host  WDA 主机（IPv6 字面量，不带方括号）
 * @param {number} port  WDA 端口（通常 8100）
 * @param {{timeoutMs?:number}} [options]
 * @returns {Promise<{baseUrl:string, localPort:number, timeoutMs:number}|null>}
 */
function ensureIosWdaProxy(host, port, options = {}) {
  const rawHost = String(host || '').trim().replace(/^\[|\]$/g, '');
  const targetPort = Number(port) || 8100;
  if (!rawHost) return Promise.resolve(null);
  const key = proxyKeyFor(rawHost, targetPort);

  const existing = proxies.get(key);
  if (existing) {
    // 复用前先更新地址映射 —— 隧道重建后地址变了，代理要跟上
    try {
      const iosWireless = require('./iosWireless');
      const list = iosWireless.listConnections ? iosWireless.listConnections() : [];
      for (const c of list || []) {
        const ch = String(c.wdaHost || '').replace(/^\[|\]$/g, '');
        if (c.udid && (ch === rawHost || c.udid)) {
          registerConnectionTarget(c.udid, ch, c.wdaPort);
          break;
        }
      }
    } catch {}
    if (existing.localPort) {
      return Promise.resolve({
        baseUrl: existing.baseUrl,
        localPort: existing.localPort,
        timeoutMs: existing.timeoutMs,
      });
    }
    // 正在监听中 → 等它就绪
    return existing.ready;
  }

  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const entry = {
    key,
    rawHost,
    targetPort,
    timeoutMs,
    localPort: 0,
    baseUrl: '',
    server: null,
    slow: [],
  };
  entry.ready = new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const startedAt = Date.now();
      // 每次都问一遍当前地址 —— 隧道重建后自动跟上
      const target = resolveCurrentWdaTarget(rawHost, targetPort) || {
        host: rawHost,
        port: targetPort,
      };
      const upstream = http.request(
        {
          hostname: target.host,
          family: target.host.includes(':') ? 6 : 4,
          port: target.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `[${target.host}]:${target.port}` },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode || 502, upRes.headers);
          upRes.pipe(res);
          upRes.on('end', () => noteSlow(entry, startedAt, req.url, null));
        }
      );

      // ⚠ 这里是核心：把 30 秒压到 10 秒。
      //   超时不静默丢弃，而是返回结构化错误 —— Midscene 会读
      //   `response.error || response.message` 显示出来。
      upstream.setTimeout(timeoutMs, () => {
        upstream.destroy();
        const msg = `WDA 请求超时 (${timeoutMs}ms) —— 设备侧响应过慢，可能是 WDA 卡住或无线隧道抖动`;
        if (!res.headersSent) {
          res.writeHead(504, { 'Content-Type': 'application/json' });
        }
        try {
          res.end(JSON.stringify({ error: msg, message: msg, value: { error: 'timeout', message: msg } }));
        } catch {}
        noteSlow(entry, startedAt, req.url, msg);
      });

      upstream.on('error', (err) => {
        const msg = `WDA 代理失败: ${err.message}`;
        // 目标不可达（隧道重建 → 地址变了）→ 这个代理已经失效，删掉它，
        // 下次 ensure 会按新地址重建。留着只会让后续请求一直失败。
        if (/ENETUNREACH|EHOSTUNREACH|ECONNREFUSED/.test(err.message || '')) {
          console.error(`[ios-wda-proxy] ${key} 目标不可达（隧道可能重建了），代理作废`);
          try {
            entry.server?.close();
          } catch {}
          proxies.delete(key);
        }
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
        try {
          res.end(JSON.stringify({ error: msg, message: msg, value: { error: msg } }));
        } catch {}
        noteSlow(entry, startedAt, req.url, msg);
      });

      req.on('error', () => {});
      req.pipe(upstream);
    });

    // 只监听本机回环 —— 代理是内部设施，不对外暴露
    server.on('error', (err) => {
      console.error(`[ios-wda-proxy] ${key} 监听失败:`, err.message);
      proxies.delete(key);
      resolve(null);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      entry.localPort = addr && addr.port ? addr.port : 0;
      entry.baseUrl = `http://127.0.0.1:${entry.localPort}`;
      entry.server = server;
      console.log(
        `[ios-wda-proxy] ${key} → ${entry.baseUrl}（请求超时 ${timeoutMs}ms，之前是 30000ms）`
      );
      resolve({
        baseUrl: entry.baseUrl,
        localPort: entry.localPort,
        timeoutMs,
      });
    });
  });

  proxies.set(key, entry);
  return entry.ready;
}

function noteSlow(entry, startedAt, url, error) {
  const cost = Date.now() - startedAt;
  if (cost < SLOW_REQUEST_MS && !error) return;
  entry.slow.push({ url: String(url || '').slice(0, 120), costMs: cost, error: error || null });
  if (entry.slow.length > 20) entry.slow.shift();
  const level = error ? 'error' : 'warn';
  console[level](
    `[ios-wda-proxy] ${entry.key} 慢请求 ${cost}ms ${String(url || '').slice(0, 80)}${error ? ` — ${error}` : ''}`
  );
}

/**
 * 同步取一个**已经就绪**的代理（拿不到就返回 null，调用方回退直连）。
 * @param {string} host
 * @param {number} port
 */
function getIosWdaProxy(host, port) {
  const rawHost = String(host || '').trim().replace(/^\[|\]$/g, '');
  const entry = proxies.get(proxyKeyFor(rawHost, Number(port) || 8100));
  if (!entry || !entry.localPort) return null;
  return { baseUrl: entry.baseUrl, localPort: entry.localPort, timeoutMs: entry.timeoutMs };
}

/** 关掉所有代理（服务退出时用） */
function closeAllIosWdaProxies() {
  for (const [, entry] of proxies) {
    try {
      entry.server?.close();
    } catch {}
  }
  proxies.clear();
}

module.exports = {
  ensureIosWdaProxy,
  getIosWdaProxy,
  registerConnectionTarget,
  closeAllIosWdaProxies,
  DEFAULT_TIMEOUT_MS,
};
