const dns = require('dns');
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');
const yaml = require('js-yaml');
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const { readStore, writeStore } = require('./store');
const adb = require('./adb');
const iosWda = require('./iosWda');
const iosWireless = require('./iosWireless');
const iosRegister = require('./iosRegister');
const iosModel = require('./iosModel');
const iosAutoReconnect = require('./iosAutoReconnect');
const { deviceIdentityKey } = require('./deviceIdentity');
const iosWdaProxy = require('./iosWdaProxy');
const blindTestPlans = require('./blindTestPlans');
const { extractRunError, pickKeyLogLines, parsePhasesFromLogs } = require('./runDiagnostics');
const { scalePngToJpeg } = require('./pngScaler');
const { exportReportHtml, exportReportMarkdown } = require('./reportExporter');
const { runNativeLiveTest, normalizeChatEndpoint, postJsonIpv4 } = require('./visionRunner');
const scrcpyStream = require('./scrcpyStream');
const { isScrcpyAvailable, subscribeScrcpyH264, attachScrcpyWebSocket, cleanupAllScrcpy } = scrcpyStream;
const { buildEnvObject: buildMidsceneEnv } = require('./midsceneEnv');
const { MIDSCENE_MODEL_FAMILIES, isValidModelFamily } = require('./modelFamilies');
const blindTest = require('./blindTest');

// Global stability guards: never let EPIPE or unexpected async rejections crash the server
process.on('uncaughtException', (err) => {
  // 端口被占用等「致命启动错误」必须退出，否则进程会假活、
  // 反复重启时越积越多（历史上有过 18 个僵尸实例互相抢端口）。
  const code = err && err.code;
  if (code === 'EADDRINUSE' || code === 'EACCES' || code === 'EADDRNOTAVAIL') {
    console.error('[AutoQA Fatal] 无法监听端口，直接退出:', err && err.message ? err.message : err);
    process.exit(1);
  }
  console.error('[AutoQA UncaughtException]', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[AutoQA UnhandledRejection]', reason);
});

const app = express();
const PORT = Number(process.env.PORT) || 3080;

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// In-memory state for active test runs, process handles, demo telemetry, and SINGLETON per-device streams
const activeRuns = new Map();
const activeRunControls = new Map(); // runId -> { stop: () => void, pause: () => void, resume: () => void }
const activeStreams = new Map();
const lastJpegCache = new Map(); // serial -> { buffer, ts } for <5ms zero-black-screen switching // serial -> { cleanup: () => void }
const qrSessions = new Map(); // sessionId -> { ... }
const demoState = { lastAction: '就绪 · 等待指令', lastX: null, lastY: null };

function cleanupAllStreams() {
  for (const [, entry] of activeStreams.entries()) {
    try { entry.cleanup(); } catch {}
  }
  activeStreams.clear();
  cleanupAllScrcpy();
}
process.on('SIGINT', () => { cleanupAllStreams(); process.exit(0); });
process.on('SIGTERM', () => { cleanupAllStreams(); process.exit(0); });

function nowTime() {
  return new Date().toTimeString().slice(0, 8);
}

function buildEnvLines(modelConfig) {
  const lines = [];
  const d = modelConfig.defaultModel || {};
  lines.push('# === 1. 默认 / 规划模型 (DEFAULT & PLANNING) ===');
  lines.push(`MIDSCENE_MODEL_BASE_URL="${d.baseUrl || ''}"`);
  lines.push(`MIDSCENE_MODEL_API_KEY="${d.apiKey || ''}"`);
  lines.push(`MIDSCENE_MODEL_NAME="${d.modelName || ''}"`);
  lines.push(`MIDSCENE_MODEL_FAMILY="${d.family || 'openai'}"`);
  lines.push('');

  if (modelConfig.insight?.enabled) {
    const i = modelConfig.insight;
    lines.push('# === 2. 读图与断言模型 (INSIGHT) ===');
    lines.push(`MIDSCENE_INSIGHT_MODEL_BASE_URL="${i.baseUrl || d.baseUrl || ''}"`);
    lines.push(`MIDSCENE_INSIGHT_MODEL_API_KEY="${i.apiKey || d.apiKey || ''}"`);
    lines.push(`MIDSCENE_INSIGHT_MODEL_NAME="${i.modelName || d.modelName || ''}"`);
    lines.push(`MIDSCENE_INSIGHT_MODEL_FAMILY="${i.family || 'openai'}"`);
    lines.push('');
  }

  if (modelConfig.locate?.enabled) {
    const l = modelConfig.locate;
    lines.push('# === 3. 精准点击定位模型 (LOCATE / Grounding) ===');
    lines.push(`MIDSCENE_LOCATE_MODEL_BASE_URL="${l.baseUrl || ''}"`);
    lines.push(`MIDSCENE_LOCATE_MODEL_API_KEY="${l.apiKey || ''}"`);
    lines.push(`MIDSCENE_LOCATE_MODEL_NAME="${l.modelName || ''}"`);
    lines.push(`MIDSCENE_LOCATE_MODEL_FAMILY="${l.family || 'qwen3-vl'}"`);
    lines.push('');
  }

  lines.push('# === 4. 优化与网络选项 ===');
  if (modelConfig.options?.debugAiProfile) {
    lines.push('MIDSCENE_DEBUG_AI_PROFILE=1');
  }
  if (modelConfig.options?.httpsProxy) {
    lines.push(`HTTPS_PROXY="${modelConfig.options.httpsProxy}"`);
    lines.push(`HTTP_PROXY="${modelConfig.options.httpsProxy}"`);
  }
  return lines.join('\n');
}


const DEFAULT_AI_ACTION_CONTEXT =
  '测试微信小程序过程中，如果出现广告弹窗、新人礼包、领券遮罩、隐私协议、定位或通知授权弹窗，请先点击关闭（× / 暂不 / 取消 / 以后再说 / 允许）处理弹窗，再继续执行原定步骤。';

/** Midscene 子进程环境（与本地 A/B 测试共用 midsceneEnv.js，保证行为一致） */
function buildEnvObject(modelConfig) {
  return buildMidsceneEnv(modelConfig, {
    port: PORT,
    adbBin: adb.ADB_BIN,
    node22Bin: path.join(__dirname, '..', '.runtime', 'node22', 'bin'),
  });
}

/**
 * 构造 Midscene YAML 的各个 block（设备 / agent / flow）。
 * 单独抽出来是为了让「盲测三段式」复用同一套设备与 agent 配置。
 */
/**
 * 给 Midscene 用的 Android 端点 —— **必须是 IP:port 形式**。
 *
 * 为什么不能直接用列表里的 serial：
 *   平台为了抗「无线调试端口重置」，把 Android 设备的 serial 换成了
 *   mDNS 名（`adb-XXX._adb-tls-connect._tcp`，端口变了也认得出同一台设备）。
 *   但 Midscene 的 Android agent 用的是 `@midscene/android` 的 ADB 库，
 *   它只会 `adb -s <id>`，**处理不了 mDNS 名**
 *   （实测报 `Unable to connect to device adb-XXX._adb-tls-connect._tcp`）。
 *
 * 所以这里把 serial 解析成**当前真实**的 IP:port。
 * 结果缓存起来（同步取用），生成 YAML 前会先刷新一次。
 */
const androidEndpointCache = new Map(); // serial -> 'ip:port'

/** 解析 Android serial 对应的当前 IP:port（异步，会查 mDNS 拿最新端口） */
async function resolveAndroidEndpoint(serial) {
  const s = String(serial || '').trim();
  if (!s) return s;
  const isIpPort = /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(s);

  // 从 mDNS 实例名解析
  const instMatch = s.match(/^(adb-[A-Za-z0-9_.-]+?)(?:\._adb-tls-connect\._tcp)?$/);
  const instance = instMatch ? instMatch[1] : '';

  try {
    const mdns = await adb.listMdnsServices();
    const services = mdns?.services || [];
    const svc = instance
      ? services.find((x) => x.instance === instance && x.isConnectable)
      : services.find((x) => x.isConnectable && isIpPort && x.ip === s.split(':')[0]);
    if (svc?.ip && svc?.port) {
      const endpoint = `${svc.ip}:${svc.port}`;
      // ⚠ 必须先 `adb connect` 建立这个 transport！
      //   平台平时是用 mDNS 名连的，adb server 里登记的是 **mDNS 名**，
      //   没有 IP:port 这一条 —— Midscene 拿 IP:port 去 `adb -s` 会报 not found。
      const cw = await adb.connectWifi(svc.ip, svc.port).catch((e) => ({ ok: false, message: e.message }));
      if (!cw?.ok) {
        console.error(
          `[android-endpoint] ${serial} → ${endpoint} | adb connect 失败: ${String(cw?.message || '').slice(0, 120)}`
        );
      }
      androidEndpointCache.set(s, endpoint);
      return endpoint;
    }
  } catch {}

  // mDNS 没查到 → 回退 store 里记录的 ip:port
  try {
    const store = readStore();
    const saved = (store.savedDevices || []).find(
      (d) =>
        d.serial === s ||
        (instance && d.mdnsInstance === instance) ||
        (isIpPort && d.ip === s.split(':')[0])
    );
    if (saved?.ip && saved?.port) {
      const endpoint = `${saved.ip}:${saved.port}`;
      androidEndpointCache.set(s, endpoint);
      // 端口可能已过期（无线调试重开会换端口）—— 先试连一下，
      // 连不上就让平台的重连逻辑去用 mDNS 找新端口
      try {
        const live = await adb.listLiveDevices();
        const online = (live?.devices || []).some(
          (d) => d.serial === endpoint || (saved.ip && String(d.serial).startsWith(`${saved.ip}:`))
        );
        if (!online) {
          const rc = await adb.reconnectDevice({
            ip: saved.ip,
            port: saved.port,
            mdnsInstance: saved.mdnsInstance || instance || '',
          });
          if (rc?.ok && rc.ip && rc.port) {
            const fresh = `${rc.ip}:${rc.port}`;
            androidEndpointCache.set(s, fresh);
            return fresh;
          }
        }
      } catch {}
      return endpoint;
    }
  } catch {}

  // 兜底：原样返回（本来就是 IP:port 就没问题）
  if (isIpPort) {
    androidEndpointCache.set(s, s);
    return s;
  }
  return s;
}

/** 同步取缓存里的 Android 端点（拿不到就返回原 serial） */
function androidEndpointFor(serial) {
  const s = String(serial || '').trim();
  return androidEndpointCache.get(s) || s;
}

/**
 * 确保某台设备的 WDA 代理已就绪。
 *
 * 为什么要 await：
 *   代理是按「隧道地址」建的，而 iOS 隧道重建后地址会变。
 *   如果生成 YAML 时代理还没就绪（或指向旧地址），Midscene 就会
 *   连到一个不可达的地址 —— 实测报 `connect ENETUNREACH`，
 *   整个测试直接挂掉。
 *   所以在跑测开始前同步等到代理就绪。
 *
 * @returns {Promise<{baseUrl:string, localPort:number, timeoutMs:number}|null>}
 */
async function ensureWdaProxyFor(serial) {
  try {
    if (!iosWda.isIosSerial(serial)) return null;
    const { host, wdaPort } = iosWda.parseIosSerial(serial);
    if (!host) return null;
    return await iosWdaProxy.ensureIosWdaProxy(host, wdaPort);
  } catch {
    return null;
  }
}

/**
 * 跑测前的准备：
 *   ① iOS → 确保 WDA 代理就绪（超时 30s → 10s）
 *   ② Android → 解析当前真实的 IP:port（Midscene 认不了 mDNS 名）
 */
async function prepareDeviceForRun(serial) {
  if (iosWda.isIosSerial(serial)) {
    await ensureWdaProxyFor(serial);
    return;
  }
  try {
    await resolveAndroidEndpoint(serial);
  } catch {}
}

function buildMidsceneBlocks(suite, deviceSerial, modelConfig, options = {}) {
  const includeDevice = options.includeDevice !== false;
  const opts = modelConfig?.options || {};
  const enableCache = !!opts.enableCache;
  const deepThink = opts.deepThink !== false;
  const replanningCycleLimit = Math.max(10, Math.min(60, Number(opts.replanningCycleLimit) || 30));
  // 送进模型的截图缩放因子（>=1，1 = 不缩）。
  // 实测（真实手机截图 + qwen3-vl-plus 定位任务）：
  //   1080px JPEG → 1558ms / 2587 tokens
  //    540px JPEG →  668ms /  683 tokens   ← 快 2.3 倍
  // 视觉 token 数与图片面积成正比，所以缩一半宽高 = token 少 4 倍。
  const shrinkFactor = Math.max(1, Math.min(4, Number(opts.screenshotShrinkFactor) || 1));

  const isIos = includeDevice && iosWda.isIosSerial(deviceSerial);
  const flow = (suite.steps || [])
    .filter((st) => !(isIos && st.type === 'runAdbShell'))
    .filter((st) => st.type !== 'blindTest')
    .map((st) => {
      if (st.type === 'runAdbShell') return { runAdbShell: st.content };
      if (st.type === 'sleep') return { sleep: Math.max(100, Number(st.content) || 2000) };
      if (st.type === 'aiWaitFor') return { aiWaitFor: st.content, timeout: 15000 };
      if (st.type === 'aiAssert') return { aiAssert: st.content };
      if (st.type === 'aiQuery') return { aiQuery: st.content };
      return deepThink ? { ai: st.content, deepThink: true } : { ai: st.content };
    });

  const actionContext =
    typeof suite.aiActionContext === 'string'
      ? suite.aiActionContext.trim()
      : DEFAULT_AI_ACTION_CONTEXT;

  const agentBlock = {
    replanningCycleLimit,
    ...(actionContext ? { aiActionContext: actionContext } : {}),
    ...(enableCache ? { cache: { id: suite.id || 'default-suite', strategy: 'read-write' } } : {}),
  };

  let deviceBlock = {};
  if (includeDevice) {
    if (isIos) {
      const { host, wdaPort } = iosWda.parseIosSerial(deviceSerial);
      // 优先走本地代理 —— 代理层把 WebDriver 请求超时从 30 秒压到 10 秒。
      // Midscene 的超时是硬编码的，改不了；只能在我们这一层兜住。
      // MJPEG（9100）直连 —— 它是长连接流，不该被 HTTP 超时影响。
      const proxy = iosWdaProxy.getIosWdaProxy(host, wdaPort);
      const mjpegHost = iosWda.toUrlHost(host);
      deviceBlock = {
        ios: {
          ...(proxy
            ? {
                wdaBaseUrl: proxy.baseUrl,
                wdaMjpegUrl: `http://${mjpegHost}:9100`,
              }
            : {
                // Midscene 内部按 `http://${wdaHost}:${wdaPort}` 拼 URL，
                // 而无线隧道给的设备地址是 IPv6 —— URL 里的 IPv6 字面量必须带方括号，
                // 否则 new URL() 会抛 "Invalid URL"。
                wdaHost: mjpegHost,
                wdaPort,
              }),
          // 截图缩放因子（同 Android）—— iOS 截图是 1170×2532 的全分辨率 PNG，
          // 缩放对模型速度的收益同样明显
          ...(shrinkFactor > 1 ? { screenshotShrinkFactor: shrinkFactor } : {}),
        },
      };
    } else {
      // Midscene 的 Android agent 认不了 mDNS 名，必须给 IP:port
      const endpoint = androidEndpointFor(deviceSerial);
      deviceBlock = {
        android: {
          deviceId: endpoint || 'YOUR_DEVICE_ID',
          // 送进模型的截图缩放因子（>= 1）。
          // 实测：原图 1080×2400 的 PNG 转 JPEG 后模型要 1558ms；
          // 缩到 540×1200 只要 **668ms**（快 2.3 倍，视觉 token 少 4 倍）——
          // 因为视觉 token 数与图片面积成正比。这是目前**最大的提速杠杆**。
          // 1 = 不缩放（默认），2 = 宽高减半。
          ...(shrinkFactor > 1 ? { screenshotShrinkFactor: shrinkFactor } : {}),
        },
      };
    }
  }

  return { deviceBlock, agentBlock, flow, actionContext, isIos, deepThink };
}

function buildMidsceneYaml(suite, deviceSerial, modelConfig, options = {}) {
  const { deviceBlock, agentBlock, flow } = buildMidsceneBlocks(suite, deviceSerial, modelConfig, options);
  const doc = {
    ...deviceBlock,
    agent: agentBlock,
    tasks: [
      {
        name: suite.name || '小程序自动化测试',
        flow,
      },
    ],
  };

  return yaml.dump(doc, { lineWidth: 120, noRefs: true, forceQuotes: true, quotingType: '"' });
}

function parseStandardMidsceneYaml(yamlText, defaults = {}) {
  const doc = yaml.load(String(yamlText || ''));
  if (!doc || typeof doc !== 'object') {
    throw new Error('YAML 内容为空或格式无效');
  }
  const tasks = Array.isArray(doc.tasks) ? doc.tasks : [];
  if (tasks.length === 0) {
    throw new Error('YAML 中缺少 tasks 列表，请确保包含标准 Midscene tasks[].flow 结构');
  }

  const aiActionContext =
    doc.agent && typeof doc.agent.aiActionContext === 'string'
      ? doc.agent.aiActionContext
      : undefined;

  const project = String(defaults.project || doc.project || '默认项目').trim() || '默认项目';
  const miniAppName = String(defaults.miniAppName || doc.miniAppName || '目标小程序').trim() || '目标小程序';

  const parsedSuites = tasks.map((task, tIdx) => {
    const rawFlow = Array.isArray(task?.flow) ? task.flow : [];
    const steps = [];
    rawFlow.forEach((item, sIdx) => {
      if (!item || typeof item !== 'object') return;
      const id = `st-${Date.now()}-${tIdx}-${sIdx}`;
      if (typeof item.runAdbShell === 'string') {
        steps.push({ id, type: 'runAdbShell', content: item.runAdbShell, note: '' });
      } else if (item.sleep !== undefined) {
        steps.push({ id, type: 'sleep', content: String(item.sleep), note: '' });
      } else if (typeof item.aiWaitFor === 'string') {
        steps.push({ id, type: 'aiWaitFor', content: item.aiWaitFor, note: '' });
      } else if (typeof item.aiAssert === 'string') {
        steps.push({ id, type: 'aiAssert', content: item.aiAssert, note: '' });
      } else if (typeof item.aiQuery === 'string') {
        steps.push({ id, type: 'aiQuery', content: item.aiQuery, note: '' });
      } else if (typeof item.ai === 'string' || typeof item.aiAction === 'string') {
        steps.push({ id, type: 'ai', content: String(item.ai || item.aiAction), note: '' });
      } else if (typeof item.aiTap === 'string') {
        steps.push({ id, type: 'ai', content: `点击「${item.aiTap}」`, note: '' });
      } else if (typeof item.aiInput === 'string') {
        const locate = item.locate ? `在「${item.locate}」中输入：` : '输入：';
        steps.push({ id, type: 'ai', content: `${locate}${item.aiInput}`, note: '' });
      } else if (typeof item.aiScroll === 'string' || (item.aiScroll && typeof item.aiScroll === 'object')) {
        const desc = typeof item.aiScroll === 'string' ? item.aiScroll : JSON.stringify(item.aiScroll);
        steps.push({ id, type: 'ai', content: `滚动页面：${desc}`, note: '' });
      }
    });

    return {
      id: `suite-${Date.now()}-${tIdx}-${Math.random().toString(36).slice(2, 5)}`,
      project,
      name: String(task?.name || `导入用例 ${tIdx + 1}`).trim(),
      miniAppName,
      description: '通过标准 Midscene YAML 导入（与设备解耦）',
      ...(aiActionContext !== undefined ? { aiActionContext } : {}),
      updatedAt: new Date().toISOString(),
      steps:
        steps.length > 0
          ? steps
          : [{ id: `st-${Date.now()}-0`, type: 'ai', content: '打开微信并进入目标小程序首页', note: '' }],
    };
  });

  return parsedSuites;
}

// ==================== IPv4 LLM PROXY FOR MIDSCENE ====================
// Transparently forwards Midscene OpenAI-compatible requests over IPv4 (family: 4)
// so undici never stalls on unreachable IPv6 records.
app.all('/api/llm-proxy/:encodedBase/*', (req, res) => {
  let targetBase;
  try {
    targetBase = Buffer.from(req.params.encodedBase, 'base64url').toString('utf8');
  } catch {
    return res.status(400).json({ error: 'Invalid proxy target' });
  }
  const restPath = req.params[0] || '';
  const targetUrl = new URL(`${targetBase.replace(/\/+$/, '')}/${restPath}`);
  const lib = targetUrl.protocol === 'http:' ? http : https;
  const payload =
    req.method === 'GET' || req.method === 'HEAD' ? null : JSON.stringify(req.body || {});

  const fwdHeaders = {
    'Content-Type': 'application/json',
  };
  if (req.headers.authorization) fwdHeaders.Authorization = req.headers.authorization;
  if (payload !== null) fwdHeaders['Content-Length'] = Buffer.byteLength(payload);

  const upReq = lib.request(
    {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'http:' ? 80 : 443),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: req.method,
      family: 4,
      // 上游超时必须**大于** Midscene 自己的模型超时（midsceneEnv 里的 *_MODEL_TIMEOUT，默认 120s），
      // 否则代理会先断开，Midscene 连重试的机会都没有。
      timeout: Math.max(60000, Number(process.env.LLM_PROXY_TIMEOUT_MS) || 180000),
      headers: fwdHeaders,
    },
    (upRes) => {
      res.status(upRes.statusCode || 502);
      if (upRes.headers['content-type']) {
        res.setHeader('Content-Type', upRes.headers['content-type']);
      }
      upRes.pipe(res);
    }
  );
  upReq.on('timeout', () => upReq.destroy(new Error('Upstream timeout')));
  upReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).json({ error: { message: `IPv4 Proxy error: ${err.message}` } });
    }
  });
  if (payload !== null) upReq.write(payload);
  upReq.end();
});

// Resolve app version & current Git commit once at startup for UI version parity badge
const APP_BUILD_INFO = (() => {
  let appVersion = '1.0.0';
  let gitCommit = '';
  let gitDate = '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    if (pkg.version) appVersion = String(pkg.version);
  } catch {}
  try {
    gitCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
    gitDate = execFileSync('git', ['log', '-1', '--format=%cs'], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
  } catch {}
  return { appVersion, gitCommit, gitDate };
})();

// ==================== SYSTEM ====================
app.get('/api/system/status', async (_req, res) => {
  const adbInfo = await adb.checkAdbInstalled();
  res.json({
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    nodeVersion: process.version,
    appVersion: APP_BUILD_INFO.appVersion,
    gitCommit: APP_BUILD_INFO.gitCommit,
    gitDate: APP_BUILD_INFO.gitDate,
    adb: adbInfo,
    serverTime: new Date().toISOString(),
  });
});

// ==================== DEVICES ====================
/**
 * 把同一台物理设备的多个 serial 别名（ip:port / mDNS 实例名）归一到同一个 key。
 * Android 的 mDNS 会把同一台手机暴露两次，如果预热和取图用了不同别名，
 * 就会各自建一套 scrcpy 会话（浪费带宽 + 缓存对不上）。
 */
function resolveCanonicalSerial(serial) {
  const s = String(serial || '');
  if (!s) return s;
  try {
    const devices = readStore().savedDevices || [];
    const direct = devices.find((d) => d.serial === s);
    if (direct) return direct.serial;
    const ipPort = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
    if (ipPort) {
      const byIp = devices.find((d) => d.ip === ipPort[1] && d.serial !== s);
      if (byIp) return byIp.serial;
    }
    const byInstance = devices.find(
      (d) => d.mdnsInstance && (s === d.mdnsInstance || s.startsWith(`${d.mdnsInstance}.`))
    );
    if (byInstance) return byInstance.serial;
  } catch {}
  return s;
}

