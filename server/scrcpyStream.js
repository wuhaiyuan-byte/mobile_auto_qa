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

const SCRCPY_JAR_REMOTE = '/data/local/tmp/scrcpy-server.jar';

const pushedSerials = new Set();
const activeScrcpySessions = new Map();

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
 * Reassembles arbitrary TCP chunks into 100% complete Annex-B NAL units / Access Units
 * (each emitted Buffer starts with 00 00 00 01 and ends cleanly at the next start code).
 * This prevents JMuxer's MSE SourceBuffer from ever receiving a chopped half-frame.
 */
function createAnnexBFramer(onNalUnit) {
  let buf = Buffer.alloc(0);
  const START4 = Buffer.from([0x00, 0x00, 0x00, 0x01]);

  return (chunk) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    // Safety cap to prevent unbounded memory growth on malformed streams
    if (buf.length > 4 * 1024 * 1024) {
      buf = buf.subarray(buf.length - 512 * 1024);
    }

    let first = buf.indexOf(START4);
    if (first === -1) return;
    if (first > 0) {
      buf = buf.subarray(first);
      first = 0;
    }

    while (true) {
      const next = buf.indexOf(START4, 4);
      if (next === -1) break;
      const nal = buf.subarray(0, next);
      buf = buf.subarray(next);
      if (nal.length > 4) {
        const nalType = nal[4] & 0x1f;
        onNalUnit(Buffer.from(nal), nalType);
      }
    }
  };
}

function isScrcpyAvailable() {
  return fs.existsSync(resolveScrcpyBinary().file);
}

function cleanupAllScrcpy() {
  for (const [, entry] of activeScrcpySessions.entries()) {
    try { entry.cleanup(); } catch {}
  }
  activeScrcpySessions.clear();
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
        if (sess.subscribers.size === 0) sess.cleanup();
      }, 15000);
    }
  };

  // 1. FAST PATH: Reuse warm scrcpy-server with complete SPS + PPS + complete IDR Access Unit
  const existing = activeScrcpySessions.get(serial);
  if (
    !forceFresh &&
    existing &&
    existing.key === sessionKey &&
    !existing.closed &&
    existing.ready &&
    existing.sps &&
    existing.pps &&
    existing.lastIdr
  ) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    existing.subscribers.add(sub);
    sub.onReady({ maxSize, maxFps, bitrate, warm: true });
    const initAu = Buffer.concat([existing.sps, existing.pps, existing.lastIdr]);
    sub.onData(initAu, true);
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
    return () => detachFrom(existing);
  }

  if (existing) {
    try { existing.cleanup(); } catch {}
    activeScrcpySessions.delete(serial);
  }

  let adbProc = null;
  let videoSocket = null;
  let localPort = null;

  const session = {
    key: sessionKey,
    closed: false,
    ready: false,
    subscribers: new Set([sub]),
    sps: null,
    pps: null,
    lastIdr: null,
    idleTimer: null,
    cleanup: () => {
      if (session.closed) return;
      session.closed = true;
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
        try { s.onClose(); } catch {}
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
};
