const http = require('http');
const { resolveIosModel, buildIosDisplayName } = require('./iosModel');
const { scalePngToJpeg } = require('./pngScaler');

const wdaSessionCache = new Map(); // "host:port" -> { sessionId, width, height, scale, updatedAt }
// MJPEG 参数下发记录（用于节流）
const mjpegSettingsState = new Map(); // "host:port:sessionId" -> { quality, ratio, at }

function isIosSerial(serial) {
  return String(serial || '').startsWith('ios://');
}

/**
 * 解析 ios:// 序列号。
 *
 * host 可能是 IPv4（192.168.1.101）、IPv6（fd00::1）、带方括号的 IPv6（[fd00::1]）
 * —— 无线隧道给出的就是最后一种，所以这里必须能把方括号剥掉、
 * 让 Node 的 http.request 能正确识别为 IPv6 字面量。
 */
function parseIosSerial(serial) {
  const raw = String(serial || '').replace(/^ios:\/\//, '').trim();
  let hostPart;
  let portPart;

  if (raw.startsWith('[')) {
    // [fd00::1]:8100
    const close = raw.indexOf(']');
    hostPart = raw.slice(1, close > 0 ? close : undefined);
    const rest = raw.slice(close > 0 ? close + 1 : 0);
    portPart = rest.startsWith(':') ? rest.slice(1) : '';
  } else {
    const idx = raw.lastIndexOf(':');
    if (idx >= 0) {
      const tail = raw.slice(idx + 1);
      const head = raw.slice(0, idx);
      // 判定规则（按优先级）：
      //  1. 尾段是纯数字且 ≤5 位 → 那是端口
      //  2. 否则如果 head 里还有冒号 → 无括号的 IPv6，整串都是 host
      //  3. 否则 → IPv4:port
      if (/^\d{1,5}$/.test(tail) && !head.includes(':')) {
        hostPart = head;
        portPart = tail;
      } else if (head.includes(':')) {
        hostPart = raw;
        portPart = '';
      } else {
        hostPart = head;
        portPart = tail;
      }
    } else {
      hostPart = raw;
      portPart = '';
    }
  }

  return {
    host: (hostPart || '').trim(),
    wdaPort: Number(portPart) || 8100,
  };
}

function makeIosSerial(host, wdaPort = 8100) {
  const h = String(host || '').trim();
  // IPv6 字面量在 URL/host 语境里要加方括号
  const needsBracket = h.includes(':') && !h.startsWith('[');
  const normalized = needsBracket ? `[${h}]` : h;
  return `ios://${normalized}:${Number(wdaPort) || 8100}`;
}

/** 判断 host 是否是 IPv6 字面量 */
function isIpv6Host(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  return h.includes(':');
}

/**
 * 转成能直接放进 URL 的 host 形式。
 *
 * IPv6 字面量在 URL 里必须写成 [fd00::1]，否则 `new URL('http://fd00::1:8100')`
 * 会抛 "Invalid URL"（无线隧道给的正是这种地址）。
 */
function toUrlHost(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h) return h;
  return h.includes(':') ? `[${h}]` : h;
}

function wdaRequest(host, port, method, reqPath, body = null, timeout = 5000) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const rawHost = String(host || '').trim().replace(/^\[|\]$/g, '');

    const req = http.request(
      {
        hostname: rawHost,
        port: Number(port) || 8100,
        path: reqPath,
        method,
        // 无线隧道给的设备地址是 IPv6（fd00::1 之类），不能强制 IPv4
        family: isIpv6Host(rawHost) ? 6 : 4,
        timeout,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            text,
            json,
          });
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error(`WDA 请求超时 (${timeout}ms)`)));
    req.on('error', (err) => {
      resolve({ ok: false, status: 0, text: '', json: null, error: err.message });
    });

    if (payload) req.write(payload);
    req.end();
  });
}