/**
 * 解析设备**当前真实**的 adb 端点。
 *
 * 为什么要实时查：Android 无线调试的端口会变（vivo 息屏后重连就换端口，
 * 实测 33325 → 41733）。store 里存的 serial 可能已经失效，
 * 直接用它去推 scrcpy-server 会报「device not found」——
 * 于是降级链路也跟着挂掉，画面就一直黑着。
 *
 * 优先级：
 *   1. adb 当前已连接的设备（按 serial 精确 / 按 IP 匹配）
 *   2. mDNS 广播里可连接的实例（连上它）
 *   3. 兜底返回原 serial
 */
/**
 * 解析设备当前真实端点的**短期缓存**。
 *
 * resolveLiveSerial 要跑好几次 adb 命令（mDNS 列表 + connect + 探活），
 * 大概 1-3 秒。每次取流都跑一遍太慢。
 * 但也不能缓存太久 —— 端口会变。
 * 所以用短 TTL（默认 5 秒）：同一台设备短时间内多次取流只解析一次。
 */
const liveSerialCache = new Map();
const LIVE_SERIAL_TTL = 5000;

async function resolveLiveSerial(serial, { allowConnect = true, ttl = LIVE_SERIAL_TTL } = {}) {
  const s = String(serial || '');
  if (!s) return s;
  const cached = liveSerialCache.get(s);
  if (cached && Date.now() - cached.ts < ttl) {
    if (cached.serial) return cached.serial;
  }
  const resolved = await resolveLiveSerialUncached(s, { allowConnect });
  if (resolved) liveSerialCache.set(s, { serial: resolved, ts: Date.now() });
  return resolved;
}

async function resolveLiveSerialUncached(serial, { allowConnect = true } = {}) {
  const s = String(serial || '');
  if (!s) return s;
  try {
    const ipOf = (x) => String(x || '').match(/^(\d{1,3}(?:\.\d{1,3}){3})/)?.[1] || '';
    const wantIp = ipOf(s);

    // ① **mDNS 实例名** —— 不含端口的稳定端点
    //
    // 为什么放第一位：Android 无线调试的端口是手机端随机分配的，
    // vivo 等机型掉线重连时会换一个端口（实测 33325 → 41733 → 45773）。
    // 记 IP:port 必然过时，而 mDNS 实例名由 adb 自己解析当前端口 —— 永远有效。
    //
    // ⚠ 关键：**不要先查 listMdnsServices**。
    //   设备离线时 adb 的 mdns 列表是空的（实测），照着列表找就永远找不到。
    //   而是**直接拿实例名去 connect** —— adb 会自己去解析 mDNS。
    const instance = await findMdnsInstanceFor(serial);
    if (instance) {
      const instanceSerial = `${instance}._adb-tls-connect._tcp`;
      if (allowConnect) {
        await adb.connectWifiByMdnsName(instanceSerial).catch(() => {});
        // adb 的 transport 可能在设备换端口后变成「僵尸」：
        // connect 回「already connected」但实际不通 → 探活，不通就强制重连
        const alive = await adb
          .runShellCommand(instanceSerial, 'echo ok')
          .then((r) => r?.ok && /ok/.test(r.stdout || ''))
          .catch(() => false);
        if (!alive) {
          await adb.disconnectWifi(instanceSerial).catch(() => {});
          await adb.connectWifiByMdnsName(instanceSerial).catch(() => {});
        }
      }
      return instanceSerial;
    }

    // ② adb 当前已连接的：精确匹配 / 按 IP 匹配
    try {
      const live = await adb.listLiveDevices();
      const devices = live?.devices || [];
      const exact = devices.find((d) => d.serial === s);
      if (exact) return exact.serial;
      if (wantIp) {
        const byIp = devices.find((d) => ipOf(d.serial) === wantIp);
        if (byIp) return byIp.serial;
      }
    } catch {}

    // ③ 兜底：从 mDNS 广播列表里找（设备刚上线、列表已有但 store 还没记录）
    try {
      const mdns = await adb.listMdnsServices();
      const svc = (mdns?.services || []).find(
        (x) => x.isConnectable && (wantIp ? x.ip === wantIp : false)
      );
      if (svc?.instance) {
        const instanceSerial = `${svc.instance}._adb-tls-connect._tcp`;
        if (allowConnect) await adb.connectWifiByMdnsName(instanceSerial).catch(() => {});
        return instanceSerial;
      }
    } catch {}
  } catch {}
  return s;
}

/**
 * 找一台设备对应的 mDNS 实例名。
 * 优先从 store（已登记设备）里拿 —— 那是唯一可靠的来源。
 */
function findMdnsInstanceFor(serial) {
  try {
    const store = readStore();
    const s = String(serial || '');
    const ip = s.match(/^(\d{1,3}(?:\.\d{1,3}){3})/)?.[1] || '';
    const bySerial = (store.savedDevices || []).find((d) => d.serial === s);
    if (bySerial?.mdnsInstance) return bySerial.mdnsInstance;
    if (ip) {
      const byIp = (store.savedDevices || []).find((d) => d.ip === ip && d.mdnsInstance);
      if (byIp) return byIp.mdnsInstance;
    }
    // serial 本身可能就是 mDNS 实例名或其变体
    const m = s.match(/^(adb-[A-Za-z0-9_.-]+?)(?:\._adb-tls-connect\._tcp)?$/);
    if (m && m[1] !== s) return m[1];
  } catch {}
  return '';
}

