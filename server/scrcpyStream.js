const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const adb = require('./adb');

function resolveScrcpyBinary() {
  const candidates = [
    { version: '3.1', file: path.join(__dirname, '..', '.runtime', 'scrcpy-server-v3.1') },
    { version: '2.7', file: path.join(__dirname, '..', '.runtime', 'scrcpy-server-v2.7') },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.file)) return c;
  }
  return candidates[0];
}

// 注意：必须用自己的 jar 路径。
// Midscene(@yume-chan/scrcpy) 会把它的 scrcpy-server 推到 /data/local/tmp/scrcpy-server.jar，
// 如果我们用同一个路径，两边会互相覆盖 jar（版本还不一样），导致一方的 scrcpy 起不来。
const SCRCPY_JAR_REMOTE = '/data/local/tmp/autoqa-scrcpy-server.jar';

const pushedSerials = new Set();

// 僵尸转码器判定阈值：会话建好后超过这么久没有任何新帧，就认为它死了。
// 场景：scrcpy 进程被系统杀掉 / adb transport 断了 —— 这些都不会置 closed，
// 于是坏实例被一直复用 → 不推送 jar、不产帧 → 画面停在第一帧。
const ZOMBIE_MS = 15000;
const activeScrcpySessions = new Map();

// ==================== 画面变化时间线 ====================
//
// 记录设备画面每次变化的时间与幅度（H.264 帧体积）。
// 用途：跑测期间并行采集，事后就能算出「某次跳转后画面过了多久才稳定」，
// 从而把「加载慢」变成可上报的缺陷，而不是靠固定 sleep 掩盖。
//
// 幅度判读（实测）：画面静止时帧很小（185~2.5KB），页面转场/重绘时帧明显变大（3.7KB~20KB）。

const frameTimelines = new Map();
const TIMELINE_MAX_FRAMES = 6000;

function recordFrameEvent(serial, bytes) {
  let list = frameTimelines.get(serial);
  if (!list) {
    list = [];
    frameTimelines.set(serial, list);
  }
  list.push({ ts: Date.now(), bytes });
  if (list.length > TIMELINE_MAX_FRAMES) list.splice(0, list.length - TIMELINE_MAX_FRAMES);
}

/** 取某个时间窗口内的画面变化时间线 */
function getFrameTimeline(serial, sinceTs = 0, untilTs = Number.MAX_SAFE_INTEGER) {
  const list = frameTimelines.get(serial) || [];
  return list.filter((item) => item.ts >= sinceTs && item.ts <= untilTs);
}

/** 清空某设备的时间线（跑测前调用，避免混入上一次的数据） */
function resetFrameTimeline(serial) {
  frameTimelines.delete(serial);
}

// ==================== 时间线记录器 ====================
//
// 跑测期间需要持续记录画面变化时间线（用来算页面加载耗时）。
// 但这个会话可能被设备端回收（内存不足时 scrcpy server 会被 OOM 杀掉、
// 或被 Midscene 自己的 scrcpy 抢占编码器），所以要能自动重建。

const timelineRecorders = new Map();

function startTimelineRecorder(serial, options = {}) {
  if (timelineRecorders.has(serial)) return timelineRecorders.get(serial);
  const entry = { unsub: null, closed: false, retryTimer: null };
  const attach = () => {
    if (entry.closed) return;
    entry.unsub = subscribeScrcpyH264(serial, options, {
      onData: () => {},
      onError: () => {},
      onClose: () => {
        entry.unsub = null;
        if (entry.closed) return;
        // 会话被关掉了，等一下重建（设备可能正在释放编码器）
        entry.retryTimer = setTimeout(attach, 2000);
      },
    });
  };
  attach();
  timelineRecorders.set(serial, entry);
  return entry;
}

function stopTimelineRecorder(serial) {
  const entry = timelineRecorders.get(serial);
  if (!entry) return;
  entry.closed = true;
  if (entry.retryTimer) clearTimeout(entry.retryTimer);
  try { entry.unsub?.(); } catch {}
  timelineRecorders.delete(serial);
}

