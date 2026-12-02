const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const adb = require('./adb');

const SCRCPY_VERSION = '2.7';
const SCRCPY_JAR_LOCAL = path.join(__dirname, '..', '.runtime', `scrcpy-server-v${SCRCPY_VERSION}`);
const SCRCPY_JAR_REMOTE = '/data/local/tmp/scrcpy-server.jar';

// Cache devices that already have scrcpy-server.jar pushed to avoid redundant Wi-Fi uploads
const pushedSerials = new Set();

// Warm session pool: 1 active scrcpy-server per device serial, kept warm for 15s on tab switch
// serial -> { key, clients: Set<ws>, configChunks: Buffer[], lastKeyFrame: Buffer | null, idleTimer, cleanup, ready }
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

function connectTcpWithRetry(port, maxWaitMs = 4500, isClosedFn = () => false) {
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

// Inspect Annex-B H.264 NAL type in chunk to cache SPS(7)/PPS(8) and IDR(5) for instant warm reconnects
function inspectH264Chunk(chunk) {
  let hasConfig = false;
  let hasIdr = false;
  for (let i = 0; i < chunk.length - 4; i++) {
    if (
      chunk[i] === 0 &&
      chunk[i + 1] === 0 &&
      ((chunk[i + 2] === 1 && i + 3 < chunk.length) ||
        (chunk[i + 2] === 0 && chunk[i + 3] === 1 && i + 4 < chunk.length))
    ) {
      const nalByte = chunk[i + 2] === 1 ? chunk[i + 3] : chunk[i + 4];
      const nalType = nalByte & 0x1f;
      if (nalType === 7 || nalType === 8) hasConfig = true;
      if (nalType === 5) hasIdr = true;
    }
  }
  return { hasConfig, hasIdr };
}

function isScrcpyAvailable() {
  return fs.existsSync(SCRCPY_JAR_LOCAL);
}

function cleanupAllScrcpy() {
  for (const [, entry] of activeScrcpySessions.entries()) {
    try { entry.cleanup(); } catch {}
  }
  activeScrcpySessions.clear();
}

async function attachScrcpyWebSocket(ws, serial, options = {}) {
  if (!isScrcpyAvailable()) {
    ws.send(JSON.stringify({ type: 'error', message: 'scrcpy-server binary not installed' }));
    ws.close();
    return;
  }

  const maxSize = Math.max(480, Math.min(1600, Math.round(Number(options.maxSize) || 960)));
  const maxFps = Math.max(15, Math.min(60, Math.round(Number(options.maxFps) || 30)));
  const bitrate = Math.max(500000, Math.min(8000000, Math.round(Number(options.bitrate) || 2000000)));
  const sessionKey = `${maxSize}:${maxFps}:${bitrate}`;

  // 1. FAST PATH: Reuse warm scrcpy-server session if same device & settings (<50ms instant startup!)
  const existing = activeScrcpySessions.get(serial);
  if (existing && existing.key === sessionKey && !existing.closed) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    existing.clients.add(ws);
    if (existing.ready && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'ready', maxSize, maxFps, bitrate, warm: true }));
      if (existing.configChunk) ws.send(existing.configChunk, { binary: true });
      if (existing.lastKeyFrame && existing.lastKeyFrame !== existing.configChunk) {
        ws.send(existing.lastKeyFrame, { binary: true });
      }
    }
    const detach = () => {
      existing.clients.delete(ws);
      if (existing.clients.size === 0 && !existing.closed) {
        existing.idleTimer = setTimeout(() => {
          if (existing.clients.size === 0) existing.cleanup();
        }, 15000);
      }
    };
    ws.on('close', detach);
    ws.on('error', detach);
    return;
  }

  // Different settings -> tear down old session first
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
    clients: new Set([ws]),
    configChunk: null,
    lastKeyFrame: null,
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
      for (const client of session.clients) {
        try {
          if (client.readyState === client.OPEN || client.readyState === client.CONNECTING) {
            client.close();
          }
        } catch {}
      }
      session.clients.clear();
    },
  };

  activeScrcpySessions.set(serial, session);

  const detachInitial = () => {
    session.clients.delete(ws);
    if (session.clients.size === 0 && !session.closed) {
      // Keep warm for 15s so switching between Devices <-> Test Studio is instantaneous
      session.idleTimer = setTimeout(() => {
        if (session.clients.size === 0) session.cleanup();
      }, 15000);
    }
  };
  ws.on('close', detachInitial);
  ws.on('error', detachInitial);

  try {
    // 1. Push scrcpy-server jar only once per device serial
    if (!pushedSerials.has(serial)) {
      const pushRes = await execAdbSimple(['-s', serial, 'push', SCRCPY_JAR_LOCAL, SCRCPY_JAR_REMOTE], 8000);
      if (session.closed) return;
      if (!pushRes.ok) {
        throw new Error(`推送 scrcpy-server 失败: ${pushRes.stderr}`);
      }
      pushedSerials.add(serial);
    }

    // 2. Allocate ephemeral port and forward to abstract scrcpy socket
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
      pushedSerials.delete(serial);
      throw new Error(`ADB 端口转发失败: ${fwdRes.stderr}`);
    }

    // 3. Launch scrcpy-server with repeat-previous-frame-after=100000 (100ms) so static screens render INSTANTLY in JMuxer!
    const serverCmd = [
      `CLASSPATH=${SCRCPY_JAR_REMOTE}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      SCRCPY_VERSION,
      `scid=${scidHex}`,
      'log_level=error',
      'video=true',
      'audio=false',
      'control=false',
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
      'video_codec_options=i-frame-interval=1,repeat-previous-frame-after=100000',
    ].join(' ');

    adbProc = spawn(adb.ADB_BIN, ['-s', serial, 'shell', serverCmd]);
    let stderrBuf = '';
    adbProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });
    adbProc.stdout.on('data', (d) => { stderrBuf += d.toString(); });
    adbProc.on('close', () => {
      if (!session.closed && !videoSocket) {
        pushedSerials.delete(serial);
        for (const client of session.clients) {
          try {
            if (client.readyState === client.OPEN) {
              client.send(JSON.stringify({ type: 'error', message: `scrcpy-server 退出: ${stderrBuf.slice(0, 160)}` }));
            }
          } catch {}
        }
        session.cleanup();
      }
    });

    // 4. Connect to forwarded TCP port (fast 60ms retry) and broadcast raw H.264 to all attached clients
    const { socket, firstChunk } = await connectTcpWithRetry(localPort, 5000, () => session.closed);
    if (session.closed) {
      try { socket.destroy(); } catch {}
      return;
    }
    videoSocket = socket;
    session.ready = true;

    const handleChunk = (chunk) => {
      if (session.closed) return;
      const { hasConfig, hasIdr } = inspectH264Chunk(chunk);
      if (hasConfig) session.configChunk = chunk;
      if (hasIdr) session.lastKeyFrame = chunk;

      for (const client of session.clients) {
        if (client.readyState !== client.OPEN) continue;
        if (client.bufferedAmount > 512 * 1024) continue;
        try {
          client.send(chunk, { binary: true });
        } catch {}
      }
    };

    for (const client of session.clients) {
      if (client.readyState === client.OPEN) {
        try {
          client.send(JSON.stringify({ type: 'ready', maxSize, maxFps, bitrate, warm: false }));
        } catch {}
      }
    }
    handleChunk(firstChunk);

    videoSocket.on('data', handleChunk);
    videoSocket.on('close', () => session.cleanup());
    videoSocket.on('error', () => session.cleanup());
  } catch (err) {
    pushedSerials.delete(serial);
    for (const client of session.clients) {
      if (client.readyState === client.OPEN) {
        try {
          client.send(JSON.stringify({ type: 'error', message: err.message || 'scrcpy 启动失败' }));
        } catch {}
      }
    }
    session.cleanup();
  }
}

module.exports = {
  isScrcpyAvailable,
  attachScrcpyWebSocket,
  cleanupAllScrcpy,
};