app.get('/api/devices', async (_req, res) => {
  const store = readStore();
  const adbInfo = await adb.checkAdbInstalled();
  const [liveRes, mdnsRes] = adbInfo.installed
    ? await Promise.all([adb.listLiveDevices(), adb.listMdnsServices()])
    : [{ ok: false, devices: [] }, { ok: false, services: [] }];

  // Deduplicate live devices: Android mDNS often exposes the SAME physical phone twice
  // (once as `adb-xxx._adb-tls-connect._tcp` and once as `192.168.x.x:port`).
  const connectableMdns = (mdnsRes.services || []).filter((s) => s.isConnectable);
  const instanceByEndpoint = new Map();
  const endpointByInstance = new Map();
  for (const svc of connectableMdns) {
    instanceByEndpoint.set(svc.endpoint, svc);
    endpointByInstance.set(svc.instance, svc);
  }

  const getCanonicalKey = (serial) => {
    const s = String(serial || '');
    if (instanceByEndpoint.has(s)) return instanceByEndpoint.get(s).instance;
    for (const svc of connectableMdns) {
      if (s.startsWith(`${svc.instance}.`)) return svc.instance;
    }
    return s;
  };

  /**
   * 物理设备唯一编号（1:1 的关键）。
   *
   * 实时发现的设备只有 serial，没有 mdnsInstance 这些附加信息，
   * 所以这里要把 mDNS 的对应关系补上再算 —— 否则同一台手机会算出两个不同的编号，
   * 列表里就出现两条（实测 V2417A 同时以 IP:port 和 mDNS 实例各出现一次）。
   */
  const identityOf = (d) => {
    const canon = getCanonicalKey(d.serial);
    const svc = instanceByEndpoint.get(d.serial) || endpointByInstance.get(canon);
    const mdnsInstance = svc?.instance || (canon !== d.serial ? canon : '');
    return deviceIdentityKey({
      serial: d.serial,
      mode: d.mode,
      mdnsInstance,
      ip: d.ip,
    });
  };

  // Deduplicate liveRes.devices by **physical device identity**（1:1）
  // 同一台手机可能同时以 IP:port 和 mDNS 实例出现 —— 只留一条（优先 IP:port，好连）
  const dedupedLive = [];
  const seenLiveKeys = new Map();
  for (const d of liveRes.devices || []) {
    const key = identityOf(d);
    const prevIdx = seenLiveKeys.get(key);
    const isIpPort = /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(d.serial);
    if (prevIdx === undefined) {
      seenLiveKeys.set(key, dedupedLive.length);
      dedupedLive.push(d);
    } else if (isIpPort) {
      dedupedLive[prevIdx] = d;
    }
  }

  // Filter out devices the user explicitly deleted (until they explicitly re-add via wizard)
  // 用 Array.isArray 兜一层：这个字段是数组，但历史数据/外部编辑可能写成对象，
  // 而 new Set(对象) 会抛「object is not iterable」把整个设备列表接口带崩。
  const dismissedList = Array.isArray(store.dismissedDevices) ? store.dismissedDevices : [];
  const dismissedSet = new Set(dismissedList);
  const visibleLive = dedupedLive.filter((d) => {
    const canon = getCanonicalKey(d.serial);
    // 按物理设备唯一编号判「已被用户删掉」——
    // 否则它换个地址（Wi-Fi 端口变了）就会重新冒出来
    const key = identityOf(d);
    return !dismissedSet.has(d.serial) && !dismissedSet.has(canon) && !dismissedSet.has(key);
  });

  const liveMap = new Map();
  const liveByCanonical = new Map();
  for (const d of visibleLive) {
    liveMap.set(d.serial, d);
    liveByCanonical.set(getCanonicalKey(d.serial), d);
  }

  // Deduplicate savedDevices by **physical device identity**（1:1）
  // 之前用 mdnsInstance || getCanonicalKey(serial) —— 同一台手机的
  // 「IP:port 版」和「mDNS 版」算出两个不同的键，于是列表里出现两条。
  let storeDirty = false;
  const dedupedSaved = [];
  const seenSavedKeys = new Set();
  for (const s of store.savedDevices || []) {
    const key = s.deviceKey || identityOf(s);
    if (seenSavedKeys.has(key)) {
      storeDirty = true;
      continue;
    }
    seenSavedKeys.add(key);
    if (!s.deviceKey) {
      s.deviceKey = key;
      storeDirty = true;
    }
    dedupedSaved.push(s);
  }
  store.savedDevices = dedupedSaved;

  // Sync visible live devices with savedDevices
  for (const d of visibleLive) {
    const canon = getCanonicalKey(d.serial);
    const matchingMdns = endpointByInstance.get(canon) || instanceByEndpoint.get(d.serial);
    // 按物理设备唯一编号匹配 —— 同一台手机无论以 IP:port 还是 mDNS 实例出现，
    // 都对应到同一条已保存记录（1:1）
    const liveKey = identityOf(d);
    const existing = (store.savedDevices || []).find(
      (s) =>
        s.serial === d.serial ||
        (s.deviceKey && s.deviceKey === liveKey) ||
        (matchingMdns && s.mdnsInstance && s.mdnsInstance === matchingMdns.instance) ||
        (s.mode !== 'demo' && getCanonicalKey(s.serial) === canon)
    );
    if (existing) {
      if (d.state === 'device' && existing.serial !== d.serial) {
        existing.serial = d.serial;
        storeDirty = true;
      }
      if (!existing.deviceKey) {
        existing.deviceKey = liveKey;
        storeDirty = true;
      }
      if (matchingMdns) {
        if (
          existing.ip !== matchingMdns.ip ||
          existing.port !== matchingMdns.port ||
          existing.mdnsInstance !== matchingMdns.instance
        ) {
          existing.ip = matchingMdns.ip;
          existing.port = matchingMdns.port;
          existing.mdnsInstance = matchingMdns.instance;
          storeDirty = true;
        }
      }
    } else if (d.state === 'device') {
      store.savedDevices.unshift({
        id: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${d.model}`,
        serial: d.serial,
        deviceKey: liveKey,
        mode: d.mode,
        ip: matchingMdns?.ip || (d.mode === 'wifi' ? d.serial.split(':')[0] : ''),
        port: matchingMdns?.port || (d.mode === 'wifi' ? Number(d.serial.split(':')[1]) || 5555 : null),
        mdnsInstance: matchingMdns?.instance || '',
        note: '已信任设备，离线后可直接在卡片上点击重连（免二次配对）',
        createdAt: new Date().toISOString(),
      });
      storeDirty = true;
    }
  }
  if (storeDirty) {
    // ⚠ 写回前**重新读一次盘**，只把本次真正改的字段盖上去。
    //
    // 为什么：这个接口在 readStore() 之后 await 了一堆 adb 查询
    // （listLiveDevices / listMdnsServices，几十毫秒到几秒），
    // 回来时手里的 store 是**旧快照** —— 这期间别的代码写进去的内容
    // 会被整份覆盖掉。
    // （实测：盲测计划明明写了「已保存」，store 里却是空的，
    //   就是被这个旧快照冲掉的。）
    try {
      const fresh = readStore();
      fresh.savedDevices = store.savedDevices;
      if (store.dismissedDevices) fresh.dismissedDevices = store.dismissedDevices;
      writeStore(fresh);
    } catch {
      writeStore(store);
    }
  }

  // 预热 scrcpy 转码器：设备在线就先把会话拉起来（建会话约 1.5s），
  // 这样用户点开设备页时 /screenshot?fast=1 已经是热的（毫秒级），
  // 而不是退化成 1.4s/2.7MB 的 adb screencap。
  // 注意用 dedupedLive（偏好 ip:port 形式），和前端请求用的 serial 保持一致。
  for (const d of dedupedLive) {
    if (d.state !== 'device' || d.mode !== 'wifi') continue;
    scrcpyStream.ensureJpegTranscoder(d.serial);
  }

  const saved = await Promise.all(
    (store.savedDevices || []).map(async (d) => {
      if (d.mode === 'ios-wda' || iosWda.isIosSerial(d.serial)) {
        // 隧道地址每次重建都会变 —— 优先用**当前活跃连接**的地址，
        // 记录里的可能已经指向一条死掉的隧道了。
        // 前端拿到的 serial 必须是当前可用的，否则预览会连到旧地址上（黑屏）。
        const active = d.udid ? iosWireless.findByUdid(d.udid) : null;
        const { host, wdaPort } = active
          ? { host: active.wdaHost, wdaPort: active.wdaPort }
          : iosWda.parseIosSerial(d.serial);
        const st = await iosWda.checkWdaStatus(host, wdaPort, 1800);
        // 隧道状态：live=通、reconnecting=正在重建、down=断了
        const tunnelState = st.online
          ? 'live'
          : active?.state === 'starting'
            ? 'reconnecting'
            : 'down';
        return {
          ...d,
          mode: 'ios-wda',
          // 物理设备唯一编号（ios:<UDID>）—— 前端用它识别「还是同一台设备」，
          // 不受隧道地址变化影响
          deviceKey: d.deviceKey || deviceIdentityKey({ ...d, serial: d.serial }),
          // 有活跃连接时，serial 用它的实时地址（前端据此请求截图/投屏）
          serial: active?.wdaHost
            ? iosWda.makeIosSerial(active.wdaHost, active.wdaPort)
            : d.serial,
          ip: active?.wdaHost || d.ip,
          // 老记录没存机型信息时，至少把 iPhone/iPad 的品类补上，
          // 别让 iPad 显示成 iPhone
          model: d.model || (d.modelCode ? iosModel.resolveIosModel(d.modelCode).name : d.model),
          category: d.category || (d.modelCode ? iosModel.resolveIosModel(d.modelCode).category : d.category),
          online: Boolean(st.online),
          state: st.online ? 'device' : 'offline',
          tunnelState,
          keepAlive: false,
        };
      }
      const live = liveMap.get(d.serial) || liveByCanonical.get(d.mdnsInstance || getCanonicalKey(d.serial));
      const devSettings = d.mode === 'demo' ? null : findReusableDeviceSettings(store, d.serial);
      return {
        ...d,
        online: d.mode === 'demo' ? true : live?.state === 'device',
        state: d.mode === 'demo' ? 'demo' : live?.state || 'offline',
        keepAlive: Boolean(devSettings?.keepAlive),
      };
    })
  );

  const savedCanonical = new Set(
    saved.map((s) => (s.mode === 'demo' ? s.id : s.mdnsInstance || getCanonicalKey(s.serial)))
  );
  const discovered = visibleLive
    .filter((d) => !savedCanonical.has(getCanonicalKey(d.serial)))
    .map((d) => ({
      id: `live-${d.serial}`,
      name: `${d.model} (${d.mode === 'wifi' ? 'Wi-Fi' : 'USB'})`,
      serial: d.serial,
      mode: d.mode,
      ip: d.mode === 'wifi' ? d.serial.split(':')[0] : '',
      port: d.mode === 'wifi' ? Number(d.serial.split(':')[1]) || 5555 : null,
      online: d.state === 'device',
      state: d.state,
      isEphemeral: true,
    }));

  res.json({
    adbInstalled: adbInfo.installed,
    adbVersion: adbInfo.version,
    mdnsServices: (mdnsRes.services || []).filter((s) => s.isConnectable),
    devices: [...discovered, ...saved],
  });
});

app.post('/api/devices/reconnect', async (req, res) => {
  const { serial, ip, port, mdnsInstance } = req.body || {};
  if (iosWda.isIosSerial(serial)) {
    // iOS 的「一键重连」= 重建隧道。
    //
    // 原因：iOS 设备记录里的地址是**隧道地址**（ios://[fdXX::1]:8100），
    // 而这个地址每次建隧道都会变、隧道一断就永远连不上。
    // 所以光去 ping 旧地址必然失败 —— 必须重新建隧道拿到新地址。
    const store = readStore();
    const saved = (store.savedDevices || []).find((d) => d.serial === serial);
    const udid = saved?.udid || null;

    // 隧道还活着就直接用（别白重建一次）。
    // 注意：连接对象可能「自称 ready」但隧道其实已经死了（进程被系统回收、
    // 设备息屏等）—— 所以要以**真能连上**为准，不能只看状态。
    const parsed = iosWda.parseIosSerial(serial);
    const active = udid ? iosWireless.findByUdid(udid) : null;
    const currentHost =
      active?.wdaHost || (ip && !String(ip).startsWith('[') ? ip : parsed.host);
    const currentPort = active?.wdaPort || Number(port) || parsed.wdaPort || 8100;
    const alive = await iosWda.checkWdaStatus(currentHost, currentPort, 1500);
    if (alive.online) {
      return res.json({
        ok: true,
        serial: iosWda.makeIosSerial(currentHost, currentPort),
        message: `iOS 隧道仍在线 (${currentHost}:${currentPort} · iOS ${alive.osVersion || ''})`,
      });
    }
    // 自称在线但连不上 → 这条连接已经废了，先拆掉
    if (active) {
      await iosWireless.stopByUdid(udid);
    }

    // 找设备的局域网 IP：
    //   ① 记录里的 lanIp 优先（IP 一般不变，1 秒出结果）
    //   ② 匹配不到再扫网段 + 按 plist 并发探测
    const located = await iosRegister.locateDevice(udid, saved?.lanIp);
    if (!located.ok) {
      return res.json({
        ok: false,
        message: located.error || '找不到这台 iPhone —— 请在路由器上查它的 IP，或重新上传配对记录。',
      });
    }
    const lanIp = located.ip;

    // 重建隧道（异步：30~90s）
    const pairing = iosWireless.hasPairingRecord(udid);
    if (!pairing.ok) {
      return res.json({
        ok: false,
        message: '这台主机没有该设备的配对记录，无法重建隧道。请重新上传 <UDID>.plist。',
      });
    }
    // 重建隧道前先拆掉这台设备的旧隧道 ——
    // 每台 iOS 设备只能有一条隧道（不同设备之间可以并存）。
    // 不拆的话隧道会越积越多，新旧互相踩，记录里的地址会指向一条死隧道。
    const stale = await iosWireless.stopByUdid(pairing.udid);
    if (stale) {
      console.log(`[AutoQA] 已断开该设备旧的无线隧道，准备重建`);
    }

    // bundle id 沿用设备记录里的 —— 不同设备的 WDA 可能签成不同 bundle id，
    // 换错了就起不来
    const bundleId = saved?.wdaBundleId || located.wda?.bundleId || undefined;
    const conn = new iosWireless.WirelessConnection({
      host: lanIp,
      udid: pairing.udid,
      bundle: bundleId,
    });
    iosWireless.connections.set(conn.id, conn);
    conn
      .start()
      .then(async () => {
        const info = await iosWda.getIosDeviceInfo(conn.wdaHost, conn.wdaPort, 9100, {
          udid: pairing.udid,
          deviceName: located.device?.name,
          productType: located.device?.productType,
        });
        // 把新隧道地址写回设备记录 —— 记录里的 serial 就是「当前隧道地址」
        const st = readStore();
        const target = (st.savedDevices || []).find((d) => d.id === saved?.id);
        if (target) {
          target.serial = info.serial;
          target.ip = conn.wdaHost;
          target.port = conn.wdaPort;
          target.lanIp = lanIp;
          target.udid = pairing.udid;
          if (info.modelCode) target.modelCode = info.modelCode;
          if (info.model) target.model = info.model;
          if (located.wda?.bundleId) target.wdaBundleId = located.wda.bundleId;
          writeStore(st);
        }
        conn.deviceInfo = { ...conn.deviceInfo, ...info };
      })
      .catch(() => {});

    return res.json({
      ok: true,
      async: true,
      connectionId: conn.id,
      serial: null,
      message: `正在为 ${lanIp} 重建无线隧道（30~90 秒）…`,
    });
  }
  const mdns = await adb.listMdnsServices();
  const connectable = (mdns.services || []).filter((s) => s.isConnectable);
  const storeForCheck = readStore();
  // Collect mDNS instances owned by OTHER saved devices so reconnect can NEVER hijack another phone
  const otherOwnedInstances = new Set(
    (storeForCheck.savedDevices || [])
      .filter((d) => d.serial !== serial && (!mdnsInstance || d.mdnsInstance !== mdnsInstance))
      .map((d) => d.mdnsInstance)
      .filter(Boolean)
  );

  // 0. **mDNS 实例名直连** —— 抗端口变化，且设备离线时 mDNS 列表可能是空的
  //    （实测：设备离线时 `adb mdns services` 返回空列表，
  //      照着列表找永远找不到；直接拿实例名 connect 才能让 adb 自己去解析）
  const instanceForReconnect =
    mdnsInstance ||
    (() => {
      const st = readStore();
      const saved = (st.savedDevices || []).find(
        (d) => d.serial === serial || (ip && d.ip === ip)
      );
      return saved?.mdnsInstance || '';
    })();
  if (instanceForReconnect) {
    const mdnsSerial = instanceForReconnect.includes('._adb-tls-connect._tcp')
      ? instanceForReconnect
      : `${instanceForReconnect}._adb-tls-connect._tcp`;
    const r = await adb.connectWifiByMdnsName(mdnsSerial);
    if (r.ok) {
      // 探活：adb 的 transport 可能是「僵尸」（already connected 但实际不通）
      const alive = await adb
        .runShellCommand(mdnsSerial, 'echo ok')
        .then((x) => x?.ok && /ok/.test(x.stdout || ''))
        .catch(() => false);
      if (alive) {
        // 拿到当前真实端口写回记录
        const store = readStore();
        const targetSaved = (store.savedDevices || []).find(
          (d) => d.serial === serial || (instanceForReconnect && d.mdnsInstance === instanceForReconnect)
        );
        let currentEndpoint = mdnsSerial;
        try {
          const md = await adb.listMdnsServices();
          const svc = (md.services || []).find((s) => s.instance === instanceForReconnect);
          if (svc?.endpoint) {
            currentEndpoint = svc.endpoint;
            if (targetSaved) {
              targetSaved.ip = svc.ip;
              targetSaved.port = svc.port;
              targetSaved.serial = svc.endpoint;
              writeStore(store);
            }
          }
        } catch {}
        return res.json({
          ok: true,
          serial: currentEndpoint,
          message: `已重连 ${currentEndpoint}（按 mDNS 名自动找到最新端口，免二次配对）`,
        });
      }
    }
  }

  // 1. STRICT identity match only (never blindly grab an unrelated connectable[0]!)
  const matched =
    connectable.find((s) => mdnsInstance && s.instance === mdnsInstance) ||
    connectable.find((s) => serial && String(serial).startsWith(s.instance)) ||
    connectable.find(
      (s) => ip && s.ip === ip && !otherOwnedInstances.has(s.instance) && (!mdnsInstance || s.instance === mdnsInstance)
    ) ||
    null;

  if (matched) {
    const r = await adb.connectWifi(matched.ip, matched.port);
    if (r.ok) {
      const store = readStore();
      const targetSaved = (store.savedDevices || []).find(
        (d) => d.serial === serial || (mdnsInstance && d.mdnsInstance === mdnsInstance)
      );
      if (targetSaved) {
        targetSaved.ip = matched.ip;
        targetSaved.port = matched.port;
        targetSaved.mdnsInstance = matched.instance;
        targetSaved.serial = matched.endpoint;
        writeStore(store);
      }
    }
    return res.json({
      ok: r.ok,
      serial: matched.endpoint,
      message: r.ok
        ? `已重连 ${matched.endpoint}（自动发现最新端口，免二次配对）`
        : r.message,
    });
  }

  // 2. Fallback to saved IP:port (only reconnects to that exact device's saved IP)
  if (ip) {
    const r = await adb.connectWifi(ip, port || 5555);
    return res.json({
      ok: r.ok,
      serial: `${ip}:${port || 5555}`,
      message: r.ok ? `已重连 ${ip}:${port || 5555}` : `重连失败：${r.message}（该设备当前未广播无线调试，请检查手机无线调试开关）`,
    });
  }

  return res.json({
    ok: false,
    message: '未在局域网发现该设备，请确认手机已打开「无线调试」并连在同一个 Wi-Fi',
  });
});

app.post('/api/devices/reconnect-trusted', async (_req, res) => {
  const mdns = await adb.listMdnsServices();
  const connectable = (mdns.services || []).filter((s) => s.isConnectable);
  if (connectable.length === 0) {
    return res.json({
      ok: false,
      connected: [],
      message: '局域网暂未发现已信任的无线调试设备，请确认手机已开启「无线调试」并处于同一 Wi-Fi',
    });
  }
  const results = [];
  for (const svc of connectable) {
    const r = await adb.connectWifi(svc.ip, svc.port);
    results.push({ endpoint: svc.endpoint, instance: svc.instance, ...r });
  }
  const anyOk = results.some((r) => r.ok);
  res.json({
    ok: anyOk,
    connected: results,
    message: anyOk
      ? `已自动重连 ${results.filter((r) => r.ok).map((r) => r.endpoint).join(', ')}（免二次配对）`
      : results.map((r) => r.message).join('; '),
  });
});

app.post('/api/devices/connect', async (req, res) => {
  const { ip, port = 5555, name, save = false } = req.body || {};
  const result = await adb.connectWifi(ip, port);
  let deviceInfo = null;
  if (result.ok && result.target) {
    deviceInfo = await adb.getDeviceInfo(result.target);
    const mdns = await adb.listMdnsServices();
    const matched = (mdns.services || []).find(
      (s) => s.isConnectable && (s.endpoint === result.target || s.ip === String(ip).trim())
    );
    deviceInfo.ip = String(ip).trim();
    deviceInfo.port = Number(port) || 5555;
    deviceInfo.mode = 'wifi';
    deviceInfo.mdnsInstance = matched?.instance || '';
    if (save) {
      saveConfirmedDeviceToStore({
        ...deviceInfo,
        name: name?.trim() || deviceInfo.displayName,
      });
    }
  }
  res.json({ ...result, device: deviceInfo });
});

app.post('/api/devices/pair', async (req, res) => {
  const { ip, port, pairingCode } = req.body || {};
  const result = await adb.pairWifi(ip, port, pairingCode);
  if (!result.ok) {
    return res.json({ ...result, autoConnected: false, device: null });
  }

  // Pairing succeeded! Now automatically discover the connection port via mDNS and connect!
  let autoConnected = false;
  let deviceInfo = null;
  const cleanIp = String(ip || '').trim();
  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise((r) => setTimeout(r, 900));
    const mdns = await adb.listMdnsServices();
    const connectable = (mdns.services || []).filter((s) => s.isConnectable);
    const target = connectable.find((s) => s.ip === cleanIp) || null;
    if (target) {
      const conn = await adb.connectWifi(target.ip, target.port);
      if (conn.ok) {
        autoConnected = true;
        deviceInfo = await adb.getDeviceInfo(target.endpoint);
        deviceInfo.ip = target.ip;
        deviceInfo.port = target.port;
        deviceInfo.mode = 'wifi';
        deviceInfo.mdnsInstance = target.instance;
        break;
      }
    }
  }

  res.json({
    ...result,
    autoConnected,
    device: deviceInfo,
    message: autoConnected
      ? `配对并自动连接成功：${deviceInfo.displayName} (${deviceInfo.serial})`
      : '配对成功！但未自动扫描到连接端口，请填写手机「无线调试」主界面上方的连接端口完成连接。',
  });
});

/**
 * 解析 iOS 设备**当前**的 WDA 地址。
 *
 * iOS 的隧道地址每次重建都会变 —— serial 里存的那个可能已经指向一条
 * 死掉的隧道。所以先按隧道地址反查活跃连接，拿到现在真正能用的那个；
 * 查不到才退回 serial 里的地址。
 */
function resolveIosEndpoint(serial) {
  const parsed = iosWda.parseIosSerial(serial);
  const active = iosWireless.findByWdaHost(parsed.host);
  if (active && active.wdaHost) {
    return { host: active.wdaHost, wdaPort: active.wdaPort || parsed.wdaPort };
  }
  return parsed;
}

function saveConfirmedDeviceToStore(device) {
  const store = readStore();
  if (!store.savedDevices) store.savedDevices = [];
  if (!store.deviceSettings) store.deviceSettings = {};

  // 去重按**物理设备唯一编号**（deviceIdentity.js）：
  //   iOS     → ios:<UDID>
  //   Android → adb:<真序列号>（USB 与 Wi-Fi 是同一个值）
  // 不用 serial 去重 —— serial 是会变的地址（Wi-Fi 端口、隧道 IPv6），
  // 按它去重会让同一台手机在列表里出现多条、显示设置散落在好几个 key 上。
  const deviceKey = deviceIdentityKey(device);
  const isIosDevice = device.mode === 'ios-wda' || iosWda.isIosSerial(device.serial);
  const deviceUdid = device.udid || '';

  const existing = store.savedDevices.find((d) => {
    if (d.deviceKey && d.deviceKey === deviceKey) return true;
    // 老数据没有 deviceKey 时，用 UDID / mdnsInstance 兜底匹配
    if (isIosDevice && deviceUdid && d.udid === deviceUdid) return true;
    return (
      d.serial === device.serial ||
      (device.mdnsInstance && d.mdnsInstance && d.mdnsInstance === device.mdnsInstance)
    );
  });

  let record;
  if (existing) {
    // 同一台设备重新注册：把旧的记录连同它的设置一起清掉再重建，
    // 否则会留下一堆指向已失效地址的孤儿设置。
    if (existing.serial !== device.serial) {
      delete store.deviceSettings[existing.serial];
      store.savedDevices = store.savedDevices.filter((d) => d.id !== existing.id);
    } else {
      existing.name = device.name || existing.name;
      existing.mode = device.mode || existing.mode;
      existing.ip = device.ip || existing.ip;
      existing.port = device.port ?? existing.port;
      if (device.mjpegPort) existing.mjpegPort = device.mjpegPort;
      existing.mdnsInstance = device.mdnsInstance || existing.mdnsInstance;
      if (deviceUdid) existing.udid = deviceUdid;
      if (device.modelCode) existing.modelCode = device.modelCode;
      if (device.model) existing.model = device.model;
      record = existing;
    }
  }

  if (!record) {
    record = {
      id: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: device.name || device.displayName || device.serial,
      serial: device.serial,
      // 物理设备唯一编号 —— 去重、显示设置、报告归属都用它，
      // serial 只是「当前怎么连上它」的运行时信息
      deviceKey,
      mode: device.mode || 'wifi',
      ip: device.ip || '',
      ...(device.lanIp ? { lanIp: device.lanIp } : {}),
      port: device.port ?? null,
      ...(device.mjpegPort ? { mjpegPort: device.mjpegPort } : {}),
      ...(deviceUdid ? { udid: deviceUdid } : {}),
      ...(device.model ? { model: device.model } : {}),
      ...(device.modelCode ? { modelCode: device.modelCode } : {}),
      mdnsInstance: device.mdnsInstance || '',
      note:
        device.mode === 'ios-wda'
          ? 'iOS 无线设备（Wi-Fi 隧道 + WebDriverAgent），实时投屏与控制'
          : '通过新增设备向导添加，离线后可一键免配对重连',
      createdAt: new Date().toISOString(),
    };
    store.savedDevices.unshift(record);
  }

  if (device.screenWidth && device.screenHeight) {
    // 显示设置按 **deviceKey** 存 —— 之前按 serial 存，而 serial 是会变的地址
    // （Wi-Fi 端口、隧道 IPv6），于是同一台手机攒了 8 条设置，改了却不生效。
    const prevSettings = findReusableDeviceSettings(store, device.serial) || {};
    const isIos = device.mode === 'ios-wda' || iosWda.isIosSerial(device.serial);
    store.deviceSettings[deviceKey] = {
      streamWidth: 480,
      streamFps: 30,
      streamBitrate: 2000000,
      streamMode: isIos ? 'mjpeg' : 'scrcpy',
      ...prevSettings,
      ...(isIos ? { streamMode: 'mjpeg', userPinnedMode: true } : {}),
      screenWidth: device.screenWidth,
      screenHeight: device.screenHeight,
      density: device.density || prevSettings.density || 480,
    };
  }

  // 登记设备 = 用户明确要这台机器 → **把它从删除黑名单里彻底移除**。
  // 必须清掉**所有别名**：只清 serial / mdnsInstance 是不够的，
  // 因为黑名单里可能存着 `xxx._adb-tls-connect._tcp` 或 deviceKey 这种形态
  // （结果就是「设备明明在线，列表里却看不到」）。
  if (store.dismissedDevices) {
    const aliases = deviceAliasKeys(device, device.serial);
    store.dismissedDevices = store.dismissedDevices.filter((k) => !aliases.has(k));
  }

  writeStore(store);
  return record;
}

/**
 * 一台设备的**所有可能别名**。
 *
 * 为什么需要这个：
 * 同一台 Android 设备在不同场景下会以多种形态出现 ——
 *   - `192.168.3.78:45773`（IP:port，端口每次重开无线调试都会变）
 *   - `adb-10AE9T0CLA000HH-WUipxv`（mDNS 实例名）
 *   - `adb-10AE9T0CLA000HH-WUipxv._adb-tls-connect._tcp`（adb 里的完整 serial）
 *   - `adb:10AE9T0CLA000HH`（物理设备唯一编号 deviceKey）
 *
 * `dismissedDevices`（用户删掉的设备黑名单）如果只按其中一种形态记录，
 * 就会出现「删了又冒出来」或者「重新登记了还是被屏蔽」——
 * 后者更坑：设备明明在线，平台列表里却看不到。
 *
 * 所以登记/删除时都用这个函数算出**全部别名**，一次性对齐。
 */
function deviceAliasKeys(device, serial) {
  const keys = new Set();
  const s = String(serial || device?.serial || '').trim();
  if (s) keys.add(s);

  const addMdns = (instance) => {
    const inst = String(instance || '').trim();
    if (!inst) return;
    keys.add(inst);
    keys.add(`${inst}._adb-tls-connect._tcp`);
    // 反向：完整 serial → 实例名
    const m = inst.match(/^(adb-[A-Za-z0-9_.-]+?)(?:\._adb-tls-connect\._tcp)?$/);
    if (m && m[1] !== inst) {
      keys.add(m[1]);
      keys.add(`${m[1]}._adb-tls-connect._tcp`);
    }
  };

  addMdns(device?.mdnsInstance);
  // serial 本身可能就是 mDNS 形态
  const m = s.match(/^(adb-[A-Za-z0-9_.-]+?)(?:\._adb-tls-connect\._tcp)?$/);
  if (m) addMdns(m[1]);

  const identity = deviceIdentityKey({ ...(device || {}), serial: s });
  if (identity) keys.add(identity);

  return keys;
}

/**
 * 清理重复的 iOS 设备记录（**保守策略**）。
 *
 * ⚠ 之前这个函数用「WDA 地址连不上」来判断记录失效并删除 —— 这是错的：
 *   iOS 记录里存的是**隧道地址**，每次重建隧道都会变；重建期间地址暂时不可达，
 *   于是用户的设备记录被误删、设备从列表里消失（只看到 vivo 那台 Android）。
 *
 * 现在只删一种确定无用的：**同一台设备（UDID 相同）的重复记录** ——
 * 保留最新那条，其余是历史残留。除此之外一律不动。
 */
async function pruneStaleIosDevices(keepSerial) {
  const store = readStore();
  const iosDevices = (store.savedDevices || []).filter(
    (d) => (d.mode === 'ios-wda' || iosWda.isIosSerial(d.serial)) && d.serial !== keepSerial
  );
  if (!iosDevices.length) return { removed: [] };

  // 按 UDID 分组：同一台设备有多条记录时，保留最新的那条（createdAt 最大的）
  const byUdid = new Map();
  for (const d of iosDevices) {
    if (!d.udid) continue; // 没有 udid 的老记录无法判断身份，不动它
    const list = byUdid.get(d.udid) || [];
    list.push(d);
    byUdid.set(d.udid, list);
  }

  const removed = [];
  for (const list of byUdid.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    for (const stale of list.slice(1)) {
      removed.push({ id: stale.id, name: stale.name, serial: stale.serial });
    }
  }
  if (!removed.length) return { removed };

  const ids = new Set(removed.map((r) => r.id));
  const serials = new Set(removed.map((r) => r.serial));
  store.savedDevices = store.savedDevices.filter((d) => !ids.has(d.id));
  if (store.deviceSettings) {
    for (const s of serials) delete store.deviceSettings[s];
  }
  if (store.dismissedDevices) {
    store.dismissedDevices = store.dismissedDevices.filter((k) => !serials.has(k));
  }
  writeStore(store);
  return { removed };
}

app.post('/api/devices/connect-ios', async (req, res) => {
  const {
    host,
    wdaPort = 8100,
    mjpegPort = 9100,
    name,
    save = false,
    udid,
    deviceName,
    productType,
  } = req.body || {};
  // host 可能是 IPv4（192.168.1.101）、IPv6 字面量（fd00::1 或 [fd00::1]）。
  // 不能按 ':' 切 —— 那会把 IPv6 切坏。这里只剥协议前缀和路径，
  // 方括号交给 iosWda.parseIosSerial 处理。
  const cleanHost = String(host || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim()
    .replace(/^\[|\]$/g, '');
  const portNum = Number(wdaPort) || 8100;
  const mjpegNum = Number(mjpegPort) || 9100;
  if (!cleanHost) {
    return res.json({ ok: false, message: '请输入 iPhone 或 Mac 的局域网 IP 地址' });
  }
  try {
    const info = await iosWda.getIosDeviceInfo(cleanHost, portNum, mjpegNum, {
      udid,
      deviceName,
      productType,
    });
    if (save) {
      saveConfirmedDeviceToStore({
        ...info,
        name: name?.trim() || info.displayName,
        mode: 'ios-wda',
        ip: cleanHost,
        port: portNum,
        mjpegPort: mjpegNum,
      });
    }
    res.json({
      ok: true,
      device: info,
      message: `已连通 iOS WDA：${info.displayName} (${cleanHost}:${portNum})`,
    });
  } catch (err) {
    res.json({
      ok: false,
      device: null,
      message: `连接 WDA 失败 (${cleanHost}:${portNum})：${err.message}`,
    });
  }
});

// ---------------------------------------------------------------------------
// iPhone 无线连接（Wi-Fi 隧道 + 远程 WDA）
//
// 与上面的 connect-ios 的区别：那个要求用户自己在 Mac + Xcode 里跑 WDA
// 并把 8100 暴露到局域网；而 iOS 的 8100 并不对外开放，
// 必须先经 Wi-Fi lockdown 建隧道才能访问 —— 这里把已验证的隧道方案接进来。
//
// 建隧道要 30~90s，所以是异步的：先创建连接拿 id，再轮询状态。
// ---------------------------------------------------------------------------

/** 本机是否具备无线连接的先决条件（配对记录 + pymobiledevice3） */
app.get('/api/ios/wireless/preflight', (_req, res) => {
  const pairing = iosWireless.hasPairingRecord();
  const pmdBin = iosWireless.resolvePmdBin();
  const pmdPy = iosWireless.resolvePmdPython();
  const paired = iosWireless.listPairedDevices();
  res.json({
    ok: true,
    ready: Boolean(pairing.ok && pmdBin),
    hasPairingRecord: Boolean(pairing.ok),
    pairingUdid: pairing.udid,
    pairedDevices: paired.map((d) => d.udid),
    pymobiledevice3: Boolean(pmdBin),
    pymobiledevice3Bin: pmdBin,
    python: pmdPy,
  });
});

/** 扫描局域网里的 Apple 设备（mDNS，走包里的 find-device.sh） */
app.get('/api/ios/wireless/scan', async (_req, res) => {
  const result = await iosWireless.scanLocalDevices();
  res.json(result);
});

/** 创建一条无线连接（异步建隧道） */
app.post('/api/ios/wireless/connect', async (req, res) => {
  const {
    host,
    udid,
    bundle,
    mode,
    save = false,
    name,
    deviceName,
    productType,
  } = req.body || {};
  const cleanHost = String(host || '').trim().replace(/^https?:\/\//i, '').split('/')[0].trim();
  if (!cleanHost) {
    return res.json({ ok: false, message: '请填写 iPhone 的 Wi-Fi IP 地址' });
  }

  const pairing = iosWireless.hasPairingRecord(udid);
  if (!pairing.ok) {
    return res.json({
      ok: false,
      message: udid
        ? `这台主机没有该设备（${udid}）的配对记录，无法建立无线连接`
        : '这台主机还没有任何 iPhone 配对记录，无法建立无线连接',
    });
  }

  // 同一台设备只保留一条隧道（不同设备之间可以并存、互不影响）。
  // ⚠ 顺序很重要：**先拆旧的，再建新的**。
  // 反过来的话，stopByUdid 里的 findByUdid 会先找到刚放进表的这条新连接，
  // 把它当成「旧的」停掉 —— 结果就是每次新增设备都连不上。
  await iosWireless.stopByUdid(pairing.udid);

  const conn = new iosWireless.WirelessConnection({
    host: cleanHost,
    udid: pairing.udid,
    bundle,
    mode,
  });
  iosWireless.connections.set(conn.id, conn);

  // 后台推进，失败也会落到 conn.state/error 上
  conn
    .start()
    .then(async () => {
      // 顺手把设备信息取出来（顺带验证 WDA 真的可用）
      try {
        const info = await iosWda.getIosDeviceInfo(conn.wdaHost, conn.wdaPort, 9100, {
          udid: pairing.udid,
          deviceName,
          productType,
        });
        conn.deviceInfo = { ...conn.deviceInfo, ...info };
        if (save) {
          const record = saveConfirmedDeviceToStore({
            ...info,
            name: name?.trim() || info.displayName,
            mode: 'ios-wda',
            ip: conn.wdaHost,
            // lanIp：设备在局域网里的真实地址 —— 重建隧道要靠它。
            // ip 存的是隧道地址（每次建隧道都变），拿它去重建隧道找不到设备。
            lanIp: cleanHost,
            port: conn.wdaPort,
            mjpegPort: 9100,
            udid: pairing.udid,
            // 记下这台设备上 WDA 的 bundle id —— 重建隧道时要用，
            // 不同设备可能签成不同的 bundle id
            ...(conn.bundle ? { wdaBundleId: conn.bundle } : {}),
          });
          conn.deviceInfo.savedId = record.id;
          // 顺手清掉失效的旧 iOS 记录（隧道地址每次都变，旧的永远连不上）
          const pruned = await pruneStaleIosDevices(record.serial);
          if (pruned.removed.length) {
            console.log(
              `[AutoQA] 清理了 ${pruned.removed.length} 条失效的 iOS 设备记录：${pruned.removed
                .map((r) => r.name)
                .join('、')}`
            );
          }
        }
      } catch (err) {
        // 连不上通常意味着隧道那端的 WDA 实际没起来
        // （最常见：设备锁屏，iOS 不允许在锁屏时启动 XCTest runner）
        conn._say(
          `设备信息读取失败：${err.message}` +
            '（若是连接被拒绝，多半是设备锁屏导致 WebDriverAgent 没起来 —— 请解锁后重试）'
        );
      }
    })
    .catch(() => {
      /* 错误已在 conn.error 里 */
    });

  res.json({
    ok: true,
    connectionId: conn.id,
    mode: conn.mode,
    message: '正在建立无线连接…',
  });
});

/** 轮询连接进度 */
app.get('/api/ios/wireless/status/:id', (req, res) => {
  const conn = iosWireless.getConnection(req.params.id);
  if (!conn) return res.json({ ok: false, message: '连接不存在或已过期' });
  res.json({ ok: true, connection: conn.info() });
});

/** 断开无线连接 */
app.post('/api/ios/wireless/disconnect/:id', async (req, res) => {
  const conn = iosWireless.getConnection(req.params.id);
  if (!conn) return res.json({ ok: true, message: '连接已不存在' });
  // manual=true：用户主动取消 —— 抑制一段时间的自动重连，
  // 否则守护器立刻又把它拉起来，「取消」等于没生效
  await iosWireless.stopByUdid(conn.udid, { manual: true });
  res.json({ ok: true, message: '已断开无线连接' });
});

/** 列出所有无线连接 */
app.get('/api/ios/wireless/connections', (_req, res) => {
  res.json({ ok: true, connections: iosWireless.listConnections() });
});

// ---------------------------------------------------------------------------
// iPhone 设备注册（新增路径，与既有连接流程互不影响）
//
// 用户只需要给一个文件：<UDID>.plist（lockdown 配对记录）。
// 其余信息全部自动获取：
//   - 设备名 / iOS 版本  ← lockdown info
//   - WDA bundle id      ← apps list（不管签成什么 bundle id 都能认出来）
//   - 签名身份 / team    ← apps list 的 SignerIdentity / Entitlements
// ---------------------------------------------------------------------------

/**
 * 「怎么拿到配对记录」的操作提示。
 *
 * 用户第一次接一台新 iPhone 时，卡点就是这一步 ——
 * 把命令按**本机真实路径**拼出来，别让他去猜 pymobiledevice3 装在哪。
 */
app.get('/api/ios/register/hint', (_req, res) => {
  const pmdBin = iosWireless.resolvePmdBin();
  const pairDir = path.join(os.homedir(), '.local', 'share', 'pymobiledevice3');
  const dumpScript = path.join(__dirname, '..', 'vendor', 'wda-remote-min', 'dump-pair-record.py');

  res.json({
    ok: true,
    hasPmd: Boolean(pmdBin),
    // 主路径：插一次 USB 配对（不需要 Mac）
    pairCommand: pmdBin ? `sudo ${pmdBin} lockdown pair` : 'sudo pymobiledevice3 lockdown pair',
    pairRecordDir: pairDir,
    // 备选：从已信任的 Mac 导出
    dumpCommand: fs.existsSync(dumpScript)
      ? `python3 ${dumpScript} <目录> <UDID>`
      : 'python3 dump-pair-record.py <目录> <UDID>',
    hasDumpScript: fs.existsSync(dumpScript),
  });
});

/** 校验并安装配对记录 */
app.post('/api/ios/register', async (req, res) => {
  const { filename = '', contentBase64 = '' } = req.body || {};
  if (!contentBase64) {
    return res.json({ ok: false, message: '没有收到配对记录内容' });
  }

  const udid = iosRegister.udidFromFilename(filename);
  if (!udid) {
    return res.json({
      ok: false,
      message:
        '文件名不对 —— 配对记录必须命名为 <UDID>.plist（例如 00008030-001122334455.plist）。UDID 就是文件名里那一串。',
    });
  }

  let buffer;
  try {
    buffer = Buffer.from(contentBase64, 'base64');
  } catch {
    return res.json({ ok: false, message: '配对记录内容不是有效的 base64' });
  }
  if (!buffer.length) {
    return res.json({ ok: false, message: '配对记录内容为空' });
  }

  const check = await iosRegister.validatePairRecord(buffer, filename);
  if (!check.ok) {
    return res.json({ ok: false, message: check.error || '配对记录校验失败' });
  }

  const installed = await iosRegister.installPairRecord(udid, buffer);
  const warnings = [];
  if (!installed.root) {
    warnings.push(
      installed.rootError ||
        '未能写入 root 目录 —— 建隧道时可能读不到该配对记录（需要免密 sudo）'
    );
  }

  res.json({
    ok: true,
    udid,
    installed: { user: installed.user, root: installed.root },
    warnings,
    message: `配对记录已注册：${udid}`,
  });
});

/** 探测设备信息 + WDA 签名 */
app.get('/api/ios/register/probe', async (req, res) => {
  const host = String(req.query.host || '').trim();
  const udid = String(req.query.udid || '').trim();
  if (!host && !udid) {
    return res.json({ ok: false, message: '请提供 iPhone 的 Wi-Fi IP 或 UDID' });
  }

  // 没给 IP → 按 UDID 自动定位（已知 IP 优先，匹配不到再扫网段）
  let result;
  let via = '';
  if (!host) {
    const store = readStore();
    const known = (store.savedDevices || []).find((d) => d.udid === udid);
    const located = await iosRegister.locateDevice(udid, known?.lanIp);
    if (!located.ok) {
      return res.json({
        ok: false,
        message: located.error || '找不到这台设备',
      });
    }
    via = located.via;
    result = {
      ok: true,
      device: located.device,
      wda: located.wda,
      wdaCandidates: located.wdaCandidates || [],
      error: null,
    };
  } else {
    result = await iosRegister.probeDevice(host, udid);
  }

  res.json({
    ok: Boolean(result.ok),
    device: result.device || null,
    ip: result.device?.ip || host || '',
    wda: result.wda || null,
    wdaCandidates: result.wdaCandidates || [],
    via,
    message: result.error || (result.ok ? '探测完成' : '探测失败'),
  });
});


app.post('/api/devices/confirm-add', async (req, res) => {
  const payload = req.body || {};
  if (!payload.serial) return res.status(400).json({ ok: false, message: '缺少设备序列号' });
  const record = saveConfirmedDeviceToStore(payload);
  res.json({ ok: true, device: record });
});

app.get('/api/devices/usb-scan', async (_req, res) => {
  const live = await adb.listLiveDevices();
  const usbList = (live.devices || []).filter((d) => d.mode === 'usb' && d.state === 'device');
  const enriched = [];
  for (const d of usbList) {
    const info = await adb.getDeviceInfo(d.serial);
    enriched.push({ ...info, mode: 'usb' });
  }
  res.json({ ok: true, devices: enriched });
});

// ==================== QR CODE WIRELESS PAIRING WIZARD ====================
app.post('/api/devices/qr-session/start', async (_req, res) => {
  try {
    const id = `qr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const serviceName = `studio-${crypto.randomBytes(4).toString('hex')}`;
    const password = String(crypto.randomInt(100000, 999999));
    // Official Android 11+ Wireless Debugging QR payload format
    const qrPayload = `WIFI:T:ADB;S:${serviceName};P:${password};;`;
    const qrSvg = await QRCode.toString(qrPayload, {
      type: 'svg',
      margin: 1,
      width: 220,
      color: { dark: '#09090b', light: '#ffffff' },
    });

    const session = {
      id,
      serviceName,
      password,
      qrPayload,
      qrSvg,
      phase: 'waiting_scan', // waiting_scan | pairing | connecting | ready | error | expired
      message: '请用手机打开「无线调试 → 使用二维码配对设备」扫描此二维码',
      device: null,
      createdAt: Date.now(),
      expiresAt: Date.now() + 90000,
      cancelled: false,
    };
    qrSessions.set(id, session);

    // Return QR SVG immediately (<10ms) — never block HTTP response on adb mdns!
    res.json({
      id: session.id,
      qrSvg: session.qrSvg,
      phase: session.phase,
      message: session.message,
      expiresAt: session.expiresAt,
    });

    // Background polling loop (handles initial mDNS snapshot + scan detection asynchronously)
    (async () => {
      try {
        const initialMdns = await adb.listMdnsServices();
        if (session.cancelled) return;
        if (!initialMdns.ok) {
          session.phase = 'error';
          session.message =
            '当前服务器 ADB 不支持 mDNS 扫码发现（常见于 Ubuntu apt 旧版 adb），请升级 platform-tools 或改用「6 位配对码 / Wi-Fi 直连」。';
          return;
        }
        const existingPairEndpoints = new Set(
          (initialMdns.services || []).filter((s) => s.isPairing).map((s) => s.endpoint)
        );

        while (!session.cancelled && Date.now() < session.expiresAt) {
          await new Promise((r) => setTimeout(r, 1200));
          if (session.cancelled) return;

          const mdns = await adb.listMdnsServices();
          if (!mdns.ok) continue;
          const pairingList = (mdns.services || []).filter((s) => s.isPairing);
          const targetPair =
            pairingList.find((s) => s.instance === serviceName) ||
            pairingList.find((s) => !existingPairEndpoints.has(s.endpoint)) ||
            pairingList[0];

          if (!targetPair) continue;

          session.phase = 'pairing';
          session.message = `已检测到手机扫码 (${targetPair.endpoint})，正在自动完成配对...`;

          const pairRes = await adb.pairWifi(targetPair.ip, targetPair.port, password);
          if (session.cancelled) return;
          if (!pairRes.ok) {
            session.phase = 'error';
            session.message = pairRes.message || '扫码配对失败，请刷新二维码重试';
            return;
          }

          session.phase = 'connecting';
          session.message = '配对成功！正在自动发现连接端口并建立连接...';

          let connectedDevice = null;
          for (let attempt = 0; attempt < 8 && !session.cancelled; attempt++) {
            await new Promise((r) => setTimeout(r, 900));
            const m2 = await adb.listMdnsServices();
            const connList = (m2.services || []).filter((s) => s.isConnectable);
            const targetConn = connList.find((s) => s.ip === targetPair.ip) || null;
            if (targetConn) {
              const connRes = await adb.connectWifi(targetConn.ip, targetConn.port);
              if (connRes.ok) {
                const info = await adb.getDeviceInfo(targetConn.endpoint);
                connectedDevice = {
                  ...info,
                  ip: targetConn.ip,
                  port: targetConn.port,
                  mode: 'wifi',
                  mdnsInstance: targetConn.instance,
                };
                break;
              }
            }
          }

          if (session.cancelled) return;
          if (connectedDevice) {
            session.phase = 'ready';
            session.device = connectedDevice;
            session.message = `连接成功！已识别设备 ${connectedDevice.displayName}`;
            return;
          } else {
            session.phase = 'error';
            session.message =
              '配对已完成，但未能自动发现连接端口（可能局域网拦截了 mDNS），请切到「Wi-Fi 直连」填入主界面 IP 和端口即可。';
            return;
          }
        }

        if (!session.cancelled && session.phase === 'waiting_scan') {
          session.phase = 'expired';
          session.message = '二维码已过期，请点击刷新重新生成';
        }
      } catch (err) {
        session.phase = 'error';
        session.message = `扫码配对异常: ${err.message}`;
      }
    })();
  } catch (err) {
    res.status(500).json({ ok: false, error: `生成二维码失败: ${err.message}` });
  }
});

app.get('/api/devices/qr-session/:id', (req, res) => {
  const session = qrSessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'QR session not found' });
  res.json({
    id: session.id,
    phase: session.phase,
    message: session.message,
    device: session.device,
  });
});

app.delete('/api/devices/qr-session/:id', (req, res) => {
  const session = qrSessions.get(req.params.id);
  if (session) {
    session.cancelled = true;
    qrSessions.delete(req.params.id);
  }
  res.json({ ok: true });
});

app.post('/api/devices/disconnect', async (req, res) => {
  const { target } = req.body || {};
  const result = await adb.disconnectWifi(target);
  res.json(result);
});

app.post('/api/devices/tcpip', async (req, res) => {
  const { serial, port = 5555 } = req.body || {};
  const result = await adb.enableTcpip(serial, port);
  res.json(result);
});

app.patch('/api/devices/saved/:id', (req, res) => {
  const store = readStore();
  const target = (store.savedDevices || []).find((d) => d.id === req.params.id);
  if (!target) return res.status(404).json({ ok: false, error: '设备不存在' });
  const nextName = String(req.body?.name || '').trim();
  if (!nextName) return res.status(400).json({ ok: false, error: '设备名称不能为空' });
  target.name = nextName;
  writeStore(store);
  res.json({ ok: true, device: target });
});

app.delete('/api/devices/saved/:id', async (req, res) => {
  const store = readStore();
  const id = req.params.id;
  if (id === 'demo-android-01') {
    return res.status(400).json({ ok: false, error: '内置演示机不可删除' });
  }
  const target = (store.savedDevices || []).find((d) => d.id === id);
  const serialFromEphemeral = id.startsWith('live-') ? id.slice(5) : '';
  const serial = target?.serial || serialFromEphemeral;

  store.savedDevices = (store.savedDevices || []).filter((d) => d.id !== id);
  if (!store.dismissedDevices) store.dismissedDevices = [];
  // 记下**所有别名** —— 设备会以 IP:port / mDNS 实例名 / 完整 mDNS serial /
  // 物理唯一编号等多种形态出现，只记一种的话它换个形态就又冒出来了。
  const aliases = deviceAliasKeys(target || {}, serial);
  for (const key of aliases) {
    if (!store.dismissedDevices.includes(key)) store.dismissedDevices.push(key);
  }
  writeStore(store);

  // Also disconnect Wi-Fi ADB session so it doesn't linger in background
  if (serial && !serial.startsWith('DEMO-')) {
    await adb.disconnectWifi(serial).catch(() => {});
  }
  // 恢复手机被平台改过的系统设置（屏幕永不熄灭 / Doze 关闭）——
  // 别把用户的手机留在「永不熄屏」状态
  if (target && target.mode === 'wifi') {
    const cfg = findReusableDeviceSettings(store, serial);
    if (cfg?.keepAlive) {
      await adb.setKeepAlive(serial, false).catch(() => {});
    }
  }
  res.json({ ok: true });
});

function findReusableDeviceSettings(store, serial) {
  const map = store.deviceSettings || {};

  // ① 先按物理设备唯一编号找（这是现在的正式存储键）
  const saved = (store.savedDevices || []).find((d) => d.serial === serial);
  const key = deviceIdentityKey({ ...(saved || {}), serial });
  if (map[key]) return map[key];

  // ② 老数据（按 serial 存的）回退：同一台设备的任意一把旧 key
  if (saved?.udid) {
    for (const [k, v] of Object.entries(map)) {
      if (k.includes(saved.udid)) return { ...v };
    }
  }
  if (saved?.mdnsInstance) {
    for (const [k, v] of Object.entries(map)) {
      if (k.startsWith(saved.mdnsInstance)) return { ...v };
    }
  }
  if (map[serial]) return map[serial];
  // Match by same physical device (mdnsInstance or IP) when Wi-Fi debugging port changes
  const ip = String(serial).includes(':') ? String(serial).split(':')[0] : '';
  const byIp = (store.savedDevices || []).find((d) => d.serial === serial || (ip && d.ip === ip));
  if (byIp?.mdnsInstance) {
    for (const [k, v] of Object.entries(map)) {
      if (k.startsWith(byIp.mdnsInstance)) return { ...v };
    }
  }
  if (ip) {
    for (const [k, v] of Object.entries(map)) {
      if (k.startsWith(`${ip}:`)) return { ...v };
    }
  }
  return null;
}

async function getOrInitDeviceSettings(serial) {
  const store = readStore();
  if (!store.deviceSettings) store.deviceSettings = {};
  const isIos = iosWda.isIosSerial(serial);
  const existing = findReusableDeviceSettings(store, serial);
  if (existing) {
    let dirty = false;
    // Upgrade legacy default 'mjpeg' entries to 'scrcpy' on Android unless user explicitly pinned a mode
    if (!isIos && !serial.startsWith('DEMO-') && existing.streamMode === 'mjpeg' && !existing.userPinnedMode) {
      existing.streamMode = 'scrcpy';
      dirty = true;
    }
    if (isIos && existing.streamMode === 'scrcpy') {
      existing.streamMode = 'mjpeg';
      dirty = true;
    }
    if (!store.deviceSettings[serial]) {
      store.deviceSettings[serial] = existing;
      dirty = true;
    }
    if (!existing.density) {
      if (isIos) {
        existing.density = 480;
      } else {
        const detected = await adb.getScreenSize(serial);
        existing.density = detected.density || 480;
      }
      store.deviceSettings[serial] = existing;
      dirty = true;
    }
    if (dirty) writeStore(store);
    return existing;
  }
  let detected = { width: 1080, height: 2400, density: 480 };
  if (isIos) {
    try {
      const { host, wdaPort } = resolveIosEndpoint(serial);
      const info = await iosWda.getIosDeviceInfo(host, wdaPort);
      detected = { width: info.screenWidth, height: info.screenHeight, density: info.density };
    } catch {
      detected = { width: 390, height: 844, density: 480 };
    }
  } else {
    detected = await adb.getScreenSize(serial);
  }
  const defaults = {
    screenWidth: detected.width || (isIos ? 390 : 1080),
    screenHeight: detected.height || (isIos ? 844 : 2400),
    density: detected.density || 480,
    streamWidth: 480,
    streamFps: 30,
    streamBitrate: 2000000,
    streamMode: serial.startsWith('DEMO-') ? 'snapshot' : isIos ? 'mjpeg' : 'scrcpy',
    userPinnedMode: isIos,
  };
  store.deviceSettings[serial] = defaults;
  writeStore(store);
  return defaults;
}

app.get('/api/devices/:serial/settings', async (req, res) => {
  const settings = await getOrInitDeviceSettings(req.params.serial);
  res.json(settings);
});

app.put('/api/devices/:serial/settings', async (req, res) => {
  const serial = req.params.serial;
  const current = await getOrInitDeviceSettings(serial);
  const body = req.body || {};
  const next = {
    screenWidth: Math.max(240, Math.min(4096, Number(body.screenWidth) || current.screenWidth)),
    screenHeight: Math.max(320, Math.min(8192, Number(body.screenHeight) || current.screenHeight)),
    density: Math.max(120, Math.min(960, Number(body.density) || current.density || 480)),
    streamWidth: Math.max(240, Math.min(1440, Number(body.streamWidth) || current.streamWidth)),
    streamFps: Math.max(5, Math.min(60, Number(body.streamFps) || current.streamFps)),
    streamBitrate: Math.max(500000, Math.min(12000000, Number(body.streamBitrate) || current.streamBitrate)),
    streamMode: ['scrcpy', 'mjpeg', 'snapshot'].includes(body.streamMode) ? body.streamMode : 'scrcpy',
    userPinnedMode: true,
  };
  const store = readStore();
  if (!store.deviceSettings) store.deviceSettings = {};
  store.deviceSettings[serial] = next;
  writeStore(store);
  res.json({ ok: true, settings: next });
});

app.post('/api/devices/:serial/detect-resolution', async (req, res) => {
  const serial = req.params.serial;
  const current = await getOrInitDeviceSettings(serial);
  if (iosWda.isIosSerial(serial)) {
    try {
      const { host, wdaPort } = resolveIosEndpoint(serial);
      const info = await iosWda.getIosDeviceInfo(host, wdaPort);
      const next = {
        ...current,
        screenWidth: info.screenWidth,
        screenHeight: info.screenHeight,
        density: info.density || 480,
      };
      const store = readStore();
      if (!store.deviceSettings) store.deviceSettings = {};
      store.deviceSettings[serial] = next;
      writeStore(store);
      return res.json({ ok: true, settings: next });
    } catch {
      return res.json({ ok: false, settings: current });
    }
  }
  const detected = await adb.getScreenSize(serial);
  const next = {
    ...current,
    screenWidth: detected.width,
    screenHeight: detected.height,
    density: detected.density || current.density || 480,
  };
  const store = readStore();
  if (!store.deviceSettings) store.deviceSettings = {};
  store.deviceSettings[serial] = next;
  writeStore(store);
  res.json({ ok: detected.ok, settings: next });
});

app.post('/api/devices/:serial/keep-alive', async (req, res) => {
  const serial = req.params.serial;
  if (serial.startsWith('DEMO-')) {
    return res.status(400).json({ ok: false, message: '演示设备无需防休眠保活' });
  }
  const enabled = Boolean(req.body?.enabled);
  const current = await getOrInitDeviceSettings(serial);
  const store = readStore();
  if (!store.deviceSettings) store.deviceSettings = {};
  store.deviceSettings[serial] = { ...current, keepAlive: enabled };
  writeStore(store);

  const result = await adb.setKeepAlive(serial, enabled);
  res.json({ ok: result.ok, keepAlive: enabled, message: result.message });
});

// Background 45s zero-interference ADB heartbeat for devices with keepAlive enabled
setInterval(async () => {
  try {
    const store = readStore();
    const live = await adb.listLiveDevices();
    if (!live.ok) return;
    const onlineWifi = (live.devices || []).filter((d) => d.state === 'device' && d.mode === 'wifi');
    for (const d of onlineWifi) {
      const cfg = findReusableDeviceSettings(store, d.serial);
      if (cfg?.keepAlive) {
        adb.pingHeartbeat(d.serial).catch(() => {});
      }
      // 预热 scrcpy 转码器：建会话要 ~1.5s，提前拉起来，
      // /screenshot?fast=1 才能稳定在毫秒级（否则会退化成 1.4s 的 adb screencap）。
      scrcpyStream.ensureJpegTranscoder(d.serial);
    }

    // 为「已登记」的无线设备**反复**下发保活设置。
    //
    // 为什么不能只在「第一次」开：设备掉线重连后（vivo 息屏就会掉），
    // 系统侧的设置可能已被重置，而平台这边 keepAlive 标记还是 true ——
    // 于是平台以为「保活开着」，实际没有，设备继续掉。
    // 所以每轮都重新下发一遍（幂等，4 条 adb 命令，代价很小）。
    //
    // 只对**用户主动登记过的**设备做（savedDevices），不碰没登记的机器。
    const keepAliveDevices = new Map();
    for (const dev of store.savedDevices || []) {
      if (dev.mode !== 'wifi' || !dev.ip) continue;
      const online = (live.devices || []).some(
        (d) => d.serial === dev.serial && d.state === 'device'
      );
      if (!online) continue;
      keepAliveDevices.set(dev.serial, dev);
    }
    for (const [serial, dev] of keepAliveDevices) {
      const r = await adb.setKeepAlive(serial, true).catch(() => null);
      if (!r?.ok) continue;

      // 唤醒保活：vivo 会钳制 screen_off_timeout（设了也只到 30 分钟），
      // 而熄屏一段时间后系统会回收无线调试 → 端口重置 → 设备消失 → 黑屏。
      // 定期发 KEYCODE_WAKEUP 重置系统的 inactivity 计时器，屏幕就不会休眠。
      const awake = await adb.keepScreenAwake(serial).catch(() => null);
      if (awake?.wasAsleep) {
        console.log(`[AutoQA] 设备 ${dev.name || serial} 屏幕已熄灭，已自动唤醒以保住无线调试连接`);
      }

      // 设置按**物理设备唯一编号**存 —— serial 会变（端口重置），
      // 按 serial 存会散成一堆失效的键
      const key = deviceIdentityKey(dev);
      const st = readStore();
      const cur = findReusableDeviceSettings(st, serial) || {};
      if (!st.deviceSettings) st.deviceSettings = {};
      st.deviceSettings[key] = { ...cur, keepAlive: true };
      writeStore(st);
      console.log(`[AutoQA] 已为设备 ${dev.name || serial} 保持防休眠保活：${r.message}`);
    }

    // 掉线设备自动重连：这类机器的无线调试会自己断（vivo 等机型息屏后
    // 系统会关掉无线调试 / 重启它并换端口），重连能救回来。
    //
    // ⚠ 不再要求 keepAlive —— 之前只有开了保活的设备才重连，
    //   于是「没开保活 + 掉线」的设备就永远离线了。
    //   ��重连只是 adb connect，成本很低，对所有登记过的无线设备都做。
    for (const dev of store.savedDevices || []) {
      if (dev.mode !== 'wifi' || !dev.ip) continue;
      const online = (live.devices || []).some(
        (d) =>
          d.state === 'device' &&
          (d.serial === dev.serial ||
            (dev.ip && String(d.serial).startsWith(`${dev.ip}:`)) ||
            (dev.mdnsInstance && String(d.serial).startsWith(`${dev.mdnsInstance}.`)))
      );
      if (online) continue;
      const reconnect = await adb.reconnectDevice({
        ip: dev.ip,
        port: dev.port,
        mdnsInstance: dev.mdnsInstance,
      });
      if (reconnect.ok) {
        console.log(`[AutoQA] 设备 ${dev.name || dev.serial} 已自动重连: ${reconnect.endpoint} (${reconnect.via})`);
        // 端口变了就更新记录 —— 关键是 **serial 也要改**。
        // serial 里就带着端口（`192.168.3.78:41733`），前端拿它拼取流 URL；
        // 只改 port 不改 serial 的话，前端会一直用旧端口请求 → 黑屏。
        if (reconnect.ip && reconnect.port) {
          const s2 = readStore();
          const target = (s2.savedDevices || []).find(
            (item) => item.id === dev.id || item.serial === dev.serial
          );
          if (target) {
            target.port = reconnect.port;
            target.ip = reconnect.ip;
            const newSerial = `${reconnect.ip}:${reconnect.port}`;
            if (target.serial !== newSerial) target.serial = newSerial;
            if (reconnect.mdnsInstance) target.mdnsInstance = reconnect.mdnsInstance;
            // 设备设置是按**物理设备唯一编号**存的（端口变了编号不变），
            // 所以这里不用搬 settings —— 顺便把旧的失效 serial 键清掉，避免堆积
            if (s2.deviceSettings) {
              for (const k of Object.keys(s2.deviceSettings)) {
                if (k === dev.serial && k !== target.deviceKey) delete s2.deviceSettings[k];
              }
            }
            writeStore(s2);
          }
        }
      }
    }
  } catch {}
}, 45000);

function pngBufferToJpeg(pngBuffer, width) {
  return new Promise((resolve) => {
    const ff = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'png_pipe',
      '-i',
      'pipe:0',
      '-vf',
      `scale=${width}:-2`,
      '-f',
      'mjpeg',
      '-q:v',
      '5',
      'pipe:1',
    ]);
    const chunks = [];
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('close', () => resolve(Buffer.concat(chunks)));
    ff.on('error', () => resolve(Buffer.alloc(0)));
    ff.stdin.end(pngBuffer);
  });
}