/**
 * 重置某设备的所有流（会话 + 转码器）。
 *
 * 必要场景：跑测前会清理设备上残留的 scrcpy server（否则占住编码器），
 * 而那个清理会把我们自己的 scrcpy server 一起杀掉 —— 此时旧会话的 socket 还连着
 * 但永远收不到数据（表现为「会话存在、一帧不发」）。所以清理后必须重建。
 */
function resetDeviceStreams(serial) {
  const transcoder = jpegTranscoders.get(serial);
  if (transcoder) {
    try { transcoder.close(); } catch {}
    jpegTranscoders.delete(serial);
  }
  const session = activeScrcpySessions.get(serial);
  if (session) {
    // 主动收摊 → 不当作错误通知订阅方
    try { session.cleanup(true); } catch {}
    activeScrcpySessions.delete(serial);
  }
  resetFrameTimeline(serial);
}

function execAdbSimple(args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(adb.ADB_BIN, args, { timeout, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || (err && err.message) || '' });
    });
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function connectTcpWithRetry(port, maxWaitMs = 5000, isClosedFn = () => false) {
  const deadline = Date.now() + maxWaitMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (isClosedFn()) return reject(new Error('Session closed'));
      const sock = net.createConnection({ host: '127.0.0.1', port });
      let settled = false;

      const retryOrFail = () => {
        if (settled) return;
        settled = true;
        try { sock.destroy(); } catch {}
        if (isClosedFn()) return reject(new Error('Session closed'));
        if (Date.now() < deadline) {
          setTimeout(attempt, 60);
        } else {
          reject(new Error('Timed out waiting for scrcpy-server video socket'));
        }
      };

      sock.once('data', (firstChunk) => {
        if (settled) return;
        settled = true;
        resolve({ socket: sock, firstChunk });
      });
      sock.once('end', retryOrFail);
      sock.once('close', retryOrFail);
      sock.once('error', retryOrFail);
    };
    attempt();
  });
}

/**
 * Annex-B H.264 NAL Unit Framer:
 * Reassembles arbitrary TCP chunks into complete Annex-B NAL units / Access Units.
 * This prevents JMuxer's MSE SourceBuffer from ever receiving a chopped half-frame.
 *
 * 注意：Annex-B 的起始码有 **3 字节（00 00 01）** 和 **4 字节（00 00 00 01）** 两种。
 * 旧实现只认 4 字节，遇到 3 字节起始码会把整段数据丢掉 —— 表现是
 * 「热池会话存在但一帧都收不到」「转码器没有输出」。
 */
function createAnnexBFramer(onNalUnit) {
  let buf = Buffer.alloc(0);

  // 找到下一个起始码（兼容 3 / 4 字节）
  const findStartCode = (buffer, from = 0) => {
    for (let i = from; i + 3 <= buffer.length; i += 1) {
      if (buffer[i] !== 0 || buffer[i + 1] !== 0) continue;
      if (buffer[i + 2] === 1) return { index: i, size: 3 };
      if (i + 3 < buffer.length && buffer[i + 2] === 0 && buffer[i + 3] === 1) {
        return { index: i, size: 4 };
      }
    }
    return null;
  };

  return (chunk) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    // Safety cap to prevent unbounded memory growth on malformed streams
    if (buf.length > 4 * 1024 * 1024) {
      buf = buf.subarray(buf.length - 512 * 1024);
    }

    const first = findStartCode(buf, 0);
    if (!first) {
      // 保留尾部可能不完整的起始码，其余丢弃
      if (buf.length > 3) buf = buf.subarray(buf.length - 3);
      return;
    }
    if (first.index > 0) {
      buf = buf.subarray(first.index);
    }

    while (true) {
      const next = findStartCode(buf, 3);
      if (!next) break;
      const nal = buf.subarray(0, next.index);
      buf = buf.subarray(next.index);
      if (nal.length > next.size) {
        onNalUnit(Buffer.from(nal), nal[next.size] & 0x1f);
      }
    }
  };
}

