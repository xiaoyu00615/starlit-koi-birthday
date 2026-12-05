import { describe, expect, it, vi } from 'vitest';

import { AmbientAudioController, type AmbientAudioStatus } from './AudioController';

type FakeElement = {
  src: string;
  loop: boolean;
  preload: string;
  volume: number;
  muted: boolean;
  play: () => Promise<void>;
  pause: () => void;
  removeAttribute: (name: string) => void;
  pausedCalls: number;
};

function createFakeElement(options: { failPlay?: boolean } = {}): {
  element: HTMLAudioElement;
  state: FakeElement;
} {
  const state: FakeElement = {
    src: '',
    loop: false,
    preload: '',
    volume: 1,
    muted: false,
    play: () =>
      options.failPlay
        ? Promise.reject(new Error('NotAllowedError'))
        : Promise.resolve(),
    pause: () => {
      state.pausedCalls += 1;
    },
    removeAttribute: (name: string) => {
      if (name === 'src') state.src = '';
    },
    pausedCalls: 0,
  };

  return { element: state as unknown as HTMLAudioElement, state };
}

function makeController(options: {
  src?: string | undefined;
  failPlay?: boolean;
  element?: FakeElement;
} = {}) {
  const holder = options.element ? { state: options.element, element: options.element as unknown as HTMLAudioElement } : createFakeElement({ failPlay: options.failPlay });

  const controller = new AmbientAudioController({
    src: options.src,
    volume: 0.4,
    createElement: () => holder.element,
  });

  return { controller, state: holder.state };
}

const REAL_SRC = '/audio/ambient.mp3';

describe('没有素材时的状态（这条路径必须能用）', () => {
  it('未配置 src 时进入 unconfigured，snapshot 说明未配置', () => {
    const controller = new AmbientAudioController({ src: undefined });

    expect(controller.isConfigured()).toBe(false);
    expect(controller.getStatus()).toBe('unconfigured');
    expect(controller.snapshot()).toEqual({
      status: 'unconfigured',
      muted: false,
      volume: 0.42,
      configured: false,
    });
  });

  it('空白字符串等同于没有配置', () => {
    const controller = new AmbientAudioController({ src: '   ' });
    expect(controller.getStatus()).toBe('unconfigured');
  });

  it('unlock 在未配置时是安全的空操作', async () => {
    const controller = new AmbientAudioController({ src: '' });
    await expect(controller.unlock()).resolves.toBe('unconfigured');
  });
});

describe('配置了素材之后', () => {
  it('初始是 idle，不会自动播放', () => {
    const { controller, state } = makeController({ src: REAL_SRC });

    expect(controller.getStatus()).toBe('idle');
    expect(state.src).toBe('');
    expect(state.pausedCalls).toBe(0);
  });

  it('unlock 时创建元素并播放，状态变成 playing', async () => {
    const { controller, state } = makeController({ src: REAL_SRC });

    await expect(controller.unlock()).resolves.toBe('playing');

    expect(state.src).toBe(REAL_SRC);
    expect(state.loop).toBe(true);
    expect(state.volume).toBe(0.4);
    expect(controller.getStatus()).toBe('playing');
  });

  it('play 被拒绝时进入 failed，不抛错（音乐是增益不是必需品）', async () => {
    const { controller } = makeController({ src: REAL_SRC, failPlay: true });

    await expect(controller.unlock()).resolves.toBe('failed');
    expect(controller.getStatus()).toBe('failed');
  });

  it('重复 unlock 复用同一个元素，不重复创建', async () => {
    const createElement = vi.fn(() => createFakeElement().element);
    const controller = new AmbientAudioController({ src: REAL_SRC, createElement });

    await controller.unlock();
    await controller.unlock();
    await controller.unlock();

    expect(createElement).toHaveBeenCalledTimes(1);
  });
});

describe('静音与音量', () => {
  it('播放中静音会同时改元素与状态', async () => {
    const { controller, state } = makeController({ src: REAL_SRC });
    await controller.unlock();

    expect(controller.toggleMute()).toBe(true);
    expect(controller.getStatus()).toBe('muted');
    expect(state.muted).toBe(true);

    expect(controller.toggleMute()).toBe(false);
    expect(controller.getStatus()).toBe('playing');
    expect(state.muted).toBe(false);
  });

  it('音量被夹到 [0, 1]', () => {
    const { controller } = makeController({ src: REAL_SRC });

    controller.setVolume(2);
    expect(controller.snapshot().volume).toBe(1);

    controller.setVolume(-3);
    expect(controller.snapshot().volume).toBe(0);

    controller.setVolume(0.33);
    expect(controller.snapshot().volume).toBe(0.33);
  });

  it('元素懒创建，创建时同步当前音量与静音状态', async () => {
    const { controller, state } = makeController({ src: REAL_SRC });

    controller.setVolume(0.2);
    controller.setMuted(true);
    await controller.unlock();

    expect(state.volume).toBe(0.2);
    expect(state.muted).toBe(true);
  });
});

describe('页面可见性', () => {
  it('隐藏时暂停并记住「回来要续播」', async () => {
    const { controller, state } = makeController({ src: REAL_SRC });
    await controller.unlock();

    controller.handleVisibility(true);

    expect(controller.getStatus()).toBe('paused');
    expect(state.pausedCalls).toBe(1);
  });

  it('回到前台自动续播', async () => {
    const { controller } = makeController({ src: REAL_SRC });
    await controller.unlock();

    controller.handleVisibility(true);
    controller.handleVisibility(false);
    // 续播走的是异步 unlock，等一个微任务周期。
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getStatus()).toBe('playing');
  });

  it('从未播放过时，可见性切换不做任何事', () => {
    const { controller, state } = makeController({ src: REAL_SRC });

    controller.handleVisibility(true);
    controller.handleVisibility(false);

    expect(controller.getStatus()).toBe('idle');
    expect(state.pausedCalls).toBe(0);
  });
});

describe('订阅与销毁', () => {
  it('订阅立即收到一次快照，之后每次状态变化都收到', async () => {
    const { controller } = makeController({ src: REAL_SRC });
    const seen: AmbientAudioStatus[] = [];

    const unsubscribe = controller.subscribe((snapshot) => seen.push(snapshot.status));
    expect(seen).toEqual(['idle']);

    await controller.unlock();
    controller.toggleMute();
    unsubscribe();
    controller.setVolume(0.9);

    expect(seen).toEqual(['idle', 'playing', 'muted']);
  });

  it('dispose 之后停止播放、清空监听，unlock 不再生效', async () => {
    const { controller, state } = makeController({ src: REAL_SRC });
    const listener = vi.fn();
    controller.subscribe(listener);
    listener.mockClear();

    await controller.unlock();
    controller.dispose();

    expect(state.pausedCalls).toBe(1);
    expect(state.src).toBe('');

    await expect(controller.unlock()).resolves.toBe('unconfigured');
  });
});