app.get('/api/devices/:serial/stream', async (req, res) => {
  const serial = req.params.serial;
  if (serial.startsWith('DEMO-')) {
    return res.status(400).json({ error: 'Demo device uses snapshot mode' });
  }

  // iOS WDA native MJPEG proxy (port 9100 with automatic /screenshot polling fallback)
  if (iosWda.isIosSerial(serial)) {
    const prevIos = activeStreams.get(serial);
    if (prevIos) {
      try { prevIos.cleanup(); } catch {}
      activeStreams.delete(serial);
    }
    const { host, wdaPort } = resolveIosEndpoint(serial);
    const store = readStore();
    const savedIos = (store.savedDevices || []).find((d) => d.serial === serial);
    const mjpegPort = Number(savedIos?.mjpegPort) || 9100;

    // 按前端请求的预览宽度下发 WDA 的 MJPEG 缩放比例 ——
    // 前端要 480px 就给 480px 对应的缩放，别默认传半分辨率（白白多传一倍像素）。
    // WDA 的 MJPEG 参数是 session 级的，所以每次建流都要重新下发。
    //
    // ⚠ 必须**等参数生效再开流**：MJPEG 服务是按 session 当时的缩放设置启动的，
    //   参数还没落地就开流的话，前几帧（甚至整流）都是全分辨率。
    const reqWidth = Math.max(240, Math.min(1280, Number(req.query.w) || 480));
    try {
      const sess = await iosWda.ensureWdaSession(host, wdaPort);
      await iosWda.applyMjpegSettings(host, wdaPort, sess.sessionId, sess.width, sess.height, reqWidth);
    } catch {
      /* 参数没下发成功也不影响流本身 */
    }

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'close',
    });
    res.flushHeaders();

    const cachedJpeg = lastJpegCache.get(serial);
    if (cachedJpeg && cachedJpeg.buffer && cachedJpeg.buffer.length > 0 && Date.now() - cachedJpeg.ts < 60000) {
      try {
        res.write(
          `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${cachedJpeg.buffer.length}\r\n\r\n`
        );
        res.write(cachedJpeg.buffer);
        res.write('\r\n');
      } catch {}
    }

    const stopIos = iosWda.startIosMjpegProxy(
      host,
      mjpegPort,
      wdaPort,
      res,
      (frame) => {
        lastJpegCache.set(serial, { buffer: frame, ts: Date.now() });
      },
      reqWidth
    );
    const cleanupIos = () => {
      stopIos();
      if (activeStreams.get(serial)?.cleanup === cleanupIos) {
        activeStreams.delete(serial);
      }
    };
    activeStreams.set(serial, { cleanup: cleanupIos });
    req.on('close', cleanupIos);
    req.on('error', cleanupIos);
    res.on('close', cleanupIos);
    res.on('error', cleanupIos);
    return;
  }

  // HARD SINGLETON: immediately terminate any previous MJPEG stream on this device
  // so refreshing never leaks ffmpeg processes or saturates browser's 6-connection limit
  const prev = activeStreams.get(serial);
  if (prev) {
    try { prev.cleanup(); } catch {}
    activeStreams.delete(serial);
  }

  let closed = false;
  let adbProc = null;
  let ffProc = null;
  let unsubscribeScrcpy = null;
  let restartTimer = null;

  const stopProcs = () => {
    if (unsubscribeScrcpy) {
      const unsub = unsubscribeScrcpy;
      unsubscribeScrcpy = null;
      try { unsub(); } catch {}
    }
    if (adbProc) {
      try { adbProc.stdout?.unpipe(); } catch {}
      try { adbProc.kill('SIGKILL'); } catch {}
      adbProc = null;
    }
    if (ffProc) {
      try { ffProc.stdin?.destroy(); } catch {}
      try { ffProc.kill('SIGKILL'); } catch {}
      ffProc = null;
    }
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    stopProcs();
    if (activeStreams.get(serial)?.cleanup === cleanup) {
      activeStreams.delete(serial);
    }
    try {
      if (!res.writableEnded) res.end();
    } catch {}
  };

  activeStreams.set(serial, { cleanup });
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);

  let settings;
  try {
    settings = await getOrInitDeviceSettings(serial);
  } catch {
    cleanup();
    return;
  }
  if (closed) return;

  const streamWidth = Math.max(240, Math.min(1080, Number(req.query.w) || settings.streamWidth || 480));
  const streamFps = Math.max(15, Math.min(60, Number(req.query.fps) || settings.streamFps || 30));
  const bitrate = Math.max(500000, Math.min(8000000, Number(req.query.bitrate) || settings.streamBitrate || 2000000));
  // Match ScrcpyPlayer's exact maxSize formula so MJPEG & H.264 share the same 15s warm scrcpy-server session!
  const scrcpyMaxSize = Math.max(720, Math.min(1600, Math.round(streamWidth * 2)));
  const encW = Math.max(240, Math.round(streamWidth / 16) * 16);
  const rawH = Math.round((encW * (settings.screenHeight || 2400)) / Math.max(1, settings.screenWidth || 1080));
  const encH = Math.max(320, Math.round(rawH / 16) * 16);

  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Connection: 'close',
  });
  res.flushHeaders();

  /** 把一帧 JPEG 写进 multipart 响应（并缓存，供切页时秒开）。 */
  const writeJpegFrame = (buf) => {
    if (closed || res.writableEnded) return false;
    const frame = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (!frame || frame.length < 100) return false;
    lastJpegCache.set(serial, { buffer: frame, ts: Date.now() });
    if (res.writableNeedDrain) return true;
    try {
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
      res.write(frame);
      res.write('\r\n');
      return true;
    } catch {
      cleanup();
      return false;
    }
  };

  // Instant <5ms cached frame on switch so MJPEG NEVER flashes black while FFmpeg decodes frame #1
  const cachedJpeg = lastJpegCache.get(serial);
  if (cachedJpeg && cachedJpeg.buffer && cachedJpeg.buffer.length > 0 && Date.now() - cachedJpeg.ts < 60000) {
    try {
      res.write(
        `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${cachedJpeg.buffer.length}\r\n\r\n`
      );
      res.write(cachedJpeg.buffer);
      res.write('\r\n');
    } catch {}
  }

  // Helper: attach low-delay FFmpeg H.264 -> MJPEG transcoder with stale-frame backpressure dropping
  const spawnMjpegFfmpeg = () => {
    const ff = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-probesize', '32768',
      '-analyzeduration', '0',
      '-flags', 'low_delay',
      '-f', 'h264',
      '-i', 'pipe:0',
      '-fps_mode', 'passthrough',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-q:v', '6',
      '-flush_packets', '1',
      'pipe:1',
    ]);
    ff.stdin.on('error', () => {});
    ff.stdout.on('error', () => {});

    let buf = Buffer.alloc(0);
    const SOI = Buffer.from([0xff, 0xd8]);
    const EOI = Buffer.from([0xff, 0xd9]);

    ff.stdout.on('data', (chunk) => {
      if (closed || res.writableEnded) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      if (buf.length > 2 * 1024 * 1024) {
        buf = Buffer.alloc(0);
        return;
      }
      let start = buf.indexOf(SOI);
      while (start !== -1) {
        const end = buf.indexOf(EOI, start + 2);
        if (end === -1) break;
        const frame = buf.subarray(start, end + 2);
        buf = buf.subarray(end + 2);
        lastJpegCache.set(serial, { buffer: Buffer.from(frame), ts: Date.now() });
        if (!closed && !res.writableEnded && !res.writableNeedDrain) {
          try {
            res.write(
              `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
            );
            res.write(frame);
            res.write('\r\n');
          } catch {
            cleanup();
            return;
          }
        }
        start = buf.indexOf(SOI);
      }
    });

    ff.on('error', () => cleanup());
    return ff;
  };

  // 最后一级兜底：adb exec-out screencap 轮询 → 缩放成 JPEG。
  // 这条路不依赖 scrcpy-server 也不依赖 screenrecord，只要 adb 通就有画面 ——
  // 慢（Wi-Fi 下约 1.4s/帧），但总比黑屏强。
  const startScreenshotPoll = async () => {
    if (closed) return;
    stopProcs();
    // 端点可能已经过期（无线调试端口会变）→ 每次重新解析一次
    const liveSerial = await resolveLiveSerial(serial);
    let failures = 0;
    const poll = async () => {
      if (closed || res.writableEnded) return;
      try {
        const snap = await adb.captureScreenshot(liveSerial);
        if (snap?.ok && snap.buffer && !closed && !res.writableEnded) {
          failures = 0;
          const jpeg = await scalePngToJpeg(snap.buffer, streamWidth);
          if (jpeg) writeJpegFrame(jpeg);
        } else {
          failures += 1;
          if (failures === 3) {
            // 连续拿不到画面 = 设备真的掉线了（adb 里已经没有它），
            // 此时任何取画方式都不可能有画面 —— 说清楚，别让人对黑屏发呆
            console.error(
              `[stream] ${serial} 三级降级全部失败（scrcpy→screenrecord→截图轮询），` +
                `设备大概率已掉线（adb 中已无此设备）：${snap?.error || '取图失败'}`
            );
          }
        }
      } catch {
        failures += 1;
      }
      if (!closed) restartTimer = setTimeout(poll, 300);
    };
    poll();
  };

  // Fallback pipeline: legacy adb screenrecord (used if scrcpy-server is unavailable or fails)
  //
  // ⚠ 两个曾经藏得很深的问题：
  //   ① 这里引用了 `forceSerial` —— 但它是 startScrcpyMjpeg 的参数，
  //      在这个作用域里**根本没定义** → ReferenceError → async 函数 rejected
  //      → 调用方没有 await/catch → 变成 unhandled rejection
  //      → 流一直开着却一帧不发（表现就是「没拿到帧」）。
  //   ② ffmpeg 的 stdout **没有消费者**：JPEG 切出来了却没人写进 HTTP 响应。
  //      （Node 流没有 data listener 会因背压暂停，ffmpeg 直接堵住。）
  const startLegacyScreenrecord = async () => {
    if (closed) return;
    stopProcs();
    try {
      // 端点可能已过期 → 重新解析后再拉流
      const liveSerial = await resolveLiveSerial(serial);
      if (closed) return;
      adbProc = spawn(adb.ADB_BIN, [
        '-s',
        liveSerial,
        'exec-out',
        `screenrecord --output-format=h264 --size ${encW}x${encH} --bit-rate ${bitrate} --time-limit 180 -`,
      ]);
      ffProc = spawnMjpegFfmpeg();
      adbProc.stdout.on('error', () => {});
      adbProc.stdout.pipe(ffProc.stdin);
      // 消费 ffmpeg 输出：切出完整 JPEG（SOI ... EOI）并写进响应
      let jpegBuf = Buffer.alloc(0);
      const SOI = Buffer.from([0xff, 0xd8]);
      const EOI = Buffer.from([0xff, 0xd9]);
      ffProc.stdout.on('data', (chunk) => {
        if (closed || res.writableEnded) return;
        jpegBuf = jpegBuf.length === 0 ? chunk : Buffer.concat([jpegBuf, chunk]);
        if (jpegBuf.length > 8 * 1024 * 1024) {
          jpegBuf = Buffer.alloc(0);
          return;
        }
        let start = jpegBuf.indexOf(SOI);
        while (start !== -1) {
          const end = jpegBuf.indexOf(EOI, start + 2);
          if (end === -1) break;
          const frame = Buffer.from(jpegBuf.subarray(start, end + 2));
          jpegBuf = jpegBuf.subarray(end + 2);
          writeJpegFrame(frame);
          start = jpegBuf.indexOf(SOI);
        }
      });
      ffProc.stdout.on('error', () => {});
      adbProc.on('error', () => {
        // screenrecord 也起不来 → 最后退到 screencap 轮询（慢但有画面）
        console.error(`[stream] ${serial} screenrecord 失败，降级到截图轮询`);
        startScreenshotPoll();
      });
      ffProc.on('close', () => {
        stopProcs();
        if (!closed) {
          restartTimer = setTimeout(startLegacyScreenrecord, 400);
        }
      });
    } catch (err) {
      console.error(`[stream] ${serial} screenrecord 启动异常，降级到截图轮询:`, err?.message || err);
      startScreenshotPoll();
    }
  };

  // Primary ultra-low-latency pipeline: 复用「每设备常驻」的 H.264 -> JPEG 转码器。
  // 好处：多个预览窗口不再各起一个 ffmpeg；/screenshot?fast=1 也能立刻拿到同一份缓存帧。
  //
  // ⚠ 必须处理**异步**失败：scrcpy-server 起不来时（最典型是
  // 「scrcpy-server 启动失败: Aborted」）错误是从会话里异步抛出来的，
  // 不接住的话这条流就一直开着却一帧没有 → 黑屏。
  const startScrcpyMjpeg = async (forceSerial) => {
    if (closed) return;
    stopProcs();
    let fellBack = false;
    // ⚠ 必须在 try 块**外面**声明 —— 否则 fallbackOnce 里引用它会撞上
    //   JS 的暂时性死区（TDZ）：const 声明在 try 块内，块外引用直接 ReferenceError，
    //   于是「降级」这一步自己先炸了，降级链整个断掉。
    let liveSerial = forceSerial || serial;
    const fallbackOnce = async (reason) => {
      if (fellBack || closed) return;
      fellBack = true;
      console.error(`[stream] ${serial} scrcpy 取流失败：${reason}`);
      // 端口变了的话，用**实时端点**重建一次 scrcpy —— 很多时候这就是根因
      // （设备无线调试端口重置，旧的 serial 失效了）
      try {
        scrcpyStream.stopJpegTranscoder(liveSerial);
        scrcpyStream.stopJpegTranscoder(serial);
      } catch {}
      const retrySerial = await resolveLiveSerial(serial);
      if (closed || retrySerial === liveSerial) {
        // 端点没变 → 重建也白搭，直接降级
        startLegacyScreenrecord();
        return;
      }
      console.error(`[stream] 改用新端点 ${retrySerial} 重试 scrcpy`);
      fellBack = false;
      await startScrcpyMjpeg(retrySerial);
    };
    try {
      // 端点可能已过期（无线调试端口会变）→ 用实时的
      liveSerial = forceSerial || (await resolveLiveSerial(serial));
      if (closed) return;
      unsubscribeScrcpy = scrcpyStream.subscribeJpegFrames(
        liveSerial,
        (frame) => {
          if (closed || res.writableEnded) return;
          lastJpegCache.set(serial, { buffer: Buffer.from(frame), ts: Date.now() });
          if (res.writableNeedDrain) return;
          try {
            res.write(
              `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
            );
            res.write(frame);
            res.write('\r\n');
          } catch {
            cleanup();
          }
        },
        {
          maxSize: scrcpyMaxSize,
          maxFps: streamFps,
          bitrate,
          onError: fallbackOnce,
        }
      );
    } catch (err) {
      fallbackOnce(err?.message || String(err));
    }
  };

  if (isScrcpyAvailable()) {
    // 调试开关：强制走某一级降级（用来验证兜底链路是否真的能出画面）
    const force = String(process.env.AUTOQA_FORCE_STREAM || '').trim();
    if (force === 'screenrecord') {
      console.error(`[stream] ${serial} 强制走 screenrecord 兜底（AUTOQA_FORCE_STREAM）`);
      startLegacyScreenrecord();
    } else if (force === 'screencap') {
      console.error(`[stream] ${serial} 强制走 screencap 兜底（AUTOQA_FORCE_STREAM）`);
      startScreenshotPoll();
    } else {
      startScrcpyMjpeg();
    }
  } else {
    startLegacyScreenrecord();
  }
});

