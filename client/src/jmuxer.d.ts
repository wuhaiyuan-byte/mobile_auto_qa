declare module 'jmuxer' {
  export default class JMuxer {
    constructor(options: {
      node: HTMLVideoElement | string;
      mode?: 'both' | 'video' | 'audio';
      flushingTime?: number;
      fps?: number;
      debug?: boolean;
      onError?: (err: unknown) => void;
    });
    feed(data: { video?: Uint8Array; audio?: Uint8Array; duration?: number }): void;
    destroy(): void;
  }
}