async function checkWdaStatus(host, wdaPort = 8100, timeout = 2500) {
  const res = await wdaRequest(host, wdaPort, 'GET', '/status', null, timeout);
  if (!res.ok || !res.json) {
    return {
      ok: false,
      online: false,
      error: res.error || `无法连接 WDA (${host}:${wdaPort})`,
    };
  }
  const val = res.json.value || {};
  const osInfo = val.os || {};
  return {
    ok: true,
    online: true,
    osName: osInfo.name || 'iOS',
    osVersion: osInfo.version || '',
    iosIp: val.ios?.ip || host,
    sessionId: res.json.sessionId || null,
    buildTime: val.build?.time || '',
    raw: res.json,
  };
}

/**
 * 下发 MJPEG 预览参数。
 *
 * 缩放比例按「目标预览宽度 ÷ 设备实际像素宽」算 —— WDA 的 mjpegScalingFactor
 * 是百分比，50 = 半分辨率。前端默认要 480px 宽，iPhone XS Max 是 1242px，
 * 所以 480/1242 ≈ 39% 就够了（原来固定 50%，白白多传 60% 的像素）。
 *
 * @param {number} targetWidth 期望的预览宽度（像素）
 */
async function applyMjpegSettings(host, wdaPort, sessionId, deviceWidth, deviceHeight, targetWidth = 480) {
  const pixelWidth = Math.round((deviceWidth || 0) * (deviceHeight ? 3 : 1)) || 1242;
  // WDA 的截图是物理像素（逻辑宽 × scale），这里用物理像素宽算比例
  const physicalWidth = deviceWidth && deviceHeight ? deviceWidth * 3 : deviceWidth || 1242;
  const ratio = physicalWidth
    ? Math.max(20, Math.min(100, Math.round((targetWidth / physicalWidth) * 100)))
    : 40;
  const quality = 25;

  // 节流：设备列表接口每 5 秒轮询一次，每次都下发设置会白白打 WDA。
  // 参数**完全没变**才跳过；换了预览宽度必须立刻生效（不等 30 秒）。
  const key = `${host}:${wdaPort}:${sessionId}`;
  const prev = mjpegSettingsState.get(key);
  const sameParams = prev && prev.quality === quality && prev.ratio === ratio;
  if (sameParams && Date.now() - prev.at < 30000) {
    return { ok: true, skipped: true };
  }
  mjpegSettingsState.set(key, { quality, ratio, at: Date.now() });

  return wdaRequest(
    host,
    wdaPort,
    'POST',
    `/session/${sessionId}/appium/settings`,
    {
      settings: {
        // 25 是「预览够用」的档位：再高只是白占带宽，帧率反而不稳
        mjpegServerScreenshotQuality: quality,
        mjpegScalingFactor: ratio,
        // WDA 侧的上限；实测 iPhone 端最快也就 ~14fps，给 30 让它自己取最快的
        mjpegServerFramerate: 30,
      },
    },
    3000
  );
}