app.get('/api/devices/:serial/screenshot', async (req, res) => {
  const serial = req.params.serial;
  if (serial.startsWith('DEMO-')) {
    const svg = adb.generateDemoScreenSvg(demoState);
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(svg);
  }
  // Fast underlay path: return recent in-memory JPEG frame in <5ms instead of blocking 600ms on adb screencap
  if (req.query.fast === '1') {
    const cached = lastJpegCache.get(serial);
    if (cached && cached.buffer && cached.buffer.length > 0 && Date.now() - cached.ts < 60000) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(cached.buffer);
    }
    // 缓存冷了：走常驻 scrcpy 转码器等第一帧（~100-700ms），
    // 而不是直接退化到 adb exec-out screencap（Wi-Fi 下实测 1.4s/帧、2.7MB/帧）。
    const fast = await scrcpyStream.getFastJpeg(resolveCanonicalSerial(serial), { timeoutMs: 700 });
    if (fast && fast.buffer && fast.buffer.length > 0) {
      lastJpegCache.set(serial, { buffer: fast.buffer, ts: fast.ts });
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(fast.buffer);
    }
  }
  if (iosWda.isIosSerial(serial)) {
    const { host, wdaPort } = resolveIosEndpoint(serial);
    const snap = await iosWda.captureIosScreenshot(host, wdaPort);
    if (!snap.ok) {
      return res.status(502).json({ ok: false, error: snap.error });
    }
    res.setHeader('Content-Type', snap.contentType);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(snap.buffer);
  }
  const snap = await adb.captureScreenshot(serial);
  if (!snap.ok) {
    return res.status(502).json({ ok: false, error: snap.error });
  }
  res.setHeader('Content-Type', snap.contentType);
  res.setHeader('Cache-Control', 'no-store');
  return res.send(snap.buffer);
});

app.post('/api/devices/:serial/action', async (req, res) => {
  const serial = req.params.serial;
  const action = req.body || {};
  if (serial.startsWith('DEMO-')) {
    if (action.type === 'tap') {
      demoState.lastX = Math.round(Number(action.x));
      demoState.lastY = Math.round(Number(action.y));
      demoState.lastAction = `模拟点击 (${demoState.lastX}, ${demoState.lastY})`;
    } else {
      demoState.lastX = null;
      demoState.lastY = null;
      const labelMap = {
        home: '已返回系统桌面 (KEYCODE_HOME)',
        back: '已触发返回键 (KEYCODE_BACK)',
        wakeup: '已点亮屏幕 (KEYCODE_WAKEUP)',
        launch_wechat: '已拉起微信首页 (LauncherUI)',
      };
      demoState.lastAction = labelMap[action.type] || `执行动作: ${action.type}`;
    }
    return res.json({ ok: true, message: demoState.lastAction });
  }
  if (iosWda.isIosSerial(serial)) {
    const { host, wdaPort } = resolveIosEndpoint(serial);
    const result = await iosWda.performIosAction(host, wdaPort, action);
    return res.json(result);
  }
  const result = await adb.performDeviceAction(serial, action);
  res.json(result);
});

// ==================== MODEL CONFIG ====================
app.get('/api/config/models', (_req, res) => {
  const store = readStore();
  res.json(store.modelConfig);
});

app.put('/api/config/models', (req, res) => {
  const store = readStore();
  const incoming = req.body || {};
  // 校验 family：Midscene 只认固定枚举，填错会在跑测启动时直接失败（Invalid MIDSCENE_MODEL_FAMILY）
  const bad = [];
  for (const slot of ['defaultModel', 'insight', 'locate']) {
    const family = incoming[slot]?.family;
    if (!isValidModelFamily(family)) {
      bad.push({ slot, family: String(family), allowed: MIDSCENE_MODEL_FAMILIES });
    }
  }
  if (bad.length) {
    return res.status(400).json({
      ok: false,
      error: `协议适配器（family）取值不被 Midscene 支持：${bad
        .map((item) => `${item.slot}=${item.family}`)
        .join('、')}`,
      allowed: MIDSCENE_MODEL_FAMILIES,
      hint: '网关是 OpenAI 兼容 ≠ family 填 openai。Midscene 没有 openai 这个 family；通用 OpenAI 兼容网关请用 qwen3-vl（视觉）或留空（纯文本默认适配器）。',
    });
  }
  store.modelConfig = incoming;
  writeStore(store);
  res.json({ ok: true, modelConfig: store.modelConfig });
});

app.get('/api/config/models/env', (_req, res) => {
  const store = readStore();
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(buildEnvLines(store.modelConfig));
});

app.post('/api/config/models/test', async (req, res) => {
  const { baseUrl, apiKey, modelName } = req.body || {};
  if (!baseUrl) {
    return res.json({ ok: false, message: '请先填写 Base URL' });
  }
  if (!apiKey) {
    return res.json({ ok: false, message: '请先填写 API Key（离线演示模式可留空）' });
  }

  const endpoint = normalizeChatEndpoint(baseUrl);
  const started = Date.now();
  try {
    const resp = await postJsonIpv4(
      endpoint,
      { Authorization: `Bearer ${apiKey}` },
      {
        model: modelName,
        enable_thinking: false,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 16,
      },
      12000
    );
    const latencyMs = Date.now() - started;
    let data = null;
    try { data = JSON.parse(resp.text); } catch {}
    if (resp.ok && data && Array.isArray(data.choices)) {
      return res.json({ ok: true, latencyMs, message: `连通成功 (${latencyMs}ms · ${endpoint})` });
    }
    return res.json({
      ok: false,
      latencyMs,
      message: `接口异常 HTTP ${resp.status} (${endpoint}): ${resp.text.slice(0, 140)}`,
    });
  } catch (err) {
    return res.json({
      ok: false,
      latencyMs: Date.now() - started,
      message: `连接失败 (${endpoint}): ${err.message}`,
    });
  }
});

// ==================== SUITES ====================
app.get('/api/suites', (_req, res) => {
  const store = readStore();
  const list = (store.suites || []).map((s) => ({
    ...s,
    project: s.project || '默认项目',
  }));
  res.json(list);
});

app.post('/api/suites', (req, res) => {
  const store = readStore();
  const payload = req.body || {};
  const newSuite = {
    id: `suite-${Date.now()}`,
    project: String(payload.project || '默认项目').trim() || '默认项目',
    name: payload.name || '未命名测试套件',
    miniAppName: payload.miniAppName || '目标小程序',
    description: payload.description || '',
    ...(typeof payload.aiActionContext === 'string' ? { aiActionContext: payload.aiActionContext } : {}),
    updatedAt: new Date().toISOString(),
    steps: Array.isArray(payload.steps) ? payload.steps : [],
  };
  store.suites.unshift(newSuite);
  writeStore(store);
  res.json(newSuite);
});

app.post('/api/suites/import-yaml', (req, res) => {
  const { yamlText, project, miniAppName } = req.body || {};
  if (!yamlText || !String(yamlText).trim()) {
    return res.status(400).json({ ok: false, error: 'YAML 内容不能为空' });
  }
  try {
    const imported = parseStandardMidsceneYaml(yamlText, { project, miniAppName });
    const store = readStore();
    store.suites = [...imported, ...(store.suites || [])];
    writeStore(store);
    res.json({ ok: true, suites: imported, count: imported.length });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'YAML 解析失败' });
  }
});

