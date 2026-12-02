import React, { useEffect, useRef, useState } from 'react';
import JMuxer from 'jmuxer';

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
  const [status, setStatus] = useState<'connecting' | 'streaming'>('connecting');
  const [bytesSec, setBytesSec] = useState(0);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    // Check MSE support; fallback immediately if unsupported
    if (typeof window === 'undefined' || !('MediaSource' in window)) {
      onFallback('当前浏览器不支持 MSE 硬件解码，已自动切回 MJPEG 模式');
      return;
    }

    let destroyed = false;
    let ws: WebSocket | null = null;
    let jmuxer: any = null;
    let bytesAccum = 0;

    setStatus('connecting');

    try {
      jmuxer = new JMuxer({
        node: videoEl,
        mode: 'video',
        flushingTime: 10,
        fps: fps || 30,
        debug: false,
        onError: () => {},
      });
    } catch {
      onFallback('视频解码器初始化失败，已自动切回 MJPEG 模式');
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/scrcpy/${encodeURIComponent(serial)}?maxSize=${maxSize}&fps=${fps}&bitrate=${bitrate}`;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    // Catch-up timer: keep video locked to the live edge (<150ms buffer)
    const liveCatchupTimer = setInterval(() => {
      if (!videoEl || videoEl.buffered.length === 0) return;
      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
      if (end - videoEl.currentTime > 0.35) {
        try {
          videoEl.currentTime = Math.max(0, end - 0.05);
        } catch {}
      }
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }, 600);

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
            setStatus('streaming');
            videoEl.play().catch(() => {});
          } else if (msg.type === 'error') {
            onFallback(msg.message || 'scrcpy 启动失败，已自动降级为 MJPEG');
          }
        } catch {}
        return;
      }

      if (ev.data instanceof ArrayBuffer) {
        bytesAccum += ev.data.byteLength;
        setStatus('streaming');
        try {
          jmuxer.feed({ video: new Uint8Array(ev.data) });
          if (videoEl.paused) videoEl.play().catch(() => {});
        } catch {}
      }
    };

    ws.onerror = () => {
      if (!destroyed) {
        onFallback('WebSocket 极速流连接失败，已自动切回 MJPEG 模式');
      }
    };

    return () => {
      destroyed = true;
      clearInterval(liveCatchupTimer);
      clearInterval(bitrateTimer);
      try { ws?.close(); } catch {}
      try { jmuxer?.destroy(); } catch {}
    };
  }, [serial, maxSize, fps, bitrate, reconnectKey]);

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
    <div className="relative w-full h-full bg-zinc-950 flex items-center justify-center">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        className="w-full h-full object-contain block cursor-crosshair select-none"
      />
      {status === 'connecting' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950/85 text-zinc-300 pointer-events-none">
          <div className="w-5 h-5 border-2 border-zinc-600 border-t-white rounded-full animate-spin mb-2" />
          <span className="text-[11px] font-mono">正在建立 scrcpy 硬件流...</span>
        </div>
      )}
      {status === 'streaming' && bytesSec > 0 && (
        <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-zinc-950/75 text-zinc-200 text-[9px] font-mono pointer-events-none">
          H.264 · {Math.round(bytesSec / 1024)} KB/s
        </div>
      )}
    </div>
  );
};