async function ensureWdaSession(host, wdaPort = 8100) {
  const key = `${host}:${wdaPort}`;
  const cached = wdaSessionCache.get(key);
  if (cached && cached.sessionId && Date.now() - cached.updatedAt < 180000) {
    // 缓存命中也要重新下发 MJPEG 参数 ——
    // WDA 的这些设置是 **session 级**的，只在建 session 时设一次的话，
    // 之后改了平台参数对已有 session 完全无效。
    applyMjpegSettings(host, wdaPort, cached.sessionId, cached.width, cached.height).catch(() => {});
    return cached;
  }

  // First check /status for an active sessionId
  const status = await checkWdaStatus(host, wdaPort, 3000);
  if (!status.ok) {
    wdaSessionCache.delete(key);
    throw new Error(status.error || 'WDA 未响应');
  }

  let sessionId = status.sessionId;
  if (!sessionId) {
    const created = await wdaRequest(
      host,
      wdaPort,
      'POST',
      '/session',
      { capabilities: { alwaysMatch: {} } },
      6000
    );
    sessionId = created.json?.sessionId || created.json?.value?.sessionId || null;
  }

  if (!sessionId) {
    throw new Error('WDA 创建会话失败，请确认 iPhone 已解锁且 WDA 正常运行');
  }

  // Query logical screen size & scale + tune MJPEG quality/scaling to reduce iPhone heat
  let width = 390;
  let height = 844;
  let scale = 3;

  const [winRes, screenRes] = await Promise.all([
    wdaRequest(host, wdaPort, 'GET', `/session/${sessionId}/window/size`, null, 3000),
    wdaRequest(host, wdaPort, 'GET', `/session/${sessionId}/wda/screen`, null, 3000),
  ]);

  if (winRes.ok && winRes.json?.value?.width && winRes.json?.value?.height) {
    width = Number(winRes.json.value.width);
    height = Number(winRes.json.value.height);
  }
  if (screenRes.ok && screenRes.json?.value?.scale) {
    scale = Number(screenRes.json.value.scale) || 3;
  }

  // MJPEG 预览参数（fire-and-forget）
  //
  // 实测（iPhone XS Max / iOS 18.7.12，Wi-Fi 隧道）：
  //   quality45 scale50 fps20 → 11.2 fps  17.9 Mbps
  //   quality25 scale33 fps30 → 14.1 fps  11.8 Mbps   ← 当前默认
  //   quality20 scale25 fps30 → 14.5 fps   8.3 Mbps
  // fps 的天花板是 iPhone 端的 JPEG 编码速度（约 14fps）；
  // 带宽基本跟**缩放比例的平方**走，跟画质关系不大 —— 画面大部分时间不变，
  // 但 WDA 会一直重新编码，所以缩放是最有效的省带宽手段。
  //
  // 注意：这些设置**只在 session 建立时下发过一次**的话，改参数不会有任何效果
  // （WDA 侧是 session 级的）。所以下面每次用到 session 都重新下发一遍。
  applyMjpegSettings(host, wdaPort, sessionId, width, height).catch(() => {});

  const info = { sessionId, width, height, scale, updatedAt: Date.now() };
  wdaSessionCache.set(key, info);
  return info;
}

/**
 * 读取 iOS 设备信息。
 *
 * @param {string} host WDA 地址（可能是 IPv6 隧道地址）
 * @param {number} wdaPort
 * @param {number} mjpegPort
 * @param {object} [known] 已知的设备信息（来自探测）：{ udid, deviceName, productType }
 *   —— 用来显示真实机型。之前这里把机型硬编码成 'iPhone'，
 *      所以 iPad 加进来也显示成 iPhone。
 */
async function getIosDeviceInfo(host, wdaPort = 8100, mjpegPort = 9100, known = {}) {
  const status = await checkWdaStatus(host, wdaPort, 3500);
  if (!status.ok) {
    throw new Error(status.error || `无法连接 WDA (${host}:${wdaPort})`);
  }

  let width = 390;
  let height = 844;
  let scale = 3;
  try {
    const sess = await ensureWdaSession(host, wdaPort);
    width = sess.width;
    height = sess.height;
    scale = sess.scale;
  } catch {}

  const ver = status.osVersion ? `iOS ${status.osVersion}` : 'iOS';
  // 机型：优先用探测到的 ProductType（iPhone11,6 / iPad13,1 …），
  // 拿不到就退回 iPhone —— 但绝不把 iPad 说成 iPhone。
  const productType = known.productType || '';
  const { category, name: modelName } = resolveIosModel(productType);
  const displayName = buildIosDisplayName(productType, known.deviceName);

  return {
    serial: makeIosSerial(host, wdaPort),
    // serial 里带 UDID 的写法让同设备可去重；地址部分仍是运行时地址
    udid: known.udid || null,
    model: modelName,
    modelCode: productType || null,
    category,
    brand: 'Apple',
    displayName: displayName || `${category} (${ver})`,
    androidVersion: ver,
    screenWidth: width,
    screenHeight: height,
    density: Math.round(scale * 160),
    mode: 'ios-wda',
    ip: host,
    port: Number(wdaPort) || 8100,
    mjpegPort: Number(mjpegPort) || 9100,
  };
}

