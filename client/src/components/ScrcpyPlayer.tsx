import React, { useEffect, useRef, useState } from 'react';
import JMuxer from 'jmuxer';
import { RefreshCw } from 'lucide-react';

interface ScrcpyPlayerProps {
  serial: string;
  maxSize: number;
  fps: number;
  bitrate: number;
  screenWidth: number;
  screenHeight: number;
  reconnectKey: number;
  onTap: (x: number, y: number) => void;
  onSwipe: (x1: number, y1: number, x2: number, y2: number) => void;
  onFallback: (reason: string) => void;
}

export const ScrcpyPlayer: React.FC<ScrcpyPlayerProps> = ({
  serial,
  maxSize,
  fps,
  bitrate,
  screenWidth,
  screenHeight,
  reconnectKey,
  onTap,
  onSwipe,
  onFallback,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);

  // `hasRenderedFrame` becomes true ONLY when <video> actually decodes real pixels (videoWidth > 0).
  // Until then, we show an instant screenshot underlay so the user NEVER stares at a black screen!
  const [hasRenderedFrame, setHasRenderedFrame] = useState(false);
  const [bytesSec, setBytesSec] = useState(0);
  const [internalRetry, setInternalRetry] = useState(0);
  const [forceFresh, setForceFresh] = useState(false);
  const [statusLabel, setStatusLabel] = useState('正在唤醒并连接实时流...');
  const [underlayNonce, setUnderlayNonce] = useState(Date.now());

  useEffect(() => {
    setInternalRetry(0);
    setForceFresh(false);
    setUnderlayNonce(Date.now());
  }, [serial, reconnectKey]);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (typeof window === 'undefined' || !('MediaSource' in window)) {
      onFallback('当前浏览器不支持 MSE 硬件解码，已自动切回 MJPEG 模式');
      return;
    }

    let destroyed = false;
    let ws: WebSocket | null = null;
    let jmuxer: any = null;
    let jmuxerReady = false;
    const preReadyQueue: Uint8Array[] = [];
    let bytesAccum = 0;
    let decoded = false;

    setHasRenderedFrame(false);
    setStatusLabel(forceFresh ? '正在重置解码器并重新拉流...' : '正在建立 scrcpy 实时流...');

    const onVideoDecoded = () => {
      if (destroyed) return;
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0 && videoEl.readyState >= 2) {
        decoded = true;
        setHasRenderedFrame(true);
      }
    };
    videoEl.addEventListener('playing', onVideoDecoded);
    videoEl.addEventListener('timeupdate', onVideoDecoded);
    videoEl.addEventListener('loadeddata', onVideoDecoded);

    const flushPreReady = () => {
      if (destroyed || !jmuxer) return;
      jmuxerReady = true;
      while (preReadyQueue.length > 0) {
        const chunk = preReadyQueue.shift();
        if (chunk) {
          try { jmuxer.feed({ video: chunk }); } catch {}
        }
      }
      if (videoEl.paused) videoEl.play().catch(() => {});
    };

    try {
      jmuxer = new JMuxer({
        node: videoEl,
        mode: 'video',
        flushingTime: 30,
        maxDelay: 120,
        clearBuffer: true,
        fps: fps || 30,
        debug: false,
        onReady: () => {
          flushPreReady();
        },
        onError: () => {
          // Self-heal MSE SourceBuffer errors without killing the whole stream
          try { jmuxer?.reset(); } catch {}
        },
      } as any);
    } catch {
      onFallback('视频解码器初始化失败，已自动切回 MJPEG 模式');
      return;
    }

    // Safety net: if MediaSource opened before onReady listener or silently, flush queue after 180ms
    const readySafetyTimer = setTimeout(() => {
      if (!destroyed && !jmuxerReady) flushPreReady();
    }, 180);

    // Jump straight back to live edge when returning from another browser tab
    const onVisibilityChange = () => {
      if (destroyed || document.visibilityState !== 'visible') return;
      if (videoEl.buffered.length > 0) {
        const end = videoEl.buffered.end(videoEl.buffered.length - 1);
        try {
          videoEl.currentTime = Math.max(0, end - 0.03);
        } catch {}
      }
      videoEl.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/scrcpy/${encodeURIComponent(serial)}?maxSize=${maxSize}&fps=${fps}&bitrate=${bitrate}${forceFresh ? '&fresh=1' : ''}`;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    // Anti-black-screen watchdog: allow 8s for Wi-Fi cold-start before auto-healing
    const watchdogTimer = setTimeout(() => {
      if (destroyed || decoded) return;
      if (videoEl.videoWidth > 0) {
        decoded = true;
        setHasRenderedFrame(true);
        return;
      }
      if (internalRetry < 1) {
        setForceFresh(true);
        setInternalRetry((n) => n + 1);
      } else {
        onFallback('H.264 画面长时间未出帧，已自动切换至 MJPEG 保障画面显示');
      }
    }, 8000);

    // Live-edge chase + keep playing
    const liveCatchupTimer = setInterval(() => {
      if (!videoEl) return;
      if (!decoded && videoEl.videoWidth > 0) {
        decoded = true;
        setHasRenderedFrame(true);
      }
      if (videoEl.buffered.length > 0) {
        const end = videoEl.buffered.end(videoEl.buffered.length - 1);
        if (end - videoEl.currentTime > 0.35) {
          try {
            videoEl.currentTime = Math.max(0, end - 0.05);
          } catch {}
        }
      }
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }, 500);

    const bitrateTimer = setInterval(() => {
      setBytesSec(bytesAccum);
      bytesAccum = 0;
    }, 1000);

    ws.onmessage = (ev) => {
      if (destroyed) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ready') {
            setStatusLabel('已连通，等待首帧渲染...');
            videoEl.play().catch(() => {});
          } else if (msg.type === 'error') {
            onFallback(msg.message || 'scrcpy 启动失败，已自动降级为 MJPEG');
          }
        } catch {}
        return;
      }

      if (ev.data instanceof ArrayBuffer) {
        bytesAccum += ev.data.byteLength;
        const unit = new Uint8Array(ev.data);
        if (!jmuxerReady) {
          // Buffer warm SPS+PPS+IDR chunks until MediaSource fires sourceopen (onReady)
          if (preReadyQueue.length < 30) preReadyQueue.push(unit);
          return;
        }
        try {
          jmuxer.feed({ video: unit });
          if (videoEl.paused) videoEl.play().catch(() => {});
        } catch {}
      }
    };

    ws.onclose = () => {
      if (!destroyed && !decoded && internalRetry < 1) {
        setForceFresh(true);
        setInternalRetry((n) => n + 1);
      }
    };

    ws.onerror = () => {
      if (destroyed) return;
      if (internalRetry < 1) {
        setForceFresh(true);
        setInternalRetry((n) => n + 1);
      } else {
        onFallback('WebSocket 极速流连接失败，已自动切回 MJPEG 模式');
      }
    };

    return () => {
      destroyed = true;
      clearTimeout(readySafetyTimer);
      clearTimeout(watchdogTimer);
      clearInterval(liveCatchupTimer);
      clearInterval(bitrateTimer);
      videoEl.removeEventListener('playing', onVideoDecoded);
      videoEl.removeEventListener('timeupdate', onVideoDecoded);
      videoEl.removeEventListener('loadeddata', onVideoDecoded);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      try { ws?.close(); } catch {}
      try { jmuxer?.destroy(); } catch {}
    };
  }, [serial, maxSize, fps, bitrate, reconnectKey, internalRetry, forceFresh]);

  const mapPointer = (e: React.MouseEvent<HTMLVideoElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(rx * screenWidth),
      y: Math.round(ry * screenHeight),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLVideoElement>) => {
    const pt = mapPointer(e);
    dragStartRef.current = { x: pt.x, y: pt.y, clientX: e.clientX, clientY: e.clientY };
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLVideoElement>) => {
    if (!dragStartRef.current) return;
    const start = dragStartRef.current;
    dragStartRef.current = null;
    const end = mapPointer(e);
    const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);
    if (dist > 14) {
      onSwipe(start.x, start.y, end.x, end.y);
    } else {
      onTap(end.x, end.y);
    }
  };

  return (
    <div className="relative w-full h-full bg-zinc-950 flex items-center justify-center overflow-hidden">
      {/* Instant real screenshot underlay: guarantees ZERO black screen while H.264 initializes */}
      {!hasRenderedFrame && (
        <img
          src={`/api/devices/${encodeURIComponent(serial)}/screenshot?fast=1&t=${underlayNonce}`}
          alt=""
          className="absolute inset-0 w-full h-full object-contain opacity-95 pointer-events-none select-none"
        />
      )}

      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        className={`relative z-10 w-full h-full object-contain block cursor-crosshair select-none transition-opacity duration-200 ${
          hasRenderedFrame ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {!hasRenderedFrame && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-950/85 border border-zinc-700 text-zinc-200 text-[10px] font-mono whitespace-nowrap">
          <div className="w-2.5 h-2.5 border border-zinc-500 border-t-white rounded-full animate-spin" />
          <span>{statusLabel}</span>
          <button
            type="button"
            onClick={() => {
              setForceFresh(true);
              setUnderlayNonce(Date.now());
              setInternalRetry((n) => n + 1);
            }}
            className="ml-1 text-zinc-400 hover:text-white"
            title="强制刷新画面"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
      )}

      {hasRenderedFrame && bytesSec > 0 && (
        <div className="absolute top-2 right-2 z-20 px-1.5 py-0.5 rounded bg-zinc-950/75 text-zinc-200 text-[9px] font-mono pointer-events-none">
          H.264 · {Math.round(bytesSec / 1024)} KB/s
        </div>
      )}
    </div>
  );
};