app.put('/api/suites/:id', (req, res) => {
  const store = readStore();
  const idx = store.suites.findIndex((s) => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Suite not found' });
  const nextProject =
    req.body?.project !== undefined
      ? String(req.body.project || '默认项目').trim() || '默认项目'
      : store.suites[idx].project || '默认项目';
  store.suites[idx] = {
    ...store.suites[idx],
    ...req.body,
    project: nextProject,
    id: req.params.id,
    updatedAt: new Date().toISOString(),
  };
  writeStore(store);
  res.json(store.suites[idx]);
});

app.delete('/api/suites/:id', (req, res) => {
  const store = readStore();
  store.suites = store.suites.filter((s) => s.id !== req.params.id);
  writeStore(store);
  res.json({ ok: true });
});

app.post('/api/suites/:id/yaml', (req, res) => {
  const store = readStore();
  const suite = store.suites.find((s) => s.id === req.params.id);
  if (!suite) return res.status(404).json({ error: 'Suite not found' });
  // Preview & export YAML is strictly device-agnostic (deviceId is injected only at execution time)
  const includeDevice = Boolean(req.body?.includeDevice);
  const deviceSerial = req.body?.deviceSerial || 'YOUR_DEVICE_ID';
  const yamlText = buildMidsceneYaml(suite, deviceSerial, store.modelConfig, { includeDevice });
  res.json({ yaml: yamlText });
});

// ==================== TEST RUNNER ====================
function resolveStepRole(step, modelConfig) {
  if (step.type === 'runAdbShell') {
    return { role: 'ADB (0 Token)', model: 'adb-shell' };
  }
  if (step.type === 'aiAssert' || step.type === 'aiQuery') {
    const m = modelConfig.insight?.enabled ? modelConfig.insight.modelName : modelConfig.defaultModel?.modelName;
    return { role: 'INSIGHT', model: m || 'MiniMax-M3.1-Flash' };
  }
  const m = modelConfig.locate?.enabled ? modelConfig.locate.modelName : modelConfig.defaultModel?.modelName;
  return { role: 'LOCATE', model: m || 'qwen3-vl-plus' };
}

async function executeDemoRun(run, suite, modelConfig) {
  const startedMs = Date.now();
  let stopped = false;
  let paused = false;

  activeRunControls.set(run.id, {
    stop: () => {
      stopped = true;
      paused = false;
    },
    pause: () => {
      paused = true;
      run.status = 'paused';
      run.logs.push(`[${nowTime()}] 任务已暂停`);
    },
    resume: () => {
      paused = false;
      run.status = 'running';
      run.logs.push(`[${nowTime()}] 任务已恢复执行`);
    },
  });

  run.logs.push(`[${nowTime()}] 启动测试任务: ${suite.name}`);
  run.logs.push(`[${nowTime()}] 目标设备: ${run.deviceName} (${run.deviceSerial}) [演示回放模式]`);
  run.logs.push(
    `[${nowTime()}] 模型路由 -> PLANNING: ${run.modelSnapshot.planning} | INSIGHT: ${run.modelSnapshot.insight} | LOCATE: ${run.modelSnapshot.locate}`
  );

  let totalTokens = 0;
  let passed = 0;
  let failed = 0;

  for (let i = 0; i < run.steps.length; i++) {
    while (paused && !stopped) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (stopped) break;

    const st = run.steps[i];
    st.status = 'running';
    const stepStart = Date.now();
    run.logs.push(`[${nowTime()}] [Step ${i + 1}/${run.steps.length}] 执行 ${st.type}: ${st.content}`);

    const waitMs = st.type === 'runAdbShell' ? 450 : 900 + Math.floor(Math.random() * 550);
    await new Promise((r) => setTimeout(r, waitMs));
    if (stopped) {
      st.status = 'failed';
      st.message = '已手动终止';
      failed++;
      break;
    }

    const durationMs = Date.now() - stepStart;
    const tokens = st.type === 'runAdbShell' ? 0 : 1200 + Math.floor(Math.random() * 1100);
    totalTokens += tokens;

    st.status = 'passed';
    st.durationMs = durationMs;
    st.tokens = tokens;
    if (st.type === 'runAdbShell') {
      st.message = 'ADB 命令执行返回退出码 0';
    } else if (st.type === 'aiAssert') {
      st.message = `${st.modelUsed} 视觉断言通过：界面状态符合预期`;
    } else if (st.type === 'aiQuery') {
      st.message = `${st.modelUsed} 提取结构化字段成功`;
    } else {
      const rx = 180 + Math.floor(Math.random() * 700);
      const ry = 320 + Math.floor(Math.random() * 1600);
      st.message = `${st.modelUsed} 定位坐标 (${rx}, ${ry}) 并完成交互`;
    }
    passed++;
    run.logs.push(`[${nowTime()}] [Step ${i + 1}/${run.steps.length}] PASS (${durationMs}ms, ${tokens} tokens)`);
  }

  activeRunControls.delete(run.id);
  run.status = stopped ? 'stopped' : failed === 0 ? 'passed' : 'failed';
  run.finishedAt = new Date().toISOString();
  run.durationMs = Date.now() - startedMs;
  run.summary = {
    total: run.steps.length,
    passed,
    failed,
    passRate: run.steps.length ? Math.round((passed / run.steps.length) * 100) : 100,
    estimatedTokens: totalTokens,
  };
  run.logs.push(
    stopped
      ? `[${nowTime()}] 任务已手动终止（已完成 ${passed}/${run.steps.length} 步）`
      : `[${nowTime()}] 执行结束：${passed}/${run.steps.length} 通过，总耗时 ${(run.durationMs / 1000).toFixed(2)}s，估算消耗 ${totalTokens} tokens`
  );

  const store = readStore();
  store.reports.unshift(JSON.parse(JSON.stringify(run)));
  store.reports = store.reports.slice(0, 50);
  writeStore(store);
}

const MIDSCENE_REPORT_DIR = path.join(__dirname, '..', '.runtime', 'midscene', 'midscene_run', 'report');
const midsceneFlowCache = new Map();

/**
 * 判定「页面已经稳定」的等待窗口。
 * 动作执行后，页面通常需要几百毫秒到数秒完成转场动画 / 数据加载；
 * 取动作之后 ≥ 该窗口的帧，才能拿到真正渲染完成的画面。
 * 注意：这是**选图**用的时间窗口，不是给测试增加的等待 —— 不会拖慢测试。
 */
const SETTLE_WINDOW_MS = 2000;

/** 判定「这帧是不是空白 / 还没渲染完」的灰度标准差阈值（实测：坏帧 17~21，正常帧 ≥ 28）。 */
const BLANK_FRAME_STD = 25;

/**
 * 慢加载判定阈值（毫秒）：页面渲染完成耗时超过它就记为「加载偏慢」缺陷。
 * 2026-12-05 产品确认按 2s。
 */
const SLOW_LOAD_THRESHOLD_MS = 2000;

/**
 * 语义整理：单批步数与超时。
 * 之前是「一次性整理全部步骤 + 45s 超时」，遇到思考量大的模型 + 几十个步骤必然超时。
 */
const SEMANTIC_BATCH_SIZE = 20;
const SEMANTIC_TIMEOUT_MS = 180000;

let ffmpegBinary = null;
let ffmpegResolved = false;

/** 找到可用的 ffmpeg（用于判断截图是不是「空白 / 还没渲染完」），没有就退回体积启发式。 */
function resolveFfmpegBinary() {
  if (ffmpegResolved) return ffmpegBinary;
  ffmpegResolved = true;
  const candidates = [process.env.FFMPEG_PATH, '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) {
        execFileSync(candidate, ['-version'], { stdio: 'ignore' });
        ffmpegBinary = candidate;
        break;
      }
    } catch {}
  }
  return ffmpegBinary;
}

/**
 * 量化一张截图的内容密度。
 * 返回 { std, bytes }：std 是灰度标准差 —— 纯色/空白页 ≈ 0~30，正常内容页 ≈ 40+。
 * 没有 ffmpeg 时返回 null，由调用方退回 JPEG 体积启发式。
 */
function measureFrameContent(dataUri) {
  const bin = resolveFfmpegBinary();
  if (!bin || !dataUri) return null;
  try {
    const buffer = Buffer.from(String(dataUri).replace(/^data:image\/\w+;base64,/, ''), 'base64');
    const raw = execFileSync(
      bin,
      ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=180:-1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
      { input: buffer, maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] }
    );
    if (!raw.length) return null;
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < raw.length; i += 1) {
      sum += raw[i];
      sumSq += raw[i] * raw[i];
    }
    const mean = sum / raw.length;
    const std = Math.sqrt(Math.max(0, sumSq / raw.length - mean * mean));
    return { std: Number(std.toFixed(1)), mean: Number(mean.toFixed(1)), bytes: buffer.length };
  } catch {
    return null;
  }
}

/**
 * 解析 Midscene 官方 HTML 报告。
 *
 * 关键认知：Midscene 每个动作会产生两帧截图 ——
 *   - Action Space 的 recorder（timing = after-calling）：动作**执行瞬间**抓取，页面往往还没渲染完，
 *     是「空白 / 半渲染 / 加载中」的坏帧；
 *   - 之后的 Planning recorder / Action Space uiContext：动作完成后才抓取，才是**可用的稳定帧**。
 * 坏帧既不能展示给读者，也是喂给下一次 Planning 的上下文 —— 会让 AI 把「还在转场」
 * 误判成「页面加载失败」，甚至因此丢掉整个测试步骤。因此这里只把稳定帧当作画面来源。
 */
function parseMidsceneReport(reportFilename) {
  const safeName = path.basename(reportFilename || '');
  if (!safeName.endsWith('.html')) return null;
  const fullPath = path.join(MIDSCENE_REPORT_DIR, safeName);
  if (!fs.existsSync(fullPath)) return null;

  const stat = fs.statSync(fullPath);
  const cached = midsceneFlowCache.get(safeName);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.parsed;

  const html = fs.readFileSync(fullPath, 'utf8');

  // 图片表
  const imageMap = new Map();
  const imagePattern = /<script[^>]*type="midscene-image"[^>]*data-id="([^"]+)"[^>]*>([\s\S]*?)<\/script>/gi;
  let imageMatch;
  while ((imageMatch = imagePattern.exec(html))) {
    imageMap.set(imageMatch[1], imageMatch[2].trim());
  }

  // 任务表
  const tasks = [];
  const dumpPattern = /<script type="midscene_web_dump"[^>]*>([\s\S]*?)<\/script>/gi;
  let dumpMatch;
  while ((dumpMatch = dumpPattern.exec(html))) {
    let dump;
    try {
      dump = JSON.parse(dumpMatch[1]);
    } catch {
      continue;
    }
    let executionIndex = 0;
    for (const execution of dump.executions || []) {
      for (const task of execution.tasks || []) tasks.push({ task, execution, executionIndex });
      executionIndex += 1;
    }
  }

  // 帧表
  const frames = new Map();
  const addFrame = (shot, options = {}) => {
    if (!shot?.id) return null;
    let frame = frames.get(shot.id);
    if (!frame) {
      frame = {
        id: shot.id,
        screenshot: imageMap.get(shot.id) || null,
        capturedAt: shot.capturedAt || null,
        afterCalling: false,
        content: null,
      };
      frames.set(shot.id, frame);
    }
    if (options.afterCalling) frame.afterCalling = true;
    return frame;
  };

  // 动作表：Planning 产出计划，Action Space 真正执行
  const actions = [];
  let plannedAction = null;
  for (const { task, execution, executionIndex } of tasks) {
    if (task.type === 'Planning') {
      const planned = Array.isArray(task.output?.actions) ? task.output.actions[0] : null;
      if (planned) {
        plannedAction = {
          type: planned.type || 'Act',
          description:
            planned.param?.locate?.description ||
            planned.param?.locate?.prompt ||
            planned.param?.description ||
            planned.log ||
            '',
          log: planned.log || '',
          thought: planned.thought || task.output?.thought || null,
        };
      }
      // Planning 的截图是「动作完成后」抓的，属于稳定帧
      addFrame(task.uiContext?.screenshot);
      for (const record of task.recorder || []) addFrame(record.screenshot);
      continue;
    }

    // Action Space：真实执行
    const before = addFrame(task.uiContext?.screenshot);
    let afterCalling = null;
    let afterTs = null;
    for (const record of task.recorder || []) {
      const frame = addFrame(record.screenshot, { afterCalling: true });
      if (frame && !afterCalling) {
        afterCalling = frame;
        afterTs = record.ts || frame.capturedAt || null;
      }
    }
    const locatedPixelResult = task.param?.locatedPixelResult || task.param?.locate?.locatedPixelResult;
    actions.push({
      executionIndex: executionIndex ?? 0,
      actionType: plannedAction?.type || null,
      description:
        plannedAction?.description ||
        plannedAction?.log ||
        task.log?.userQuery?.action ||
        task.log?.userQuery?.prompt ||
        task.param?.userInstruction ||
        task.param?.prompt ||
        task.param?.locate?.prompt ||
        execution.name ||
        task.type ||
        'AI 执行',
      thought: plannedAction?.thought || task.thought || null,
      status: task.status === 'finished' ? 'passed' : 'failed',
      executed: task.status === 'finished',
      errorMessage: task.errorMessage || task.log?.error?.message || null,
      durationMs: task.timing?.cost || null,
      before,
      afterCalling,
      afterTs,
      coordinates: locatedPixelResult?.center || null,
    });
    plannedAction = null;
  }

  // 统计「实际服务各任务的模型」（不是回显配置，而是从报告里的 usage 读真实值）
  const modelUsage = {};
  for (const { task } of tasks) {
    const usage = task.log?.usage || task.usage;
    const model = usage?.model_name || usage?.response_model_name;
    if (!model) continue;
    const slot = task.type === 'Planning' ? 'planning' : task.type === 'Insight' ? 'insight' : 'action';
    modelUsage[slot] = modelUsage[slot] || new Set();
    modelUsage[slot].add(model);
  }
  const modelUsageSummary = Object.fromEntries(
    Object.entries(modelUsage).map(([slot, set]) => [slot, [...set]])
  );

  // ── 耗时分解 ─────────────────────────────────────────────
  // 用户最常问的就是「这次测试时间花在哪了」。
  // 这里把每个 task 的耗时拆成「模型时间」与「设备/等待时间」，
  // 并按动作类型归类 —— 这样一眼就能看出瓶颈是模型慢还是设备慢。
  const timingStats = buildTimingStats(tasks);

  const parsed = {
    filename: safeName,
    frames: [...frames.values()],
    actions,
    modelUsage: modelUsageSummary,
    timingStats,
  };
  midsceneFlowCache.set(safeName, { mtimeMs: stat.mtimeMs, parsed });
  return parsed;
}

/**
 * 把 Midscene 的 task 列表聚合成「耗时分解」。
 *
 * 每个 task 有：
 *   - `timing.cost`      总耗时（ms）
 *   - `usage.time_cost`  **模型**耗时（ms）
 *   - `param`            动作参数（据此判断是 ai / click / sleep / swipe …）
 *
 * 差值就是「设备端 + 等待」的时间 —— iOS 上这块经常是瓶颈
 * （WDA 截图超时会一次吃掉 30~60 秒）。
 */
function buildTimingStats(tasks) {
  const buckets = new Map();
  let total = 0;
  let model = 0;
  let count = 0;

  const classify = (task) => {
    const p = task?.param || {};
    const keys = Object.keys(p);
    if (p.userInstruction) return 'ai';
    if (p.timeMs !== undefined && keys.length <= 2) return 'sleep';
    if (p.value !== undefined && p.locate) return 'input';
    if (p.locate) return 'click';
    if (p.start !== undefined && p.direction !== undefined) return 'swipe';
    if (p.method) return 'http';
    return 'other';
  };

  for (const { task } of tasks) {
    const cost = task?.timing?.cost || 0;
    const m = task?.usage?.time_cost || 0;
    total += cost;
    model += m;
    count += 1;
    const k = classify(task);
    const b = buckets.get(k) || { kind: k, count: 0, cost: 0, model: 0 };
    b.count += 1;
    b.cost += cost;
    b.model += m;
    buckets.set(k, b);
  }

  const byKind = [...buckets.values()].sort((a, b) => b.cost - a.cost);
  // 最慢的 5 个动作（附错误信息，便于定位「谁卡住了」）
  const slowest = tasks
    .map(({ task }) => ({
      kind: classify(task),
      costMs: task?.timing?.cost || 0,
      modelMs: task?.usage?.time_cost || 0,
      status: task?.status || null,
      error: task?.errorMessage || task?.error?.message || null,
      // 拆出时间线的关键节点，定位是哪一段慢（截图？模型？）
      captureAfterCallingMs:
        task?.timing?.captureAfterCallingSnapshotEnd - task?.timing?.captureAfterCallingSnapshotStart || 0,
      callAiMs: task?.timing?.callAiEnd - task?.timing?.callAiStart || 0,
    }))
    .filter((x) => x.costMs > 0)
    .sort((a, b) => b.costMs - a.costMs)
    .slice(0, 5);

  return {
    taskCount: count,
    totalMs: total,
    modelMs: model,
    deviceMs: total - model,
    modelPct: total ? Math.round((model / total) * 100) : 0,
    byKind,
    slowest,
  };
}

/**
 * 帧内容测量（结果缓存到帧对象上，只算一次）。
 */
function frameContent(frame) {
  if (!frame) return null;
  if (frame.content === null || frame.content === undefined) {
    frame.content = measureFrameContent(frame.screenshot);
  }
  return frame.content;
}

/**
 * 判断一帧能不能当作「结果画面」。
 * 空白 / 仍在渲染的帧不能展示给读者（实测：坏帧灰度 std ≈ 17~21，正常帧 ≥ 35）。
 */
function isAcceptableFrame(frame, medianSize) {
  if (!frame?.screenshot) return false;
  const measured = frameContent(frame);
  if (measured) return measured.std >= BLANK_FRAME_STD;
  if (medianSize > 0) return frame.screenshot.length / medianSize >= 0.55;
  return true;
}

/**
 * 依据「画面变化时间线」计算某次跳转后画面过了多久才稳定（即页面加载耗时）。
 *
 * 原理：画面静止时 H.264 帧很小（实测 185~2.5KB），页面转场/重绘时帧明显变大（3.7KB~20KB）。
 * 因此「最后一次明显变化」的时刻 ≈ 页面渲染完成、用户可以开始阅读的时刻。
 *
 * @returns { number|null } 稳定耗时（ms）；没有时间线时返回 null
 */
function computeSettleMs(timeline, actionTs, windowEndTs) {
  if (!timeline || !timeline.length || actionTs == null) return null;
  const sizes = timeline.map((item) => item.bytes).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] || 0;
  // 画面静止时帧很小、页面重绘时帧明显变大（实测：静止 ~2.4KB，重绘 ~6-30KB）
  const threshold = Math.max(4000, Math.round(median * 1.7));
  const BURST_GAP_MS = 500;

  const frames = timeline.filter(
    (item) => item.ts >= actionTs && (windowEndTs == null || item.ts <= windowEndTs)
  );
  // 只看「密集段」：动作之后连续出现的显著帧组成的一段，
  // 页面渲染完成后就转入背景动画（小帧），不再计入。
  let last = null;
  let prev = null;
  for (const frame of frames) {
    if (frame.bytes < threshold) continue;
    if (last === null) {
      // 第一个显著帧必须紧跟动作（600ms 内），否则说明这次点击没有明显转场
      if (frame.ts - actionTs > 600) return null;
    } else if (frame.ts - prev.ts > BURST_GAP_MS) {
      break; // 密集段中断
    }
    last = frame;
    prev = frame;
  }
  if (!last) return null;
  return Math.max(0, last.ts - actionTs);
}

/**
 * 把执行轨迹组装成「画面 + 业务步骤」。
 *
 * 画面 = 稳定帧序列：起点（整份报告最早的一张可用帧）+ 每个成功动作之后的**第一张可用帧**。
 * 「可用」= 非空白（页面已经渲染出来）。动作瞬间抓到的那一帧只有在它本身就是完整画面时才会被采用，
 * 这样最后一个动作也能拿到结果画面。
 * 步骤 = 每个真实动作，from / to 指向它前后的画面编号，Step 编号与业务动作因此严格 1:1。
 */
function buildBusinessSteps(parsed, options = {}) {
  const frames = parsed.frames.filter((frame) => frame.screenshot);
  const chronological = frames.slice().sort((a, b) => (a.capturedAt || 0) - (b.capturedAt || 0));

  // 帧体积中位数，作为「是否接近空白」的兜底判据
  const sizes = chronological.map((frame) => frame.screenshot.length).sort((a, b) => a - b);
  const medianSize = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;

  const screens = [];
  const pushScreen = (frame) => {
    const existing = screens.findIndex((item) => item.frameId === frame.id);
    if (existing >= 0) return existing;
    screens.push({
      index: screens.length,
      frameId: frame.id,
      screenshot: frame.screenshot,
      capturedAt: frame.capturedAt || null,
    });
    return screens.length - 1;
  };

  // 起点：整份报告最早的一张可用帧
  const startFrame = chronological.find((frame) => isAcceptableFrame(frame, medianSize));
  if (startFrame) pushScreen(startFrame);

  const steps = [];
  const timeline = options.timeline || null;
  for (let actionIndex = 0; actionIndex < parsed.actions.length; actionIndex += 1) {
    const action = parsed.actions[actionIndex];
    const nextAction = parsed.actions[actionIndex + 1];
    const from = screens.length - 1;
    let to = from;
    let resultFrame = null;
    let settleMs = null;

    if (action.executed && action.afterTs != null) {
      const windowEndTs = nextAction?.afterTs ?? null;
      settleMs = computeSettleMs(timeline, action.afterTs, windowEndTs);
      if (settleMs != null) {
        // 有画面时间线：用「转场结束时刻」挑结果画面 —— 这一帧才是真正加载完成的页面
        const settleEnd = action.afterTs + settleMs;
        const settled = chronological.find(
          (frame) => (frame.capturedAt || 0) >= settleEnd && isAcceptableFrame(frame, medianSize)
        );
        resultFrame =
          settled ||
          chronological.find(
            (frame) => (frame.capturedAt || 0) > action.afterTs && isAcceptableFrame(frame, medianSize)
          ) ||
          null;
      } else {
        // 没有时间线：退化为「动作之后 ≥ SETTLE_WINDOW_MS 的第一张可用帧」
        const settled = chronological.find(
          (frame) => (frame.capturedAt || 0) > action.afterTs + SETTLE_WINDOW_MS && isAcceptableFrame(frame, medianSize)
        );
        if (settled) {
          resultFrame = settled;
        } else {
          const candidates = [];
          if (action.afterCalling) candidates.push(action.afterCalling);
          for (const frame of chronological) {
            if ((frame.capturedAt || 0) > action.afterTs) candidates.push(frame);
          }
          resultFrame = candidates.find((frame) => isAcceptableFrame(frame, medianSize)) || null;
        }
      }
      if (resultFrame) to = pushScreen(resultFrame);
    }

    // 「加载表现」：动作后那一瞬的画面是不是空白 / 还没渲染完
    let loadingState = 'unknown';
    let loadingDetail = null;
    const instant = action.afterCalling;
    if (instant && instant.screenshot) {
      const measured = frameContent(instant);
      if (measured) {
        loadingState = measured.std < BLANK_FRAME_STD ? 'blank' : 'ok';
      } else if (medianSize > 0) {
        loadingState = instant.screenshot.length / medianSize < 0.55 ? 'blank' : 'ok';
      }
      if (loadingState === 'blank') loadingDetail = '打开时画面仍是空白/加载中';
    }

    steps.push({
      index: steps.length,
      planIndex: action.executionIndex ?? 0,
      from,
      to,
      status: action.status,
      executed: action.executed,
      durationMs: action.durationMs,
      actionType: action.actionType,
      raw: action.description,
      errorMessage: action.errorMessage,
      loadingState,
      loadingDetail,
      settleMs,
      title: null,
      description: '',
      businessResult: '',
    });
  }

  return { screens, steps };
}

/** 读取持久化在 store.json 里的业务语意整理结果（服务重启后依然保留）。 */
function loadReportSemantics(filename) {
  const store = readStore();
  return store.reportSemantics?.[filename] || null;
}