async function captureIosScreenshot(host, wdaPort = 8100) {
  const res = await wdaRequest(host, wdaPort, 'GET', '/screenshot', null, 6000);
  if (!res.ok || !res.json?.value) {
    return { ok: false, error: res.error || 'iOS WDA 截屏失败' };
  }
  try {
    const buf = Buffer.from(String(res.json.value), 'base64');
    return { ok: true, buffer: buf, contentType: 'image/png' };
  } catch (err) {
    return { ok: false, error: `iOS 截屏解码失败: ${err.message}` };
  }
}

async function performIosAction(host, wdaPort = 8100, action = {}) {
  try {
    if (action.type === 'home') {
      const r = await wdaRequest(host, wdaPort, 'POST', '/wda/homescreen', {}, 5000);
      return { ok: r.ok, message: r.ok ? '已返回 iPhone 主屏幕' : r.error || '返回桌面失败' };
    }
    if (action.type === 'wakeup') {
      const r = await wdaRequest(host, wdaPort, 'POST', '/wda/unlock', {}, 5000);
      return { ok: r.ok, message: r.ok ? '已尝试唤醒/解锁 iPhone' : r.error || '唤醒失败' };
    }

    const sess = await ensureWdaSession(host, wdaPort);
    const sid = sess.sessionId;

    if (action.type === 'launch_wechat') {
      const r = await wdaRequest(
        host,
        wdaPort,
        'POST',
        `/session/${sid}/wda/apps/launch`,
        { bundleId: 'com.tencent.xin' },
        6000
      );
      return { ok: r.ok, message: r.ok ? '已拉起微信 (iOS)' : r.error || '拉起微信失败' };
    }

    if (action.type === 'tap') {
      const x = Math.round(Number(action.x));
      const y = Math.round(Number(action.y));
      const r = await wdaRequest(
        host,
        wdaPort,
        'POST',
        `/session/${sid}/actions`,
        {
          actions: [
            {
              type: 'pointer',
              id: 'finger1',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x, y },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 60 },
                { type: 'pointerUp', button: 0 },
              ],
            },
          ],
        },
        5000
      );
      return { ok: r.ok, message: r.ok ? `iOS 点击 (${x}, ${y})` : r.error || '点击失败' };
    }

    if (action.type === 'swipe' || action.type === 'back') {
      const x1 = action.type === 'back' ? 8 : Math.round(Number(action.x1));
      const y1 = action.type === 'back' ? Math.round(sess.height * 0.5) : Math.round(Number(action.y1));
      const x2 = action.type === 'back' ? Math.round(sess.width * 0.7) : Math.round(Number(action.x2));
      const y2 = action.type === 'back' ? y1 : Math.round(Number(action.y2));
      const duration = Math.max(120, Math.min(1000, Math.round(Number(action.duration) || 260)));

      const r = await wdaRequest(
        host,
        wdaPort,
        'POST',
        `/session/${sid}/actions`,
        {
          actions: [
            {
              type: 'pointer',
              id: 'finger1',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: x1, y: y1 },
                { type: 'pointerDown', button: 0 },
                { type: 'pointerMove', duration, origin: 'viewport', x: x2, y: y2 },
                { type: 'pointerUp', button: 0 },
              ],
            },
          ],
        },
        5000
      );
      return {
        ok: r.ok,
        message: r.ok
          ? action.type === 'back'
            ? '已执行 iOS 左缘右滑返回'
            : `iOS 滑动 (${x1}, ${y1}) → (${x2}, ${y2})`
          : r.error || '滑动失败',
      };
    }

    return { ok: false, message: `暂不支持的 iOS 操作: ${action.type}` };
  } catch (err) {
    wdaSessionCache.delete(`${host}:${wdaPort}`);
    return { ok: false, message: err.message || 'iOS 操作失败' };
  }
}

/**
 * Proxy WDA's built-in MJPEG server (default port 9100) directly to the browser.
 * Returns a cleanup() function.
 */
