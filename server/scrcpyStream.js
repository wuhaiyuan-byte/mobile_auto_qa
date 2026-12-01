const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const adb = require('./adb');

const SCRCPY_VERSION = '2.7';
const SCRCPY_JAR_LOCAL = path.join(__dirname, '..', '.runtime', `scrcpy-server-v${SCRCPY_VERSION}`);
const SCRCPY_JAR_REMOTE = '/data/local/tmp/scrcpy-server.jar';

const activeScrcpySessions = new Map(); // serial -> { cleanup: () => void }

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
      if (isClosedFn()) return reject(new Error('Client disconnected'));
      const sock = net.createConnection({ host: '127.0.0.1', port });
      let settled = false;

      const retryOrFail = () => {
        if (settled) return;
        settled = true;
        try { sock.destroy(); } catch {}
        if (isClosedFn()) return reject(new Error('Client disconnected'));
        if (Date.now() < deadline) {
          setTimeout(attempt, 140);
        } else {
          reject(new Error('Timed out waiting for scrcpy-server video socket'));
        }
      };

      // Wait until first real data chunk arrives so we know scrcpy-server actually accepted the socket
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

  // HARD SINGLETON per device serial
  const prev = activeScrcpySessions.get(serial);
  if (prev) {
    try { prev.cleanup(); } catch {}
    activeScrcpySessions.delete(serial);
  }

  let closed = false;
  let adbProc = null;
  let videoSocket = null;
  let localPort = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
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
    if (activeScrcpySessions.get(serial)?.cleanup === cleanup) {
      activeScrcpySessions.delete(serial);
    }
    try {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
        ws.close();
      }
    } catch {}
  };

  activeScrcpySessions.set(serial, { cleanup });
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    // 1. Push scrcpy-server jar to phone /data/local/tmp/
    const pushRes = await execAdbSimple(['-s', serial, 'push', SCRCPY_JAR_LOCAL, SCRCPY_JAR_REMOTE], 8000);
    if (closed) return;
    if (!pushRes.ok) {
      throw new Error(`推送 scrcpy-server 失败: ${pushRes.stderr}`);
    }

    // 2. Allocate ephemeral local port and forward to abstract scrcpy socket
    localPort = await getFreePort();
    if (closed) return;
    const scidHex = crypto.randomBytes(4).toString('hex').replace(/^./, '1'); // 8-char positive 31-bit hex
    const socketName = `scrcpy_${scidHex}`;

    const fwdRes = await execAdbSimple(
      ['-s', serial, 'forward', `tcp:${localPort}`, `localabstract:${socketName}`],
      5000
    );
    if (closed) return;
    if (!fwdRes.ok) {
      throw new Error(`ADB 端口转发失败: ${fwdRes.stderr}`);
    }

    // 3. Launch scrcpy-server on device with raw Annex-B H.264 stream (zero custom framing)
    const maxSize = Math.max(480, Math.min(1600, Math.round(Number(options.maxSize) || 960)));
    const maxFps = Math.max(15, Math.min(60, Math.round(Number(options.maxFps) || 30)));
    const bitrate = Math.max(500000, Math.min(8000000, Math.round(Number(options.bitrate) || 2000000)));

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
      'video_codec_options=i-frame-interval=1',
    ].join(' ');

    adbProc = spawn(adb.ADB_BIN, ['-s', serial, 'shell', serverCmd]);
    let stderrBuf = '';
    adbProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });
    adbProc.stdout.on('data', (d) => { stderrBuf += d.toString(); });
    adbProc.on('close', () => {
      if (!closed && !videoSocket) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: `scrcpy-server 退出: ${stderrBuf.slice(0, 160)}` }));
        } catch {}
        cleanup();
      }
    });

    // 4. Connect to forwarded TCP port and pipe raw H.264 straight to browser WebSocket!
    const { socket, firstChunk } = await connectTcpWithRetry(localPort, 5000, () => closed);
    if (closed) {
      try { socket.destroy(); } catch {}
      return;
    }
    videoSocket = socket;

    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'ready', maxSize, maxFps, bitrate }));
      ws.send(firstChunk, { binary: true });
    }

    videoSocket.on('data', (chunk) => {
      if (closed || ws.readyState !== ws.OPEN) return;
      // Backpressure guard: skip non-critical overflow if browser socket falls behind
      if (ws.bufferedAmount > 512 * 1024) return;
      try {
        ws.send(chunk, { binary: true });
      } catch {
        cleanup();
      }
    });

    videoSocket.on('close', cleanup);
    videoSocket.on('error', cleanup);
  } catch (err) {
    if (!closed && ws.readyState === ws.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: err.message || 'scrcpy 启动失败' }));
      } catch {}
    }
    cleanup();
  }
}

module.exports = {
  isScrcpyAvailable,
  attachScrcpyWebSocket,
  cleanupAllScrcpy,
};