/** 持久化业务语意整理结果，并同步写回报告记录，供后续导出使用。 */
function saveReportSemantics(filename, payload) {
  const store = readStore();
  store.reportSemantics = store.reportSemantics || {};
  store.reportSemantics[filename] = payload;
  const report = (store.reports || []).find((item) => String(item.midsceneReportUrl || '').endsWith(filename));
  if (report) report.businessSteps = payload.steps || [];
  writeStore(store);
}

/**
 * 从模型返回里取出 JSON 对象。
 *
 * 现实里模型的回答经常是「思考文字 + 末尾一段 JSON」，
 * 思考文字里也可能有花括号，直接取第一个 { 到最后一个 } 会解析失败。
 * 这里做括号配对扫描，取**最后一个**能成功解析的顶层对象。
 */
function extractJsonObject(text) {
  const raw = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(raw.slice(start, i + 1));
        start = -1;
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(candidates[i]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
  }
  throw new Error('模型未返回有效的 JSON');
}

function extractJsonArray(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('模型未返回有效的动作摘要');
  return JSON.parse(raw.slice(start, end + 1));
}

const SEMANTIC_SYSTEM_PROMPT = [
  '你是移动端测试报告编辑，负责把 AI 测试引擎的真实执行轨迹改写成产品、测试和业务人员都能读懂的中文业务步骤。',
  '严格只返回 JSON 数组，不要输出任何解释文字。',
  '每个输入项都要输出一项，index 必须原样保留，不能新增或合并 index。',
  'raw 字段是 AI 真实点击或输入的目标元素描述（通常是英文），请据此判断用户在做什么。',
  'title：一句话业务动作，动词开头（进入 / 打开 / 点击 / 切换 / 查看 / 输入 / 返回 / 确认 / 校验），不超过 14 个汉字。',
  'description：补充说明用户实际完成了什么，不超过 18 个汉字，不要重复 title。',
  'result：一句话结果（页面是否正常、是否找到目标、内容是否符合预期），不超过 16 个汉字；没有任何依据时返回空字符串。',
  '如果某一项带有 loadingHint（打开瞬间是空白/加载中画面），结果要描述**最终状态**，并补充「打开时短暂白屏，稍后内容正常显示」，不要写成「内容未完全显示」。',
  '必须隐藏技术信息：不要出现 Planning、Locate、Action Space、坐标、模型、重试、截图、swipe、scroll 等词。',
  '滑动、滚动、连续上滑等底层动作要改写成「继续浏览页面内容」或「浏览到底部」。',
  '如果某一项带有 loadTimeMs（页面渲染完成耗时），当它超过 slowThresholdMs 时，结果要写成「页面加载耗时 X.Xs（偏慢）」这类说法；未超过时写「页面正常打开」即可。',
  '不要编造输入中没有的信息。',
].join('\n');

app.post('/api/midscene-reports/:filename/semantics', async (req, res) => {
  const parsed = parseMidsceneReport(req.params.filename);
  if (!parsed) return res.status(404).json({ error: 'Midscene flow not found' });

  let timeline = null;
  try {
    const store = readStore();
    const record = (store.reports || []).find((item) =>
      String(item.midsceneReportUrl || '').endsWith(parsed.filename)
    );
    if (Array.isArray(record?.deviceTimeline) && record.deviceTimeline.length) {
      timeline = record.deviceTimeline;
    }
  } catch {}

  const { steps } = buildBusinessSteps(parsed, { timeline });
  const force = req.body?.force === true || String(req.query.force || '') === '1';

  if (!force) {
    const existing = loadReportSemantics(parsed.filename);
    if (existing?.steps?.length === steps.length) {
      return res.json({ summaries: existing.steps, updatedAt: existing.updatedAt });
    }
  }

  if (!steps.length) {
    const payload = { updatedAt: new Date().toISOString(), steps: [] };
    saveReportSemantics(parsed.filename, payload);
    return res.json({ summaries: [] });
  }

  const store = readStore();
  const model = store.modelConfig?.insight?.enabled
    ? store.modelConfig.insight
    : store.modelConfig?.defaultModel;
  if (!model?.baseUrl || !model?.apiKey || !model?.modelName) {
    return res.status(400).json({ error: '尚未配置模型，无法整理业务动作', summaries: [] });
  }

  const payload = steps.map((step) => ({
    index: step.index,
    from: step.from,
    to: step.to,
    status: step.status,
    durationMs: step.durationMs,
    actionType: step.actionType,
    raw: step.raw,
    loadingHint:
      step.loadingState === 'blank' ? '打开该页面的瞬间画面是空白/加载中，稍后才渲染出内容' : '',
    loadTimeMs: step.settleMs ?? null,
    slowThresholdMs: SLOW_LOAD_THRESHOLD_MS,
  }));

  try {
    // 分批整理：一次输出几十条 JSON 会让慢思考模型超时（实测 58 步一次调用必超 45s），
    // 拆成小批后每批都快，整体也更稳。
    const batches = [];
    for (let i = 0; i < payload.length; i += SEMANTIC_BATCH_SIZE) {
      batches.push(payload.slice(i, i + SEMANTIC_BATCH_SIZE));
    }

    const byIndex = new Map();
    const batchErrors = [];
    for (let b = 0; b < batches.length; b += 1) {
      const batch = batches[b];
      try {
        const response = await postJsonIpv4(
          normalizeChatEndpoint(model.baseUrl),
          { Authorization: `Bearer ${model.apiKey}` },
          {
            model: model.modelName,
            enable_thinking: false,
            temperature: 0.1,
            // 说明：这里限制的是**输出**预算（max_tokens），不是上下文。
            // 模型上下文有 1M，我们的输入只用几千 token，从来不是瓶颈；
            // 真正的约束是「思考 token + JSON」——MiniMax 光思考就 4~6k，
            // 预算给小了 JSON 会被截断（finish_reason=length → 解析失败）。
            max_tokens: Math.min(65536, Math.max(24576, batch.length * 800)),
            messages: [
              { role: 'system', content: SEMANTIC_SYSTEM_PROMPT },
              {
                role: 'user',
                content: `请批量整理以下 ${batch.length} 个真实执行步骤的业务语义。\n${JSON.stringify(batch)}`,
              },
            ],
          },
          SEMANTIC_TIMEOUT_MS
        );
        const data = JSON.parse(response.text);
        const message = data?.choices?.[0]?.message || {};
        // 有些模型会把答案放在 reasoning_content 里（content 为空）
        const content = message.content || message.reasoning_content || '';
        for (const item of extractJsonArray(content)) {
          if (!Number.isInteger(item?.index)) continue;
          byIndex.set(item.index, {
            index: item.index,
            title: String(item.title || '').trim(),
            description: String(item.description || '').trim(),
            result: String(item.result || '').trim(),
          });
        }
      } catch (error) {
        // 单批失败不影响其它批：保留已整理出来的部分，并如实上报失败的批
        batchErrors.push(`第 ${b + 1}/${batches.length} 批失败：${error.message}`);
      }
    }

    if (!byIndex.size && batchErrors.length) {
      return res.status(502).json({ error: `动作语意整理失败: ${batchErrors[0]}` });
    }

    const summaries = steps.map((step) => ({
      index: step.index,
      title: byIndex.get(step.index)?.title || '',
      description: byIndex.get(step.index)?.description || '',
      result: byIndex.get(step.index)?.result || '',
    }));
    const saved = { updatedAt: new Date().toISOString(), steps: summaries };
    saveReportSemantics(parsed.filename, saved);
    if (batchErrors.length) {
      return res.json({
        summaries,
        updatedAt: saved.updatedAt,
        partial: true,
        warning: `部分步骤未整理成功（${batchErrors.join('；')}）`,
      });
    }
    return res.json({ summaries, updatedAt: saved.updatedAt });
  } catch (error) {
    return res.status(502).json({ error: `动作语意整理失败: ${error.message}` });
  }
});

function findMidsceneReportFilename(logs, startedMs) {
  for (let i = logs.length - 1; i >= 0; i--) {
    const m = logs[i].match(/report:\s*([^\s]+\.html)/i);
    if (m) return path.basename(m[1]);
  }
  try {
    if (!fs.existsSync(MIDSCENE_REPORT_DIR)) return null;
    const files = fs
      .readdirSync(MIDSCENE_REPORT_DIR)
      .filter((f) => f.endsWith('.html'))
      .map((f) => ({
        name: f,
        mtime: fs.statSync(path.join(MIDSCENE_REPORT_DIR, f)).mtimeMs,
      }))
      .filter((f) => f.mtime >= startedMs - 3000)
      .sort((a, b) => b.mtime - a.mtime);
    return files[0]?.name || null;
  } catch {
    return null;
  }
}

/**
 * 跑一个 Midscene 阶段（一次独立的 Midscene 运行）。
 *
 * 盲测三段式会跑三次：探索 → 执行（规划是纯模型调用，不占设备）。
 * 每次都返回自己的报告文件，因此「探索发现」与「执行结果」可以分别呈现。
 */

/**
 * 规划阶段：把探索得到的事实变成「内容清单 + 测试步骤」。
 * 一次模型调用同时产出两份产物；失败则降级为直接使用探索动作。
 */
async function planBlindTest({ run, theme, depth, observations, modelConfig }) {
  const prompt = blindTest.buildPlanningPrompt({ theme, depth, observations });
  const model = modelConfig?.insight?.enabled && modelConfig?.insight?.apiKey
    ? modelConfig.insight
    : modelConfig?.defaultModel;
  if (!model?.baseUrl || !model?.apiKey || !model?.modelName) {
    run.logs.push(`[${nowTime()}] 未配置模型，无法生成测试计划，降级为直接使用探索动作`);
    return blindTest.fallbackPlan(observations);
  }
  try {
    const resp = await postJsonIpv4(
      normalizeChatEndpoint(model.baseUrl),
      { Authorization: `Bearer ${model.apiKey}` },
      {
        model: model.modelName,
        enable_thinking: false,
        temperature: 0.2,
        // MiniMax 这类模型的思考量很大，token 给不够会 finish=length 导致拿不到 JSON
        max_tokens: Math.min(16384, Math.max(8192, observations.length * 400)),
        messages: [
          { role: 'system', content: '你是资深测试负责人，只输出 JSON，不要输出任何解释文字。' },
          { role: 'user', content: prompt },
        ],
      },
      120000
    );
    const data = JSON.parse(resp.text);
    const message = data?.choices?.[0]?.message || {};
    // 有些模型（尤其开了思考的）会把答案放在 reasoning_content 里
    const content = message.content || message.reasoning_content || '';
    const parsed = extractJsonObject(content);
    const inventory = Array.isArray(parsed?.inventory)
      ? parsed.inventory
          .filter((item) => item && item.name)
          .map((item) => ({
            name: String(item.name).slice(0, 60),
            detail: String(item.detail || '').slice(0, 160),
          }))
      : [];
    const steps = Array.isArray(parsed?.steps)
      ? parsed.steps
          .filter((item) => item && (item.instruction || item.title))
          .map((item, index) => ({
            title: String(item.title || `第 ${index + 1} 步`).slice(0, 60),
            instruction: String(item.instruction || item.title || '').slice(0, 300),
            checks: String(item.checks || '').slice(0, 200),
          }))
      : [];
    if (!steps.length) throw new Error('模型未给出可执行步骤');
    run.logs.push(
      `[${nowTime()}] 规划完成：内容清单 ${inventory.length} 项 / 测试步骤 ${steps.length} 步`
    );
    return { inventory, steps, source: 'model' };
  } catch (error) {
    run.logs.push(`[${nowTime()}] 规划失败（${error.message}），降级为直接使用探索动作`);
    return blindTest.fallbackPlan(observations);
  }
}

/**
 * 盲测三段式：① 探索摸底 → ② 规划 → ③ 按计划执行。
 */
async function executeBlindTestPhases({ run, suite, modelConfig, blindStep }) {
  const theme = String(blindStep.content || '').trim() || '目标应用';
  const depth = blindStep.depth || blindTest.DEFAULT_DEPTH;
  const d = blindTest.getDepth(depth);
  // 跑测前准备：iOS 起 WDA 代理 / Android 解析当前 IP:port
  await prepareDeviceForRun(run.deviceSerial);
  const blocks = buildMidsceneBlocks(suite, run.deviceSerial, modelConfig);

  // ── 阶段追踪 ────────────────────────────────────────────
  // 用户要能在跑的过程中看到「现在到哪一步了」。所以这里维护一个
  // 结构化的阶段列表，实时写进 run，界面直接渲染成时间线。
  const phase = (key, label, patch = {}) => {
    const list = run.phases || (run.phases = []);
    let p = list.find((x) => x.key === key);
    if (!p) {
      p = { key, label, status: 'pending', startedAt: null, elapsedMs: 0, detail: '' };
      list.push(p);
    }
    Object.assign(p, patch);
    return p;
  };
  phase('explore', '① 探索摸底', { status: 'running', startedAt: Date.now() });
  phase('plan', '② 规划', { status: 'pending' });
  phase('exec', '③ 按计划执行', { status: 'pending' });

  // 计划复用（回归模式）：同主题 + 同档位已有计划时直接复用，跳过探索。
  // 这样第二次跑同一主题就是一条**固定路径的标准回归用例**：路径一致、耗时可比、
  // 加载耗时的冷热差异也能稳定复现。
  // 解析每一步的成败（--continue-on-error 下可能有步过、有步败）
  //
  // ⚠ 正则要兼容 Midscene 的输出格式：`✔︎ 1. 标题`
  //   那个 ✔ 是 U+2714 后面跟了个**变体选择符 U+FE0E**（`✔︎`），
  //   不处理它就一个都匹配不上。
  const parseStepResults = (logs, from, planSteps) => {
    const out = [];
    for (const line of (logs || []).slice(from)) {
      const m = String(line).match(/([✔✓✘✗❌])\uFE0E?\s*(\d+)\.\s*(.+?)\s*$/u);
      if (!m) continue;
      const idx = Number(m[2]);
      if (!Number.isFinite(idx) || idx < 1 || idx > planSteps.length) continue;
      const passed = /[✔✓]/u.test(m[1]);
      const existing = out.find((x) => x.index === idx);
      if (existing) {
        // 同一步出现两次（重试）→ 取最后一次的结果
        existing.passed = passed;
        existing.status = passed ? 'passed' : 'failed';
      } else {
        out.push({
          index: idx,
          title: planSteps[idx - 1]?.title || m[3],
          passed,
          status: passed ? 'passed' : 'failed',
        });
      }
    }
    return out;
  };

  const planKey = `${theme}::${d.key}`;
  let storedPlan = null;
  try {
    // 计划存在**独立文件**里 —— 放 store.json 会被 /api/devices 的旧快照写回冲掉
    storedPlan = blindTestPlans.getPlan(planKey);
  } catch {}
  if (storedPlan && blindStep.forceExplore !== true && storedPlan.steps?.length) {
    run.logs.push(
      `[${nowTime()}] 复用已有测试计划（${planKey}，规划于 ${storedPlan.updatedAt}）—— 回归模式，跳过探索阶段`
    );
    phase('explore', '① 探索摸底', {
      status: 'skipped',
      elapsedMs: 0,
      detail: `复用已有计划，跳过探索`,
    });
    phase('plan', '② 规划', {
      status: 'skipped',
      elapsedMs: 0,
      detail: `复用 ${storedPlan.steps.length} 步已有计划`,
    });
    phase('exec', '③ 按计划执行', {
      status: 'running',
      startedAt: Date.now(),
      detail: `${storedPlan.steps.length} 步`,
    });
    const reuseYaml = blindTest.buildExecutionYaml({
      plannedSteps: storedPlan.steps,
      deviceBlock: blocks.deviceBlock,
      agentBlock: blocks.agentBlock,
      theme,
    });
    const reuseLogStart = (run.logs || []).length;
    const reuseExecution = await runMidscenePhase({
      run,
      yamlText: reuseYaml,
      label: `③ 按计划执行 · ${storedPlan.steps.length} 步（复用计划）`,
      tmpSuffix: 'exec',
      modelConfig,
    });
    const reuseStepResults = parseStepResults(run.logs, reuseLogStart, storedPlan.steps);
    const reusePassed = reuseStepResults.filter((s) => s.passed).length;
    const reuseFailed = reuseStepResults.filter((s) => !s.passed).length;
    if (reuseStepResults.length) {
      run.logs.push(
        `[${nowTime()}] 执行结果：${reusePassed}/${reuseStepResults.length} 步通过` +
          (reuseFailed ? `，${reuseFailed} 步失败（已继续跑完剩余步骤）` : '')
      );
    }
    phase('exec', '③ 按计划执行', {
      status: reuseExecution.ok ? 'passed' : reuseFailed && reusePassed ? 'partial' : 'failed',
      elapsedMs: reuseExecution.elapsed,
      detail:
        `${storedPlan.steps.length} 步 · 退出码 ${reuseExecution.code}` +
        (reuseStepResults.length ? ` · ${reusePassed}/${reuseStepResults.length} 通过` : ''),
    });
    return {
      execution: reuseExecution,
      stepResults: reuseStepResults,
      blind: {
        theme,
        depth,
        depthLabel: d.label,
        inventory: storedPlan.inventory || [],
        plannedSteps: storedPlan.steps,
        planSource: 'reused',
        explorationReportUrl: storedPlan.explorationReportUrl || null,
        explorationElapsedMs: 0,
        stepResults: reuseStepResults,
      },
    };
  }

  // ① 探索
  const exploreYaml = blindTest.buildExplorationYaml({
    theme,
    depth,
    deviceBlock: blocks.deviceBlock,
    agentBlock: blocks.agentBlock,
    baseContext: blocks.actionContext,
  });
  const explore = await runMidscenePhase({
    run,
    yamlText: exploreYaml,
    label: `① 探索摸底 · ${theme}（${d.label}）`,
    tmpSuffix: 'explore',
    modelConfig,
  });
  phase('explore', '① 探索摸底', {
    status: explore.ok ? 'passed' : 'failed',
    elapsedMs: explore.elapsed,
    detail: explore.ok ? '探索完成' : `退出码 ${explore.code}`,
  });
  if (!explore.reportFile) {
    run.logs.push(`[${nowTime()}] 探索阶段未产出报告，跳过三段式`);
    phase('plan', '② 规划', { status: 'skipped', detail: '探索未产出报告' });
    phase('exec', '③ 按计划执行', { status: 'skipped', detail: '探索未产出报告' });
    return { execution: explore, blind: null };
  }
  const exploreParsed = parseMidsceneReport(explore.reportFile);
  const observations = blindTest.extractObservations(exploreParsed);
  run.logs.push(`[${nowTime()}] 探索阶段记录到 ${observations.length} 个观察点`);

  // ── 中止条件 ────────────────────────────────────────────
  // 探索失败、或探索没找到任何东西时，**不要继续规划+执行**。
  //
  // 为什么：实测有一次盲测，探索阶段就失败了（planning cycle limit 用完），
  // 但平台照样拿 0 个观察点去规划，硬编出 4 个「进入 X / 看清主要入口 /
  // 打开首个服务栏目」这种**纯靠猜**的步骤，然后老老实实跑了 883 秒
  // —— 全部是白跑（那次总耗时 1033 秒，其中 1000 秒毫无意义）。
  //
  // 失败的那次只用了 24.7 秒就结束了 —— 差 42 倍。
  const abort = (reason, detail) => {
    run.logs.push(`[${nowTime()}] ${reason}`);
    phase('plan', '② 规划', { status: 'skipped', elapsedMs: 0, detail });
    phase('exec', '③ 按计划执行', { status: 'skipped', elapsedMs: 0, detail });
    return {
      execution: explore,
      blind: {
        theme,
        depth,
        depthLabel: d.label,
        inventory: [],
        plannedSteps: [],
        planSource: 'aborted',
        explorationReportUrl: `/api/midscene-reports/${encodeURIComponent(explore.reportFile)}`,
        explorationElapsedMs: explore.elapsed,
        aborted: true,
        abortReason: reason,
      },
    };
  };

  if (!explore.ok) {
    return abort(
      `探索阶段失败（退出码 ${explore.code}），已中止后续规划与执行 —— ` +
        `没有可靠的探索结果，硬规划出来的步骤只会是瞎猜，白白浪费十几分钟`,
      '探索失败，已中止'
    );
  }
  if (!observations.length) {
    return abort(
      `探索阶段没有发现任何可用内容，已中止后续规划与执行 —— ` +
        `连入口都没找到，无从规划测试路径`,
      '无观察点，已中止'
    );
  }

  // ② 规划
  const planStartedAt = Date.now();
  phase('plan', '② 规划', { status: 'running', startedAt: planStartedAt });
  const plan = await planBlindTest({ run, theme, depth, observations, modelConfig });
  phase('plan', '② 规划', {
    status: 'passed',
    elapsedMs: Date.now() - planStartedAt,
    detail: `清单 ${plan.inventory.length} 项 · 计划 ${plan.steps.length} 步`,
  });

  // 存下计划，供下次同主题回归复用
  // （存独立文件 —— 放 store.json 会被 /api/devices 的旧快照写回冲掉）
  try {
    const saved = blindTestPlans.savePlan(planKey, {
      theme,
      depth,
      inventory: plan.inventory,
      steps: plan.steps,
      explorationReportUrl: `/api/midscene-reports/${encodeURIComponent(explore.reportFile)}`,
    });
    if (saved) {
      run.logs.push(`[${nowTime()}] 测试计划已保存（${planKey}），下次同主题可直接回归复用`);
    } else {
      run.logs.push(`[${nowTime()}] ⚠ 测试计划保存失败（${planKey}），下次仍需重新探索`);
    }
  } catch (err) {
    run.logs.push(`[${nowTime()}] ⚠ 测试计划保存异常：${err.message}`);
  }

  // ③ 执行
  const execYaml = blindTest.buildExecutionYaml({
    plannedSteps: plan.steps,
    deviceBlock: blocks.deviceBlock,
    // 执行阶段的 planning 轮次上限跟档位走。
    // 原来写死 30 —— 模型一旦在某一步陷进去（元素找不到、页面不对），
    // 会白白重规划 30 轮 × 十几秒 = 几百秒，然后**整个 7 步计划全废**
    // （Midscene 默认 bail limit = 1，第一个 task 失败就 abort 整个文件）。
    // 调小之后：卡住的步早点放弃，后面的步照跑（配合 --continue-on-error）。
    agentBlock: {
      ...blocks.agentBlock,
      replanningCycleLimit: Math.max(12, d.maxCycles),
    },
    theme,
  });
  phase('exec', '③ 按计划执行', {
    status: 'running',
    startedAt: Date.now(),
    detail: `${plan.steps.length} 步`,
  });
  const execLogStart = (run.logs || []).length;
  const execution = await runMidscenePhase({
    run,
    yamlText: execYaml,
    label: `③ 按计划执行 · ${plan.steps.length} 步`,
    tmpSuffix: 'exec',
    modelConfig,
  });

  // 解析每一步的成败（--continue-on-error 下可能有步过、有步败）
  const execLogs = (run.logs || []).slice(execLogStart);
  const stepResults = parseStepResults(execLogs, 0, plan.steps);
  const passedCount = stepResults.filter((s) => s.passed).length;
  const failedCount = stepResults.filter((s) => !s.passed).length;
  if (stepResults.length) {
    run.logs.push(
      `[${nowTime()}] 执行结果：${passedCount}/${stepResults.length} 步通过` +
        (failedCount ? `，${failedCount} 步失败（已继续跑完剩余步骤）` : '')
    );
  }

  phase('exec', '③ 按计划执行', {
    status: execution.ok ? 'passed' : failedCount && passedCount ? 'partial' : 'failed',
    elapsedMs: execution.elapsed,
    detail:
      `${plan.steps.length} 步 · 退出码 ${execution.code}` +
      (stepResults.length ? ` · ${passedCount}/${stepResults.length} 通过` : ''),
  });

  return {
    execution,
    stepResults,
    blind: {
      theme,
      depth,
      depthLabel: d.label,
      inventory: plan.inventory,
      plannedSteps: plan.steps,
      planSource: plan.source,
      explorationReportUrl: `/api/midscene-reports/${encodeURIComponent(explore.reportFile)}`,
      explorationElapsedMs: explore.elapsed,
      stepResults,
    },
  };
}

