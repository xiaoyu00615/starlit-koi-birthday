/**
 * 环境音乐控制器。
 *
 * 设计约束（对应 M01 §6）：
 * - 只在真实用户交互后尝试播放，绝不自动播放；
 * - 没有素材时进入 `unconfigured`，视觉体验完全不受影响；
 * - 模块级单例，路由切换不会重复创建播放器；
 * - 页面隐藏时暂停，回到前台再续；
 * - 对外只暴露状态快照，UI 不需要知道 audio 元素的存在。
 */

export type AmbientAudioStatus =
  | 'unconfigured'
  | 'idle'
  | 'playing'
  | 'paused'
  | 'muted'
  | 'failed';

export type AmbientAudioSnapshot = {
  status: AmbientAudioStatus;
  muted: boolean;
  volume: number;
  /** 是否已配置素材地址。 */
  configured: boolean;
};

export type AmbientAudioOptions = {
  src?: string;
  volume?: number;
  loop?: boolean;
  /** 测试注入点：默认 new Audio()。 */
  createElement?: () => HTMLAudioElement | null;
};

type Listener = (snapshot: AmbientAudioSnapshot) => void;

export class AmbientAudioController {
  private readonly src: string | undefined;
  private readonly createElement: () => HTMLAudioElement | null;
  private readonly listeners = new Set<Listener>();

  private element: HTMLAudioElement | null = null;
  private status: AmbientAudioStatus;
  private volumeValue: number;
  private mutedValue = false;
  private resumeWhenVisible = false;
  private disposed = false;

  constructor(options: AmbientAudioOptions = {}) {
    this.src = options.src?.trim() || undefined;
    this.volumeValue = Math.min(1, Math.max(0, options.volume ?? 0.42));
    this.status = this.src ? 'idle' : 'unconfigured';
    this.createElement =
      options.createElement ??
      (() => {
        if (typeof Audio === 'undefined') {
          return null;
        }
        return new Audio();
      });
  }

  getStatus(): AmbientAudioStatus {
    return this.status;
  }

  isMuted(): boolean {
    return this.mutedValue;
  }

  isConfigured(): boolean {
    return Boolean(this.src);
  }

  snapshot(): AmbientAudioSnapshot {
    return {
      status: this.status,
      muted: this.mutedValue,
      volume: this.volumeValue,
      configured: this.isConfigured(),
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 在用户手势里调用。播放失败不抛错——音乐是增益，不是必需品。
   */
  async unlock(): Promise<AmbientAudioStatus> {
    if (this.disposed || !this.src) {
      return this.setStatus('unconfigured');
    }

    const element = this.ensureElement();

    if (!element) {
      return this.setStatus('failed');
    }

    try {
      element.volume = this.volumeValue;
      element.muted = this.mutedValue;
      await Promise.resolve(element.play());
      return this.setStatus(this.mutedValue ? 'muted' : 'playing');
    } catch {
      return this.setStatus('failed');
    }
  }

  setMuted(next: boolean): void {
    this.mutedValue = next;

    if (this.element) {
      this.element.muted = next;
    }

    if (this.status === 'playing' || this.status === 'muted') {
      this.setStatus(next ? 'muted' : 'playing');
      return;
    }

    this.emit();
  }

  toggleMute(): boolean {
    this.setMuted(!this.mutedValue);
    return this.mutedValue;
  }

  setVolume(next: number): void {
    this.volumeValue = Math.min(1, Math.max(0, next));

    if (this.element) {
      this.element.volume = this.volumeValue;
    }

    this.emit();
  }

  /** 页面隐藏 / 恢复。 */
  handleVisibility(hidden: boolean): void {
    if (!this.element || !this.src) {
      return;
    }

    if (hidden) {
      if (this.status === 'playing' || this.status === 'muted') {
        this.resumeWhenVisible = true;
        this.element.pause();
        this.setStatus('paused');
      }
      return;
    }

    if (this.resumeWhenVisible) {
      this.resumeWhenVisible = false;
      void this.unlock();
    }
  }

  dispose(): void {
    this.disposed = true;

    if (this.element) {
      this.element.pause();
      this.element.removeAttribute('src');
      this.element = null;
    }

    this.listeners.clear();
  }

  private ensureElement(): HTMLAudioElement | null {
    if (this.element) {
      return this.element;
    }

    const element = this.createElement();

    if (!element || !this.src) {
      return null;
    }

    element.src = this.src;
    element.loop = true;
    element.preload = 'auto';
    element.volume = this.volumeValue;
    element.muted = this.mutedValue;

    this.element = element;
    return element;
  }

  private setStatus(next: AmbientAudioStatus): AmbientAudioStatus {
    this.status = next;
    this.emit();
    return next;
  }

  private emit(): void {
    const snapshot = this.snapshot();
    this.listeners.forEach((listener) => listener(snapshot));
  }
}

/**
 * 全局唯一实例。
 * 地址来自构建期变量，缺省即为「未配置」——这条路径必须能正常工作。
 */
export const ambientAudio = new AmbientAudioController({
  src: import.meta.env.VITE_AMBIENT_AUDIO_SRC,
});