function startIosMjpegProxy(host, mjpegPort, wdaPort, res, onJpegFrame, targetWidth = 480) {
  let closed = false;
  let upReq = null;
  let pollTimer = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (upReq) {
      try { upReq.destroy(); } catch {}
      upReq = null;
    }
    try {
      if (!res.writableEnded) res.end();
    } catch {}
  };

  // Fallback: poll WDA /screenshot if port 9100 is not reachable.
  //
  // /screenshot 返回的是**全分辨率 PNG**（iPhone XS Max ≈ 3.2MB，单帧 0.8 秒），
  // 直接丢给浏览器会非常卡。这里用一个常驻 ffmpeg 把它缩成 JPEG
  // （常驻而不是每帧起进程 —— 每帧起一次反而更慢）。
  const startScreenshotPoll = () => {
    if (closed) return;
    const tick = async () => {
      if (closed || res.writableEnded) return;
      const snap = await captureIosScreenshot(host, wdaPort);
      if (!closed && !res.writableEnded && snap.ok && snap.buffer && !res.writableNeedDrain) {
        // 全分辨率 PNG（3MB+）→ 缩放后的 JPEG（~73KB），
        // 浏览器解起来轻得多
        const jpeg = await scalePngToJpeg(snap.buffer, targetWidth);
        if (jpeg && !closed && !res.writableEnded) {
          try {
            res.write(
              `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`
            );
            res.write(jpeg);
            res.write('\r\n');
          } catch {
            cleanup();
            return;
          }
        } else if (snap.buffer && !closed && !res.writableEnded) {
          // 转码失败就退回原始 PNG，至少还能看
          try {
            res.write(
              `--frame\r\nContent-Type: image/png\r\nContent-Length: ${snap.buffer.length}\r\n\r\n`
            );
            res.write(snap.buffer);
            res.write('\r\n');
          } catch {
            cleanup();
            return;
          }
        }
      }
      if (!closed) pollTimer = setTimeout(tick, 350);
    };
    tick();
  };

  // Primary: connect directly to WDA MJPEG port (9100)
  const rawMjpegHost = String(host || '').trim().replace(/^\[|\]$/g, '');
  upReq = http.request(
    {
      hostname: rawMjpegHost,
      port: Number(mjpegPort) || 9100,
      path: '/',
      method: 'GET',
      // 无线隧道给的设备地址是 IPv6，不能强制 IPv4
      family: isIpv6Host(rawMjpegHost) ? 6 : 4,
      timeout: 5000,
    },
    (upRes) => {
      if (upRes.statusCode !== 200) {
        upRes.resume();
        startScreenshotPoll();
        return;
      }
      let buf = Buffer.alloc(0);
      const SOI = Buffer.from([0xff, 0xd8]);
      const EOI = Buffer.from([0xff, 0xd9]);

      upRes.on('data', (chunk) => {
        if (closed || res.writableEnded) return;
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        if (buf.length > 3 * 1024 * 1024) {
          buf = Buffer.alloc(0);
          return;
        }
        let start = buf.indexOf(SOI);
        while (start !== -1) {
          const end = buf.indexOf(EOI, start + 2);
          if (end === -1) break;
          const frame = buf.subarray(start, end + 2);
          buf = buf.subarray(end + 2);
          if (onJpegFrame) {
            try { onJpegFrame(Buffer.from(frame)); } catch {}
          }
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

      upRes.on('end', () => {
        if (!closed) startScreenshotPoll();
      });
      upRes.on('error', () => {
        if (!closed) startScreenshotPoll();
      });
    }
  );

  upReq.on('timeout', () => {
    try { upReq.destroy(); } catch {}
    if (!closed) startScreenshotPoll();
  });
  upReq.on('error', () => {
    if (!closed) startScreenshotPoll();
  });
  upReq.end();

  return cleanup;
}

module.exports = {
  isIosSerial,
  parseIosSerial,
  makeIosSerial,
  isIpv6Host,
  toUrlHost,
  checkWdaStatus,
  ensureWdaSession,
  applyMjpegSettings,
  getIosDeviceInfo,
  captureIosScreenshot,
  performIosAction,
  startIosMjpegProxy,
};