/**
 * 跑一个 Midscene 阶段（一次独立的 Midscene 运行）。
 *
 * 盲测三段式会跑三次：探索 → 执行（规划是纯模型调用，不占设备）。
 * 每次都返回自己的报告文件，因此「探索发现」与「执行结果」可以分别呈现。
 */
async function executeLiveMidsceneRun(run, suite, modelConfig) {
  const startedMs = Date.now();
  const blindStep = (suite.steps || []).find((st) => st.type === 'blindTest');
  run.logs.push(`[${nowTime()}] 启动原生官方 Midscene 引擎 (Node 22 + @midscene/cli)`);
  run.logs.push(`[${nowTime()}] 目标真机: ${run.deviceSerial}`);
  const envPreview = buildEnvObject(modelConfig);
  run.logs.push(
    `[${nowTime()}] 模型: 规划=${envPreview.MIDSCENE_MODEL_NAME} | 视觉=${envPreview.MIDSCENE_INSIGHT_MODEL_NAME || '跟随默认'} | 定位=${envPreview.MIDSCENE_LOCATE_MODEL_NAME || '跟随默认'}`
  );
  run.logs.push(
    `[${nowTime()}] 执行模式: ${(suite.steps || []).some((st) => st.type === 'blindTest') ? '盲测三段式（探索 → 规划 → 执行）' : '固定步骤'}`
  );

  // 设备预检 + 唤醒常亮：无线调试在息屏后会被系统自动关闭，必须让屏幕保持亮着
  const devicePrep = { previousTimeout: null };
  try {
    const store = readStore();
    const record = findReusableDeviceSettings(store, run.deviceSerial) || {};
    // iOS 设备不能走 ADB 那套（唤醒/清 scrcpy server 都要 adb shell）——
    // 之前会拿 ios:// 的序列号去调 adb，刷出一堆
    // 「adb: unknown host service '//[fdXX::1]:8100:features'」的报错。
    if (iosWda.isIosSerial(run.deviceSerial)) {
      run.logs.push(`[${nowTime()}] iOS 设备：跳过 ADB 预检（保持设备解锁即可）`);
    } else {
    const online = await adb.isDeviceOnline(run.deviceSerial);
    if (!online) {
      run.logs.push(`[${nowTime()}] 设备不在线，尝试自动重连...`);
      const reconnect = await adb.reconnectDevice(record);
      if (reconnect.ok) {
        run.logs.push(`[${nowTime()}] 已自动重连: ${reconnect.endpoint} (${reconnect.via})`);
      } else {
        run.logs.push(`[${nowTime()}] 自动重连失败: ${reconnect.message}`);
      }
    }
    const prep = await adb.prepareDeviceForRun(run.deviceSerial);
    devicePrep.previousTimeout = prep.previousTimeout;
    run.logs.push(`[${nowTime()}] ${prep.message}`);
    }
  } catch (error) {
    run.logs.push(`[${nowTime()}] 设备准备异常（继续执行）: ${error.message}`);
  }

  // 起跑前把画面变化时间线清干净并预热 scrcpy 会话：
  // 跑测期间并行记录「画面什么时候变、变化多大」，事后据此算出每次跳转的加载耗时。
  // 注意：上面的设备准备会清理设备上的残留 scrcpy server（也会清掉我们自己的），
  // 所以这里必须重建会话，否则整轮都收不到帧。
  // iOS 设备没有 scrcpy（走 WDA 的 MJPEG），调它只会拿 ios:// 的 serial 去问 adb，
  // 刷出一堆 "unknown host service" 报错。
  if (!iosWda.isIosSerial(run.deviceSerial)) {
    const timelineSerial = resolveCanonicalSerial(run.deviceSerial);
    scrcpyStream.resetDeviceStreams(timelineSerial);
    scrcpyStream.ensureJpegTranscoder(timelineSerial);
    // 时间线记录器：即使会话被设备端回收也会自动重建，保证整轮都有数据
    scrcpyStream.startTimelineRecorder(timelineSerial);
  }


  // ===== 执行 =====
  // 固定步骤 → 单阶段；盲测步骤 → 探索 / 规划 / 执行 三阶段
  let phaseResult;
  let blind = null;
  run.steps.forEach((s) => {
    s.status = 'running';
  });

  if (blindStep) {
    const outcome = await executeBlindTestPhases({ run, suite, modelConfig, blindStep });
    phaseResult = outcome.execution;
    blind = outcome.blind;
  } else {
    // 跑测前准备：iOS 起 WDA 代理 / Android 解析当前 IP:port
    await prepareDeviceForRun(run.deviceSerial);
    const yamlText = buildMidsceneYaml(suite, run.deviceSerial, modelConfig);
    phaseResult = await runMidscenePhase({
      run,
      yamlText,
      label: 'Midscene 执行',
      tmpSuffix: 'main',
      modelConfig,
    });
  }

  if (blind) {
    run.blindTest = blind;
  }

  // ===== 收尾 =====
  activeRunControls.delete(run.id);
  adb
    .restoreDeviceAfterRun(run.deviceSerial, devicePrep.previousTimeout)
    .catch(() => {});
  // 保存本次跑测期间的画面变化时间线（用于计算每一步的加载耗时）
  try {
    scrcpyStream.stopTimelineRecorder(timelineSerial);
    run.deviceTimeline = scrcpyStream.getFrameTimeline(timelineSerial, startedMs - 2000);
    const summaryFrames = (run.deviceTimeline || []).length;
    if (summaryFrames > 0) {
      run.logs.push(`[${nowTime()}] 已记录画面变化时间线 ${summaryFrames} 帧（用于计算页面加载耗时）`);
    }
  } catch {}

  const ok = phaseResult.ok;
  const manuallyStopped = phaseResult.manuallyStopped;
  const code = phaseResult.code;
  // 探索阶段失败/无观察点 → 主动中止（没跑成任何测试步骤）
  // 这种情况下探索本身可能「成功退出」（退出码 0），但整体仍然是失败 ——
  // 不能因为 explore.ok 为 true 就判成通过。
  const aborted = Boolean(blind?.aborted);
  // 「部分通过」：执行阶段有步过也有步败（--continue-on-error 的结果）。
  // 这种情况下退出码非 0，但把它算成 failed 会掩盖「大部分步骤其实跑通了」。
  const stepResults = blind?.stepResults || [];
  const passedSteps = stepResults.filter((s) => s.passed).length;
  const failedSteps = stepResults.filter((s) => !s.passed).length;
  const isPartial = !aborted && !manuallyStopped && failedSteps > 0 && passedSteps > 0;
  const overallOk = (ok && !aborted) || isPartial;
  run.durationMs = Date.now() - startedMs;
  run.finishedAt = new Date().toISOString();
  run.status = manuallyStopped
    ? 'stopped'
    : aborted
      ? 'failed'
      : isPartial
        ? 'partial'
        : overallOk
          ? 'passed'
          : 'failed';

  const reportFile = phaseResult.reportFile;
  if (reportFile) {
    run.midsceneReportUrl = `/api/midscene-reports/${encodeURIComponent(reportFile)}`;
    run.logs.push(`[${nowTime()}] 已关联官方可视化截图回放报告: ${reportFile}`);
  }

  const avgMs = Math.round(run.durationMs / Math.max(1, run.steps.length));
  run.steps.forEach((s) => {
    s.status = overallOk ? 'passed' : 'failed';
    s.durationMs = avgMs;
    s.message = manuallyStopped
      ? '任务已手动终止'
      : aborted
        ? blind?.abortReason || '探索阶段未能产出可用结果，已中止本次测试'
        : overallOk
          ? '官方 Midscene 执行通过（可点击上方打开官方截图回放）'
          : `官方 Midscene 退出码 ${code}，请查看日志或官方回放报告`;
  });
  run.summary = {
    total: run.steps.length,
    passed: overallOk ? run.steps.length : 0,
    failed: overallOk ? 0 : run.steps.length,
    passRate: overallOk ? 100 : 0,
    estimatedTokens: run.steps.filter((s) => s.type !== 'runAdbShell').length * 1800,
  };
  // 盲测的「部分通过」要体现真实步数
  if (stepResults.length) {
    run.summary = {
      total: stepResults.length,
      passed: passedSteps,
      failed: failedSteps,
      passRate: Math.round((passedSteps / stepResults.length) * 100),
      estimatedTokens: run.steps.filter((s) => s.type !== 'runAdbShell').length * 1800,
    };
  }
  run.logs.push(
    manuallyStopped
      ? `[${nowTime()}] Midscene 已手动终止，耗时 ${(run.durationMs / 1000).toFixed(2)}s`
      : aborted
        ? `[${nowTime()}] 已在探索阶段中止（未执行任何测试步骤），耗时 ${(run.durationMs / 1000).toFixed(2)}s`
        : `[${nowTime()}] Midscene 执行结束，退出码: ${code}，总耗时 ${(run.durationMs / 1000).toFixed(2)}s`
  );

  const store = readStore();
  store.reports.unshift(JSON.parse(JSON.stringify(run)));
  store.reports = store.reports.slice(0, 50);
  writeStore(store);
}

async function runMidscenePhase({ run, yamlText, label, tmpSuffix, modelConfig }) {
  const tmpFile = path.join(os.tmpdir(), `autoqa-${run.id}-${tmpSuffix}.yaml`);
  fs.writeFileSync(tmpFile, yamlText, 'utf8');

  const node22 = path.join(__dirname, '..', '.runtime', 'node22', 'bin', 'node');
  const midsceneBin = path.join(__dirname, '..', '.runtime', 'midscene', 'node_modules', '.bin', 'midscene');
  const env = buildEnvObject(modelConfig);
  const startedAt = Date.now();
  run.logs.push(`[${nowTime()}] ▶ ${label} 开始`);

  // 执行阶段加 `--continue-on-error`：
  //   计划里的多步在同一个 YAML 里，Midscene 默认 bail limit = 1 ——
  //   **第一步失败就 abort 整个文件**，后面的步全都不跑。
  //   （实测 7 步计划在第 3 步卡住 → 692 秒白烧 → 一步没成。）
  //   开启后：卡住的步算失败，其余步照跑 → 能拿到**部分结果**。
  //   ⚠ 只给执行阶段加 —— 探索阶段必须「失败即中止」，
  //     否则会拿一个不可靠的探索结果去规划。
  const cliArgs = [midsceneBin, tmpFile];
  if (tmpSuffix === 'exec') {
    cliArgs.push('--continue-on-error');
    run.logs.push(`[${nowTime()}] 执行阶段启用「失败继续」：单步失败不再中断整份计划`);
  }

  const child = spawn(node22, cliArgs, {
    env,
    cwd: path.join(__dirname, '..', '.runtime', 'midscene'),
    detached: true,
  });

  let manuallyStopped = false;
  const signalGroup = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try { child.kill(sig); } catch {}
    }
  };

  activeRunControls.set(run.id, {
    stop: () => {
      manuallyStopped = true;
      run.logs.push(`[${nowTime()}] 收到手动终止指令，正在停止 Midscene 进程...`);
      signalGroup('SIGCONT');
      signalGroup('SIGKILL');
    },
    pause: () => {
      if (run.status !== 'running') return;
      signalGroup('SIGSTOP');
      run.status = 'paused';
      run.logs.push(`[${nowTime()}] Midscene 进程已暂停 (SIGSTOP)`);
    },
    resume: () => {
      if (run.status !== 'paused') return;
      signalGroup('SIGCONT');
      run.status = 'running';
      run.logs.push(`[${nowTime()}] Midscene 进程已恢复继续执行 (SIGCONT)`);
    },
  });

  child.stdout.on('data', (chunk) => {
    for (const l of chunk.toString().split('\n').filter(Boolean)) run.logs.push(`[${nowTime()}] ${l}`);
  });
  child.stderr.on('data', (chunk) => {
    for (const l of chunk.toString().split('\n').filter(Boolean)) run.logs.push(`[${nowTime()}] ${l}`);
  });
  child.on('error', (err) => {
    run.logs.push(`[${nowTime()}] 启动失败: ${err.message}`);
  });

  return new Promise((resolve) => {
    child.on('close', (code) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      const reportFile = findMidsceneReportFilename(run.logs, startedAt);
      const elapsed = Date.now() - startedAt;
      run.logs.push(
        `[${nowTime()}] ◼ ${label} 结束，退出码 ${code}，耗时 ${(elapsed / 1000).toFixed(2)}s` +
          (reportFile ? `，报告 ${reportFile}` : '')
      );
      resolve({ ok: !manuallyStopped && code === 0, code, reportFile, elapsed, manuallyStopped });
    });
  });
}

app.post('/api/runs/start', (req, res) => {
  const { suiteId, deviceSerial, deviceName, executionMode } = req.body || {};
  const store = readStore();
  const suite = store.suites.find((s) => s.id === suiteId);
  if (!suite) return res.status(404).json({ error: '未找到指定测试套件' });

  const modelConfig = store.modelConfig;
  const serial = deviceSerial || 'DEMO-ANDROID-001';
  const mode = serial.startsWith('DEMO-') ? 'demo' : executionMode || 'live';

  const runId = `rep-${Date.now()}`;
  const run = {
    id: runId,
    suiteId: suite.id,
    suiteName: suite.name,
    miniAppName: suite.miniAppName,
    deviceSerial: serial,
    deviceName: deviceName || serial,
    executionMode: mode,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: 0,
    modelSnapshot: {
      planning: modelConfig.defaultModel?.modelName || '-',
      insight: modelConfig.insight?.enabled
        ? modelConfig.insight.modelName
        : modelConfig.defaultModel?.modelName || '-',
      locate: modelConfig.locate?.enabled
        ? modelConfig.locate.modelName
        : modelConfig.defaultModel?.modelName || '-',
      cacheEnabled: !!modelConfig.options?.enableCache,
    },
    summary: {
      total: suite.steps.length,
      passed: 0,
      failed: 0,
      passRate: 0,
      estimatedTokens: 0,
    },
    steps: (suite.steps || []).map((st, idx) => {
      const resolved = resolveStepRole(st, modelConfig);
      return {
        id: st.id,
        index: idx + 1,
        type: st.type,
        content: st.content,
        status: 'pending',
        durationMs: 0,
        roleUsed: resolved.role,
        modelUsed: resolved.model,
        tokens: 0,
        message: '',
      };
    }),
    logs: [],
  };

  activeRuns.set(runId, run);
  if (mode === 'live') {
    const midsceneBin = path.join(__dirname, '..', '.runtime', 'midscene', 'node_modules', '.bin', 'midscene');
    if (fs.existsSync(midsceneBin)) {
      executeLiveMidsceneRun(run, suite, modelConfig);
    } else {
      getOrInitDeviceSettings(serial)
        .then((devSettings) =>
          runNativeLiveTest(run, suite, modelConfig, devSettings, (completedRun) => {
            const s = readStore();
            s.reports.unshift(JSON.parse(JSON.stringify(completedRun)));
            s.reports = s.reports.slice(0, 50);
            writeStore(s);
          })
        )
        .catch((err) => {
          run.status = 'failed';
          run.logs.push(`[${nowTime()}] 执行异常: ${err.message}`);
        });
    }
  } else {
    executeDemoRun(run, suite, modelConfig);
  }

  res.json(run);
});

/**
 * 给 run / report 补上「诊断信息」。
 *
 * 为什么在读取时算而不是写入时算：
 *   ① 日志有 100~200 行，逐处 push 时解析太浪费；
 *   ② **历史报告也能受益** —— 以前跑失败的任务，
 *      现在打开也能立刻看到「失败原因」和人话建议。
 */
function withDiagnostics(run) {
  if (!run) return run;
  try {
    run.errorSummary = extractRunError(run.logs) || null;
    run.keyLogs = pickKeyLogLines(run.logs);
    run.logCount = (run.logs || []).length;
    // 阶段进度：新任务在运行时就有结构化数据；历史报告从日志反推
    if (!run.phases || !run.phases.length) {
      const parsed = parsePhasesFromLogs(run.logs);
      if (parsed) run.phases = parsed;
    }
    // 当前执行到第几步（从 Midscene 的 `◌ N. 标题` 行反推）
    const logs = run.logs || [];
    for (let i = logs.length - 1; i >= 0; i -= 1) {
      const m = String(logs[i]).match(/[◌✔✓✘✗❌]\s*(\d+)[.、]\s*(.+?)\s*$/u);
      if (m) {
        run.currentStep = {
          index: Number(m[1]),
          title: m[2].replace(/\s+$/u, ''),
          status: /[✔✓]/u.test(m[0]) ? 'passed' : /[✘✗❌]/u.test(m[0]) ? 'failed' : 'running',
        };
        break;
      }
    }
  } catch {}
  return run;
}

app.get('/api/runs/active', (_req, res) => {
  // 返回**所有**活动任务 —— 之前只返回第一个，
  // 于是同时跑第二个任务时，第一个就从界面上「消失」了。
  // 平台本来就支持多任务并发（activeRuns 是 Map）。
  const runs = [];
  for (const run of activeRuns.values()) {
    if (run.status === 'running' || run.status === 'paused') {
      runs.push(run);
    }
  }
  runs.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  res.json({ active: runs[0] || null, runs: runs.map(withDiagnostics) });
});

app.post('/api/runs/:id/pause', (req, res) => {
  const ctrl = activeRunControls.get(req.params.id);
  const run = activeRuns.get(req.params.id);
  if (!ctrl || !run) return res.status(404).json({ ok: false, error: '当前没有运行中的任务' });
  ctrl.pause();
  res.json({ ok: true, run });
});

app.post('/api/runs/:id/resume', (req, res) => {
  const ctrl = activeRunControls.get(req.params.id);
  const run = activeRuns.get(req.params.id);
  if (!ctrl || !run) return res.status(404).json({ ok: false, error: '当前没有已暂停的任务' });
  ctrl.resume();
  res.json({ ok: true, run });
});

app.post('/api/runs/:id/stop', (req, res) => {
  const ctrl = activeRunControls.get(req.params.id);
  const run = activeRuns.get(req.params.id);
  if (!ctrl || !run) return res.status(404).json({ ok: false, error: '当前没有运行中的任务' });
  ctrl.stop();
  res.json({ ok: true, run });
});

app.get('/api/runs/:id', (req, res) => {
  const live = activeRuns.get(req.params.id);
  if (live) return res.json(withDiagnostics(live));
  const store = readStore();
  const saved = (store.reports || []).find((r) => r.id === req.params.id);
  if (saved) return res.json(withDiagnostics(saved));
  return res.status(404).json({ error: 'Run not found' });
});

// Serve official Midscene visual replay HTML reports (with screenshots & bounding boxes)
app.get('/api/midscene-reports/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  if (!safeName.endsWith('.html')) return res.status(400).send('Invalid report file');
  const fullPath = path.join(MIDSCENE_REPORT_DIR, safeName);
  if (!fs.existsSync(fullPath)) return res.status(404).send('Midscene report not found');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.sendFile(fullPath);
});

app.get('/api/midscene-reports/:filename/flow', (req, res) => {
  const parsed = parseMidsceneReport(req.params.filename);
  if (!parsed) return res.status(404).json({ error: 'Midscene flow not found' });
  // 取出这次跑测期间记录的「画面变化时间线」，用于计算每一步的页面加载耗时
  let timeline = null;
  try {
    const store = readStore();
    const record = (store.reports || []).find((item) =>
      String(item.midsceneReportUrl || '').endsWith(parsed.filename)
    );
    if (Array.isArray(record?.deviceTimeline) && record.deviceTimeline.length) {
      timeline = record.deviceTimeline;
    }
  } catch {}
  const { screens, steps } = buildBusinessSteps(parsed, { timeline });
  const semantics = loadReportSemantics(parsed.filename);
  const summaryMap = new Map((semantics?.steps || []).map((item) => [item.index, item]));
  const mergedSteps = steps.map((step) => {
    const summary = summaryMap.get(step.index);
    return {
      ...step,
      title: summary?.title || '',
      description: summary?.description || '',
      businessResult: summary?.result || '',
    };
  });
  return res.json({
    filename: parsed.filename,
    modelUsage: parsed.modelUsage || {},
    timingStats: parsed.timingStats || null,
    screens: screens.map((screen) => ({
      index: screen.index,
      title: `画面 ${screen.index + 1}`,
      screenshot: screen.screenshot,
      capturedAt: screen.capturedAt,
      frameId: screen.frameId,
    })),
    steps: mergedSteps,
    hasSemantics: Boolean(semantics?.steps?.length),
    semanticsUpdatedAt: semantics?.updatedAt || null,
  });
});

// ==================== REPORTS ====================
app.get('/api/reports', (_req, res) => {
  const store = readStore();
  res.json((store.reports || []).map(withDiagnostics));
});

app.get('/api/reports/:id', (req, res) => {
  const store = readStore();
  const report = (store.reports || []).find((r) => r.id === req.params.id);
  if (!report) return res.status(404).json({ error: 'Report not found' });
  res.json(report);
});

app.delete('/api/reports/:id', (req, res) => {
  const store = readStore();
  store.reports = (store.reports || []).filter((r) => r.id !== req.params.id);
  writeStore(store);
  res.json({ ok: true });
});

app.get('/api/reports/:id/export', (req, res) => {
  const store = readStore();
  const report = (store.reports || []).find((r) => r.id === req.params.id);
  if (!report) return res.status(404).json({ error: 'Report not found' });

  const format = String(req.query.format || 'html').toLowerCase();
  const safeBase = `report-${report.id}`;

  if (format === 'md' || format === 'markdown') {
    const md = exportReportMarkdown(report);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.md"`);
    return res.send(md);
  }
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.json"`);
    return res.send(JSON.stringify(report, null, 2));
  }
  const html = exportReportHtml(report);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.html"`);
  return res.send(html);
});

// ==================== SERVE STATIC FRONTEND ====================
const DIST_DIR = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// Global Express error handler
app.use((err, _req, res, _next) => {
  console.error('[AutoQA Express Error]', err && err.stack ? err.stack : err);
  if (!res.headersSent) {
    res.status(500).json({ ok: false, error: err?.message || 'Internal Server Error' });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const match = u.pathname.match(/^\/ws\/scrcpy\/(.+)$/);
    if (!match) {
      socket.destroy();
      return;
    }
    const serial = decodeURIComponent(match[1]);
    const maxSize = Number(u.searchParams.get('maxSize')) || 960;
    const maxFps = Number(u.searchParams.get('fps')) || 30;
    const bitrate = Number(u.searchParams.get('bitrate')) || 2000000;
    const fresh = u.searchParams.get('fresh') === '1';

    wss.handleUpgrade(req, socket, head, (ws) => {
      attachScrcpyWebSocket(ws, serial, { maxSize, maxFps, bitrate, fresh });
    });
  } catch {
    socket.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[AutoQA Server] running at http://localhost:${PORT} (scrcpy: ${isScrcpyAvailable() ? 'ready' : 'unavailable'})`);
  // 清理上一次服务遗留的无线隧道 —— 否则设备侧的 CoreDeviceProxy 还被占着，
  // 新的连接会撞车（每台设备只能有一条隧道）
  iosWireless.cleanupOrphanTunnels().catch(() => {});
  // 自动重连：iPhone 息屏会关掉无线连接，隧道随之断掉
  iosAutoReconnect.start();
});
