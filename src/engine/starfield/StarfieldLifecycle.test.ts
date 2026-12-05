import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StarfieldLifecycle } from './StarfieldLifecycle';

type FrameQueue = { handle: number; callback: FrameRequestCallback }[];

/**
 * 用可控的 rAF 替身驱动循环。
 * 目的不是测 rAF 本身，而是证明「delta 有上限、页面隐藏会停、dispose 后彻底安静」。
 */
function installFakeAnimationFrame() {
  let nextHandle = 1;
  let queue: FrameQueue = [];

  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const handle = nextHandle++;
    queue.push({ handle, callback });
    return handle;
  });

  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle) => {
    queue = queue.filter((entry) => entry.handle !== handle);
  });

  return {
    get pending() {
      return queue.length;
    },
    /** 推进一帧，回调收到给定的时间戳（毫秒）。 */
    step(now: number) {
      const entry = queue.shift();
      entry?.callback(now);
      return Boolean(entry);
    },
    clear() {
      queue = [];
    },
  };
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
}

let raf: ReturnType<typeof installFakeAnimationFrame>;

beforeEach(() => {
  setHidden(false);
  raf = installFakeAnimationFrame();
  vi.spyOn(performance, 'now').mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('StarfieldLifecycle：帧循环', () => {
  it('start 后立刻挂上一帧，不会重复挂', () => {
    const loop = new StarfieldLifecycle({ onFrame: () => undefined, quality: 'high' });

    loop.start();
    expect(raf.pending).toBe(1);

    loop.start();
    expect(raf.pending).toBe(1);

    loop.dispose();
  });

  it('delta 以秒为单位传给画面，且被夹到 0.1s 上限', () => {
    const deltas: number[] = [];
    const loop = new StarfieldLifecycle({
      onFrame: (delta) => deltas.push(delta),
      quality: 'high',
    });

    loop.start();
    raf.step(16); // 0.016s
    raf.step(116); // 0.1s
    raf.step(2116); // 2.0s → 应被夹到 0.1

    expect(deltas[0]).toBeCloseTo(0.016, 6);
    expect(deltas[1]).toBeCloseTo(0.1, 6);
    expect(deltas[2]).toBeCloseTo(0.1, 6);

    loop.dispose();
  });

  it('elapsed 单调累加，供呼吸节奏使用', () => {
    const seen: number[] = [];
    const loop = new StarfieldLifecycle({
      onFrame: (_delta, elapsed) => seen.push(elapsed),
      quality: 'high',
    });

    loop.start();
    raf.step(20);
    raf.step(40);
    raf.step(60);

    expect(seen[0]).toBeCloseTo(0.02, 6);
    expect(seen[1]).toBeCloseTo(0.04, 6);
    expect(seen[2]).toBeCloseTo(0.06, 6);

    loop.dispose();
  });

  it('时间戳倒退（异常时钟）不会产生负 delta', () => {
    const deltas: number[] = [];
    const loop = new StarfieldLifecycle({
      onFrame: (delta) => deltas.push(delta),
      quality: 'high',
    });

    loop.start();
    raf.step(-50);

    expect(deltas[0]).toBe(0);

    loop.dispose();
  });

  it('fps 估计能反映卡顿（帧时间变长则 fps 下降）', () => {
    const loop = new StarfieldLifecycle({ onFrame: () => undefined, quality: 'high' });
    loop.start();

    let now = 0;
    for (let index = 0; index < 40; index += 1) {
      now += 33;
      raf.step(now);
    }

    expect(loop.fps).toBeLessThan(45);

    loop.dispose();
  });
});

describe('StarfieldLifecycle：页面可见性', () => {
  it('切到后台时取消 rAF，不再产生帧', () => {
    const onFrame = vi.fn();
    const loop = new StarfieldLifecycle({ onFrame, quality: 'high' });

    loop.start();
    raf.step(16);
    expect(onFrame).toHaveBeenCalledTimes(1);

    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(loop.isRunning).toBe(false);
    expect(raf.pending).toBe(0);

    loop.dispose();
  });

  it('回到前台重新挂帧，且 lastTime 被重置（不会补上一大段 delta）', () => {
    const deltas: number[] = [];
    const loop = new StarfieldLifecycle({
      onFrame: (delta) => deltas.push(delta),
      quality: 'high',
    });

    loop.start();
    raf.step(16);

    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));

    vi.spyOn(performance, 'now').mockReturnValue(60_000);
    setHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(loop.isRunning).toBe(true);
    // 恢复后的第一帧从 60s 起算，delta 很小而不是 60s。
    raf.step(60_016);
    expect(deltas.at(-1)!).toBeCloseTo(0.016, 6);

    loop.dispose();
  });

  it('未 start 时的可见性变化被忽略', () => {
    const onFrame = vi.fn();
    const loop = new StarfieldLifecycle({ onFrame, quality: 'high' });

    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(raf.pending).toBe(0);

    loop.dispose();
  });
});

describe('StarfieldLifecycle：释放', () => {
  it('dispose 之后不再有帧，且摘掉 visibilitychange 监听', () => {
    const onFrame = vi.fn();
    const loop = new StarfieldLifecycle({ onFrame, quality: 'high' });

    loop.start();
    raf.step(16);
    const calls = onFrame.mock.calls.length;

    loop.dispose();
    expect(raf.pending).toBe(0);

    // 再触发可见性变化也不应该复活循环。
    document.dispatchEvent(new Event('visibilitychange'));
    expect(raf.pending).toBe(0);
    expect(onFrame).toHaveBeenCalledTimes(calls);

    loop.start();
    expect(raf.pending).toBe(0);
  });

  it('stop 之后可以重新 start（暂停 / 继续）', () => {
    const loop = new StarfieldLifecycle({ onFrame: () => undefined, quality: 'high' });

    loop.start();
    loop.stop();
    expect(raf.pending).toBe(0);

    loop.start();
    expect(raf.pending).toBe(1);

    loop.dispose();
  });
});

describe('StarfieldLifecycle：画质调度', () => {
  it('持续超预算时提出降级，且只报一次', () => {
    const onQualityChange = vi.fn();
    const loop = new StarfieldLifecycle({
      onFrame: () => undefined,
      onQualityChange,
      quality: 'high',
    });

    loop.start();

    // 每帧 40ms（25fps），窗口 1.5s：需要连续两个窗口才降级。
    let now = 0;
    for (let index = 0; index < 120; index += 1) {
      now += 40;
      raf.step(now);
    }

    const levels = onQualityChange.mock.calls.map(([level]) => level as string);

    // 降级只往下走：high → medium → low，不会来回跳。
    const ladder = ['low', 'medium', 'high'];
    expect(levels.length).toBeGreaterThan(0);
    expect(levels[0]).toBe('medium');

    for (let index = 1; index < levels.length; index += 1) {
      expect(ladder.indexOf(levels[index]!)).toBeLessThan(ladder.indexOf(levels[index - 1]!));
    }

    loop.dispose();
  });
});