/**
 * 清理设备上残留的 scrcpy server 进程。
 *
 * 为什么要清：scrcpy server 是用 app_process 跑在设备上的，
 * 杀掉 adb shell 不一定会带走设备端的进程。残留实例会占住屏幕编码器，
 * 表现为「会话建立成功但一帧都收不到」（实测设备上积累了 3 组残留）。
 * scrcpy 官方客户端启动时也会做同样的清理。
 */
async function killStaleScrcpyServers(serial) {
  // 注意用 `scrcpy[.]Server` 这种写法：pkill -f 会匹配进程自己的命令行，
  // 直接写 com.genymobile.scrcpy.Server 会把执行 pkill 的那个 shell 一起杀掉，
  // 导致后续 adb 命令（forward / app_process）异常。
  const res = await execAdbSimple(
    ['-s', serial, 'shell', "pkill -f 'com.genymobile.scrcpy[.]Server'"],
    5000
  );
  // pkill 没有匹配到进程时返回非 0，属于正常情况
  if (!res.ok && !/not found|No matching|Usage/i.test(String(res.stderr || ''))) {
    console.error('[scrcpy] 清理残留 scrcpy server 失败:', String(res.stderr || '').slice(0, 120));
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
}

function isScrcpyAvailable() {
  return fs.existsSync(resolveScrcpyBinary().file);
}

function cleanupAllScrcpy() {
  for (const [, entry] of activeScrcpySessions.entries()) {
    try { entry.cleanup(); } catch {}
  }
  activeScrcpySessions.clear();
  for (const [, entry] of jpegTranscoders.entries()) {
    try { entry.close(); } catch {}
  }
  jpegTranscoders.clear();
}

// ==================== 每设备常驻的 H.264 → JPEG 转码器 ====================
//
// 为什么要常驻：
//   1) /api/devices/:s/screenshot?fast=1 是 UI 的「快速底图」路径。
//      之前只在有人开着 MJPEG 流时才有缓存，否则会退化成 adb exec-out screencap，
//      在 Wi-Fi ADB 下实测 **1.4s/帧、2.7MB/帧**（慢 4 个数量级）。
//   2) MJPEG 流原来「每个客户端各起一个 ffmpeg」，多个预览窗口会重复解码。
//
// 现在改成：每设备一个转码器，喂 H.264 热池、持续产出 JPEG；
// /screenshot?fast=1 与所有 MJPEG 客户端都复用它。

const jpegTranscoders = new Map();

function ensureJpegTranscoder(serial, options = {}) {
  try {
    return ensureJpegTranscoderUnsafe(serial, options);
  } catch (error) {
    console.error('[scrcpy] JPEG 转码器启动失败:', error && error.message ? error.message : error);
    return null;
  }
}

function ensureJpegTranscoderUnsafe(serial, options = {}) {
  if (!isScrcpyAvailable()) return null;
  const maxSize = Math.max(480, Math.min(1600, Math.round(Number(options.maxSize) || 960)));
  const maxFps = Math.max(15, Math.min(60, Math.round(Number(options.maxFps) || 30)));
  const bitrate = Math.max(500000, Math.min(8000000, Math.round(Number(options.bitrate) || 2000000)));
  const key = `${maxSize}:${maxFps}:${bitrate}`;

  const existing = jpegTranscoders.get(serial);
  // 每台设备只保留一个转码器。
  // 之前按 key 匹配，参数不同（预热 960:30:2000000 vs MJPEG 960:24:3000000）
  // 就会销毁重建，导致预热白做、每次连接都要重新等首帧。
  //
  // ⚠ 必须丢掉重建的情况有三种：
  //   ① 已经失败过（比如设备的无线调试端口变了，推送 scrcpy-server 报
  //      device not found）—— 否则会一直复用那个废掉的实例，
  //      导致每次都走降级链路（慢 20 倍）。
  //   ② 会话已经关闭。
  //   ③ **僵尸实例**：会话早死了，但 closed / lastError 都没置位
  //      （scrcpy 进程被系统杀掉、adb transport 断了都不会置位）。
  //      这种情况下会一直复用它 → 不推送 jar、不产帧 → 画面只有第一帧然后就停。
  //      判据：已经建好会话（frameCount>0 或 session 建立过），
  //      但超过 ZOMBIE_MS 没有任何新帧。
  const isZombie =
    existing &&
    !existing.closed &&
    !existing.lastError &&
    existing.sessionStarted &&
    existing.lastJpegTs > 0 &&
    Date.now() - existing.lastJpegTs > ZOMBIE_MS;
  if (existing && !existing.closed && !existing.lastError && !isZombie) {
    existing.touch();
    return existing;
  }
  if (existing) {
    if (isZombie) {
      console.error(
        `[scrcpy] ${serial} 转码器已僵死（${Math.round((Date.now() - existing.lastJpegTs) / 1000)}s 无新帧），重建会话`
      );
    }
    try { existing.close(); } catch {}
    jpegTranscoders.delete(serial);
  }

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

  const entry = {
    key,
    serial,
    ff,
    closed: false,
    lastJpeg: null,
    lastJpegTs: 0,
    lastError: null,
    errorListeners: new Set(),
    frameCount: 0,
    // 会话是否已经启动过 —— 用于识别「僵尸」实例
    sessionStarted: false,
    listeners: new Set(),
    unsub: null,
    idleTimer: null,
    touch: () => {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
    },
    close: () => {
      if (entry.closed) return;
      entry.closed = true;
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      try { entry.unsub?.(); } catch {}
      try { ff.stdin.destroy(); } catch {}
      try { ff.kill('SIGKILL'); } catch {}
      if (jpegTranscoders.get(serial) === entry) jpegTranscoders.delete(serial);
    },
  };

  // 从 ffmpeg 输出里切出完整 JPEG（SOI ... EOI）
  let buf = Buffer.alloc(0);
  const SOI = Buffer.from([0xff, 0xd8]);
  const EOI = Buffer.from([0xff, 0xd9]);
  ff.stdout.on('data', (chunk) => {
    if (entry.closed) return;
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    if (buf.length > 8 * 1024 * 1024) {
      buf = Buffer.alloc(0);
      return;
    }
    let start = buf.indexOf(SOI);
    while (start !== -1) {
      const end = buf.indexOf(EOI, start + 2);
      if (end === -1) break;
      const frame = Buffer.from(buf.subarray(start, end + 2));
      buf = buf.subarray(end + 2);
      entry.lastJpeg = frame;
      entry.lastJpegTs = Date.now();
      entry.frameCount += 1;
      for (const listener of entry.listeners) {
        try { listener(frame, entry.lastJpegTs); } catch {}
      }
      start = buf.indexOf(SOI);
    }
  });
  ff.on('error', () => entry.close());
  ff.on('close', () => {
    if (!entry.closed) entry.close();
  });

  entry.unsub = subscribeScrcpyH264(serial, { maxSize, maxFps, bitrate }, {
    onData: (chunk) => {
      if (entry.closed || ff.stdin.destroyed) return;
      entry.sessionStarted = true;
      try { ff.stdin.write(chunk); } catch {}
    },
    // ⚠ 这里原来写的是空函数 —— scrcpy-server 启动失败（最典型的是
    // 「scrcpy-server 启动失败: Aborted」）时错误被**丢弃**，
    // 订阅方（MJPEG 流）永远等不到帧也不知情 → 画面一直黑着。
    // 必须把错误抛出去，调用方才能降级到别的取画方式。
    onError: (message) => {
      if (entry.closed) return;
      entry.lastError = message || 'scrcpy 启动失败';
      try { entry.close(); } catch {}
      for (const cb of entry.errorListeners) {
        try { cb(entry.lastError); } catch {}
      }
    },
    // ⚠ onClose 也不能是空实现。
    //   scrcpy 进程被系统杀掉 / adb transport 断掉时，会话会「安静地」结束 ——
    //   既没有 error 也没有帧。不置位的话这个坏实例会被一直复用
    //   → 不推送 jar、不产帧 → 画面停在第一帧（看起来就是「又黑屏了」）。
    onClose: () => {
      if (entry.closed) return;
      entry.lastError = entry.lastError || 'scrcpy 会话已断开';
      try { entry.close(); } catch {}
      for (const cb of entry.errorListeners) {
        try { cb(entry.lastError); } catch {}
      }
    },
  });

  jpegTranscoders.set(serial, entry);
  return entry;
}

/**
 * 取一张 JPEG：优先用已有的（毫秒级），没有就等转码器出第一帧。
 * 返回 { buffer, ts, waited } 或 null（调用方应回退到 adb 截图）。
 */
async function getFastJpeg(serial, options = {}) {
  const timeoutMs = Math.max(0, Number(options.timeoutMs) || 700);
  const maxAgeMs = Math.max(0, Number(options.maxAgeMs) || 60000);

  const cached = jpegTranscoders.get(serial);
  if (cached && !cached.closed && cached.lastJpeg && Date.now() - cached.lastJpegTs < maxAgeMs) {
    return { buffer: cached.lastJpeg, ts: cached.lastJpegTs, waited: false };
  }

  const entry = ensureJpegTranscoder(serial, options);
  if (!entry) return null;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (entry.lastJpeg) return { buffer: entry.lastJpeg, ts: entry.lastJpegTs, waited: true };
    if (entry.closed) return null;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return entry.lastJpeg ? { buffer: entry.lastJpeg, ts: entry.lastJpegTs, waited: true } : null;
}

/** 订阅转码器产出的每一帧（MJPEG 流用） */
function subscribeJpegFrames(serial, listener, options = {}) {
  const entry = ensureJpegTranscoder(serial, options);
  if (!entry) return () => {};
  entry.listeners.add(listener);
  // scrcpy 会话失败时要通知调用方（否则调用方只能一直等帧 → 黑屏）
  const onError = typeof options.onError === 'function' ? options.onError : null;
  if (onError) {
    entry.errorListeners.add(onError);
    if (entry.lastError) {
      // 订阅前就已经失败过了 —— 立刻告知
      try { onError(entry.lastError); } catch {}
    }
  }
  if (entry.lastJpeg) {
    try { listener(entry.lastJpeg, entry.lastJpegTs); } catch {}
  }
  entry.touch();
  return () => {
    entry.listeners.delete(listener);
    if (onError) entry.errorListeners.delete(onError);
    entry.touch();
  };
}

/** 停止某设备的转码器（设备下线 / 清理时用） */
function stopJpegTranscoder(serial) {
  const entry = jpegTranscoders.get(serial);
  if (!entry) return;
  try { entry.close(); } catch {}
  jpegTranscoders.delete(serial);
}

/**
 * Subscribe any consumer (WebSocket H.264 player OR FFmpeg MJPEG transcoder)
 * to a shared, warm-pooled scrcpy-server v3.1 Annex-B H.264 session.
 * Returns an unsubscribe() function.
 */
function subscribeScrcpyH264(serial, options = {}, callbacks = {}) {
  const sub = {
    onReady: callbacks.onReady || (() => {}),
    onData: callbacks.onData || (() => {}),
    onError: callbacks.onError || (() => {}),
    onClose: callbacks.onClose || (() => {}),
    isBackpressured: callbacks.isBackpressured || (() => false),
    closed: false,
    gotLiveFrame: false,
    kickTimer: null,
  };

  if (!isScrcpyAvailable()) {
    sub.closed = true;
    sub.onError('scrcpy-server binary not installed');
    sub.onClose();
    return () => {};
  }

  const maxSize = Math.max(480, Math.min(1600, Math.round(Number(options.maxSize) || 960)));
  const maxFps = Math.max(15, Math.min(60, Math.round(Number(options.maxFps) || 30)));
  const bitrate = Math.max(500000, Math.min(8000000, Math.round(Number(options.bitrate) || 2000000)));
  const forceFresh = Boolean(options.fresh);
  const sessionKey = `${maxSize}:${maxFps}:${bitrate}`;

  const detachFrom = (sess) => {
    if (sub.kickTimer) {
      clearTimeout(sub.kickTimer);
      sub.kickTimer = null;
    }
    sub.closed = true;
    sess.subscribers.delete(sub);
    if (sess.subscribers.size === 0 && !sess.closed) {
      sess.idleTimer = setTimeout(() => {
        if (sess.subscribers.size === 0) sess.cleanup(true);
      }, 15000);
    }
  };

  // 1. FAST PATH: 复用已有的 scrcpy 会话。
  //
  // 重要：**绝不销毁仍有订阅者的会话**。
  // 之前这里在「参数不一致 / 会话还没 ready / 还没有 IDR」时会 cleanup 掉旧会话，
  // 结果同设备上的其它订阅者（例如常驻 JPEG 转码器）直接断流，
  // 表现为 /screenshot?fast=1 还能用（缓存还在）但实时流完全不出帧。
  // scrcpy 一台设备只能起一个 server，所以后来的订阅者一律挂到已有会话上。
  const existing = activeScrcpySessions.get(serial);
  if (!forceFresh && existing && !existing.closed) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    existing.subscribers.add(sub);
    if (existing.ready) {
      sub.onReady({ ...existing.params, warm: true });
      if (existing.sps && existing.pps && existing.lastIdr) {
        sub.onData(Buffer.concat([existing.sps, existing.pps, existing.lastIdr]), true);
      }
      // If the phone screen is completely static and no 2nd frame arrives within 120ms,
      // resend initAu once so JMuxer (MSE) and FFmpeg immediately flush frame #1 without stalling.
      sub.kickTimer = setTimeout(() => {
        sub.kickTimer = null;
        if (!sub.closed && !sub.gotLiveFrame && !existing.closed && existing.sps && existing.pps && existing.lastIdr) {
          try {
            sub.onData(Buffer.concat([existing.sps, existing.pps, existing.lastIdr]), true);
          } catch {}
        }
      }, 120);
    }
    return () => detachFrom(existing);
  }

  if (existing) {
    // 主动重建 → 静默关闭旧会话
    try { existing.cleanup(true); } catch {}
    activeScrcpySessions.delete(serial);
  }

  let adbProc = null;
  let videoSocket = null;
  let localPort = null;

  const session = {
    key: sessionKey,
    params: { maxSize, maxFps, bitrate },
    closed: false,
    ready: false,
    subscribers: new Set([sub]),
    sps: null,
    pps: null,
    lastIdr: null,
    idleTimer: null,
    // 主动关闭标记：是我们自己收摊（重建/退订/超时），
    // 而不是「会话意外断掉」。主动关闭不应该报给订阅方当错误。
    intentional: false,
    cleanup: (intentional = false) => {
      if (session.closed) return;
      session.closed = true;
      session.intentional = intentional || session.intentional;
      if (session.idleTimer) {
        clearTimeout(session.idleTimer);
        session.idleTimer = null;
      }
      if (videoSocket) {
        try { videoSocket.destroy(); } catch {}
        videoSocket = null;
      }
      if (adbProc) {
        try { adbProc.kill('SIGKILL'); } catch {}
        adbProc = null;
      }
      if (localPort) {
        const p = localPort;
        localPort = null;
        execAdbSimple(['-s', serial, 'forward', '--remove', `tcp:${p}`], 3000).catch(() => {});
      }
      if (activeScrcpySessions.get(serial) === session) {
        activeScrcpySessions.delete(serial);
      }
      for (const s of session.subscribers) {
        if (s.kickTimer) {
          clearTimeout(s.kickTimer);
          s.kickTimer = null;
        }
        s.closed = true;
        // 主动关闭 → 静默通知（不算错误）；意外断开 → 通知 onClose 让上层降级
        if (!session.intentional) {
          try { s.onClose(); } catch {}
        }
      }
      session.subscribers.clear();
    },
  };

  activeScrcpySessions.set(serial, session);

  (async () => {
    try {
      const scrcpyBin = resolveScrcpyBinary();
      // 0. Ensure phone screen is awake
      execAdbSimple(['-s', serial, 'shell', 'input', 'keyevent', '224'], 2500).catch(() => {});

      // 0. 清掉设备上残留的 scrcpy server（否则会占住编码器，导致本会话收不到任何帧）
      await killStaleScrcpyServers(serial);
      if (session.closed) return;

      // 1. Push scrcpy-server jar once per device serial + version
      const pushKey = `${serial}@${scrcpyBin.version}`;
      if (!pushedSerials.has(pushKey) || forceFresh) {
        const pushRes = await execAdbSimple(['-s', serial, 'push', scrcpyBin.file, SCRCPY_JAR_REMOTE], 8000);
        if (session.closed) return;
        if (!pushRes.ok) {
          throw new Error(`推送 scrcpy-server 失败: ${pushRes.stderr}`);
        }
        pushedSerials.add(pushKey);
      }

      // 2. Launch scrcpy-server with automatic 2-attempt retry (handles transient Android 15/MagicOS app_process aborts)
      let connected = null;
      let lastLaunchErr = '';
      for (let attempt = 1; attempt <= 2 && !session.closed; attempt++) {
        if (localPort) {
          await execAdbSimple(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], 2000).catch(() => {});
          localPort = null;
        }
        localPort = await getFreePort();
        if (session.closed) return;

        const scidHex = crypto.randomBytes(4).toString('hex').replace(/^./, '1');
        const socketName = `scrcpy_${scidHex}`;
        const fwdRes = await execAdbSimple(
          ['-s', serial, 'forward', `tcp:${localPort}`, `localabstract:${socketName}`],
          5000
        );
        if (session.closed) return;
        if (!fwdRes.ok) {
          lastLaunchErr = `ADB 端口转发失败: ${fwdRes.stderr}`;
          continue;
        }

        const serverCmd = [
          `CLASSPATH=${SCRCPY_JAR_REMOTE}`,
          'app_process',
          '/',
          'com.genymobile.scrcpy.Server',
          scrcpyBin.version,
          `scid=${scidHex}`,
          'log_level=error',
          'video=true',
          'audio=false',
          'control=false',
          'stay_awake=true',
          'tunnel_forward=true',
          'raw_stream=true',
          'video_codec=h264',
          `max_size=${maxSize}`,
          `video_bit_rate=${bitrate}`,
          `max_fps=${maxFps}`,
          'send_frame_meta=false',
          'send_device_meta=false',
          'send_codec_meta=false',
          'send_dummy_byte=false',
          'video_codec_options=profile=1,max-bframes=0,i-frame-interval=1,repeat-previous-frame-after:long=100000',
        ].join(' ');

        let attemptExited = false;
        let stderrBuf = '';
        adbProc = spawn(adb.ADB_BIN, ['-s', serial, 'shell', serverCmd]);
        adbProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });
        adbProc.stdout.on('data', (d) => { stderrBuf += d.toString(); });
        adbProc.on('close', () => {
          attemptExited = true;
        });

        try {
          connected = await connectTcpWithRetry(localPort, 4000, () => session.closed || attemptExited);
          break;
        } catch (e) {
          lastLaunchErr = stderrBuf.trim() || e.message;
          try { adbProc?.kill('SIGKILL'); } catch {}
          adbProc = null;
          if (attempt < 2 && !session.closed) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      }

      if (session.closed) {
        if (connected?.socket) try { connected.socket.destroy(); } catch {}
        return;
      }
      if (!connected) {
        pushedSerials.delete(pushKey);
        throw new Error(`scrcpy-server 启动失败: ${lastLaunchErr.slice(0, 160)}`);
      }

      const { socket, firstChunk } = connected;
      videoSocket = socket;
      session.ready = true;

      const broadcast = (payload, isCritical) => {
        if (session.closed) return;
        recordFrameEvent(serial, payload.length);
        for (const s of session.subscribers) {
          if (s.closed) continue;
          s.gotLiveFrame = true;
          if (!isCritical && s.isBackpressured()) continue;
          try {
            s.onData(payload, isCritical);
          } catch {}
        }
      };

      let emittedFrameCount = 0;
      let coldKickTimer = null;

      const feedFramer = createAnnexBFramer((nal, nalType) => {
        if (nalType === 7) {
          session.sps = nal;
          return;
        }
        if (nalType === 8) {
          session.pps = nal;
          return;
        }
        if (nalType === 5) {
          session.lastIdr = nal;
          const parts = [];
          if (session.sps) parts.push(session.sps);
          if (session.pps) parts.push(session.pps);
          parts.push(nal);
          const initAu = Buffer.concat(parts);
          emittedFrameCount++;
          broadcast(initAu, true);
          // On static screens, some Android encoders emit only 1 IDR and then go silent.
          // Resend initAu once at 120ms if no 2nd frame arrives so JMuxer & FFmpeg flush immediately.
          if (emittedFrameCount === 1 && !coldKickTimer) {
            coldKickTimer = setTimeout(() => {
              coldKickTimer = null;
              if (!session.closed && emittedFrameCount === 1 && session.sps && session.pps && session.lastIdr) {
                broadcast(Buffer.concat([session.sps, session.pps, session.lastIdr]), true);
              }
            }, 120);
          }
          return;
        }
        if (nalType === 1) {
          emittedFrameCount++;
          broadcast(nal, false);
        }
      });

      for (const s of session.subscribers) {
        if (!s.closed) {
          try { s.onReady({ maxSize, maxFps, bitrate, warm: false }); } catch {}
        }
      }

      feedFramer(firstChunk);
      videoSocket.on('data', feedFramer);
      videoSocket.on('close', () => session.cleanup());
      videoSocket.on('error', () => session.cleanup());
    } catch (err) {
      for (const s of session.subscribers) {
        if (!s.closed) {
          try { s.onError(err.message || 'scrcpy 启动失败'); } catch {}
        }
      }
      session.cleanup();
    }
  })();

  return () => detachFrom(session);
}

async function attachScrcpyWebSocket(ws, serial, options = {}) {
  const unsubscribe = subscribeScrcpyH264(serial, options, {
    onReady: (info) => {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ready', ...info }));
        } catch {}
      }
    },
    onData: (payload) => {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(payload, { binary: true });
        } catch {}
      }
    },
    onError: (message) => {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'error', message }));
        } catch {}
      }
    },
    onClose: () => {
      try {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close();
        }
      } catch {}
    },
    isBackpressured: () => ws.bufferedAmount > 1024 * 1024,
  });

  ws.on('close', unsubscribe);
  ws.on('error', unsubscribe);
}

module.exports = {
  isScrcpyAvailable,
  subscribeScrcpyH264,
  attachScrcpyWebSocket,
  cleanupAllScrcpy,
  ensureJpegTranscoder,
  getFastJpeg,
  subscribeJpegFrames,
  stopJpegTranscoder,
  getFrameTimeline,
  resetFrameTimeline,
  resetDeviceStreams,
  startTimelineRecorder,
  stopTimelineRecorder,
};
