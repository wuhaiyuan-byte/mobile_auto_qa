/**
 * PNG → 缩放 JPEG 转码（给 iOS 预览的兜底路径用）。
 *
 * 为什么需要：WDA 的 /screenshot 返回的是**全分辨率 PNG**
 * （iPhone XS Max = 1242×2688 ≈ 3.2MB，单帧 0.8 秒）。
 * 这个路径只在 9100（MJPEG）连不通时才走，但一旦走到浏览器就卡 ——
 * 每帧要解一张 3.2MB 的 PNG。缩成 480px 的 JPEG 后只有 73KB。
 *
 * 为什么是「每帧一次 ffmpeg」而不是常驻进程：
 * PNG 的 image2pipe 解复用器**必须等 stdin 关闭（EOF）才知道一帧结束**
 * （实测：常驻进程喂完 PNG 不关 stdin，ffmpeg 8 秒都不吐数据）。
 * 而 Android 那条 H.264 链路可以常驻，是因为 H.264 是自帧同步的。
 * 所以这里一次性起进程：实测 366ms/帧，而拉 PNG 本身就要 800ms，
 * 总体仍在 1.2s 以内，但体积降了 44 倍。
 */
const { spawn } = require('child_process');

/**
 * 把一张 PNG 缩放成 JPEG。
 *
 * @param {Buffer} png 原始 PNG
 * @param {number} targetWidth 目标宽度（像素），高度按比例
 * @param {number} quality JPEG 质量（1-31，越小越清晰）
 * @returns {Promise<Buffer|null>} 缩放后的 JPEG；失败返回 null
 */
function scalePngToJpeg(png, targetWidth = 480, quality = 6) {
  return new Promise((resolve) => {
    if (!png || !png.length) {
      resolve(null);
      return;
    }
    const width = Math.max(160, Math.min(1600, Math.round(Number(targetWidth) || 480)));
    const q = Math.max(2, Math.min(20, Math.round(Number(quality) || 6)));

    let ff;
    try {
      ff = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel', 'error',
        '-probesize', '32768',
        '-analyzeduration', '0',
        '-f', 'image2pipe',
        '-i', 'pipe:0',
        '-vf', `scale=${width}:-2`,
        '-fps_mode', 'passthrough',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-q:v', String(q),
        'pipe:1',
      ]);
    } catch {
      resolve(null);
      return;
    }

    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('error', () => finish(null));
    ff.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        finish(null);
        return;
      }
      finish(Buffer.concat(chunks));
    });

    // 超时兜底（ffmpeg 卡住时不拖死整条流）
    const timer = setTimeout(() => {
      try { ff.kill('SIGKILL'); } catch {}
      finish(null);
    }, 5000);

    ff.on('close', () => clearTimeout(timer));

    try {
      // 必须关掉 stdin —— PNG 解复用器要 EOF 才知道帧结束
      ff.stdin.end(png);
    } catch {
      try { ff.kill('SIGKILL'); } catch {}
      finish(null);
    }
  });
}

module.exports = { scalePngToJpeg };
