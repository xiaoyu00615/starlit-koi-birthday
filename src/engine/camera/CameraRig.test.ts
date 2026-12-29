import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { MotionFrame } from './CameraMotion';
import { CameraRig, type RigContext } from './CameraRig';

function createFrame(overrides: Partial<MotionFrame> = {}): MotionFrame {
  return {
    position: new Vector3(0, 1, 5),
    quaternion: new Quaternion(),
    progress: 1,
    speed: 0,
    traveling: false,
    paused: false,
    arrived: false,
    arrivalReached: false,
    railU: null,
    railOffset: 0,
    ...overrides,
  };
}

function createContext(overrides: Partial<RigContext> = {}): RigContext {
  return {
    delta: 1 / 60,
    elapsed: 0,
    pointerX: 0,
    pointerY: 0,
    reducedMotion: false,
    ...overrides,
  };
}

describe('CameraRig：位姿写入', () => {
  it('把 MotionFrame 的位置与朝向写进相机', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    rig.apply(frame, createContext());

    expect(camera.position.x).toBeCloseTo(frame.position.x, 3);
    expect(camera.position.z).toBeCloseTo(frame.position.z, 3);
  });

  it('绝不回写 MotionFrame（否则呼吸位移会被当成下一段起点，镜头会一路漂走）', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);

    const position = new Vector3(0, 1, 5);
    const quaternion = new Quaternion();
    const frame = createFrame({ position, quaternion });
    const positionBefore = position.clone();
    const quaternionBefore = quaternion.clone();

    for (let index = 0; index < 60; index += 1) {
      rig.apply(frame, createContext({ elapsed: index / 60, pointerX: 1, pointerY: -1 }));
    }

    expect(position.distanceTo(positionBefore)).toBeLessThan(1e-12);
    expect(quaternion.angleTo(quaternionBefore)).toBeLessThan(1e-12);
  });

  it('长时间运行后偏移仍有界：呼吸不会累积成漂移', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    let worst = 0;
    for (let index = 0; index < 3000; index += 1) {
      rig.apply(frame, createContext({ elapsed: index / 60, pointerX: 1, pointerY: 1 }));
      worst = Math.max(worst, camera.position.distanceTo(frame.position));
    }

    // 呼吸 ±0.055 / ±0.04 加满幅视差 0.16 / 0.11，总偏移必须远小于 0.3。
    expect(worst).toBeLessThan(0.3);
  });
});

describe('CameraRig：reduced motion', () => {
  it('开启减少动效后不再叠加呼吸与指针视差', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    rig.apply(frame, createContext({ elapsed: 12.3, pointerX: 1, pointerY: 1, reducedMotion: true }));

    expect(camera.position.x).toBeCloseTo(frame.position.x, 10);
    expect(camera.position.y).toBeCloseTo(frame.position.y, 10);
    expect(camera.quaternion.angleTo(frame.quaternion)).toBeLessThan(1e-10);
  });

  it('关闭减少动效时静止画面仍有微小呼吸（不足以构成抖动）', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    rig.apply(frame, createContext({ elapsed: 3.2, reducedMotion: false }));

    const offset = camera.position.distanceTo(frame.position);
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(0.1);
  });

  it('航行中视差淡出而非一帧消失（出发瞬间不突然调视角）', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const idleFrame = createFrame();
    const frame = createFrame({ traveling: true });

    // 先在静止态建立呼吸/视差偏移，再出发：第一帧偏移只能小幅变化。
    for (let index = 0; index < 120; index += 1) {
      rig.apply(idleFrame, createContext({ elapsed: 5, pointerX: 1, pointerY: 1 }));
    }
    const before = camera.position.clone();
    const quaternionBefore = camera.quaternion.clone();
    rig.apply(frame, createContext({ elapsed: 5, pointerX: 1, pointerY: 1 }));
    expect(camera.position.distanceTo(before)).toBeLessThan(0.02);
    expect(camera.quaternion.angleTo(quaternionBefore)).toBeLessThan(0.01);

    // 约 1 秒后淡出完毕，航行中不再叠加视差。
    for (let index = 0; index < 90; index += 1) {
      rig.apply(frame, createContext({ elapsed: 5 + index / 60, pointerX: 1, pointerY: 1 }));
    }
    expect(camera.position.distanceTo(frame.position)).toBeLessThan(1e-3);
  });
});

describe('CameraRig：视差平滑', () => {
  it('指针突然打到边缘时不会一帧跳到最大偏移', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    rig.apply(frame, createContext({ pointerX: 1, pointerY: 0, delta: 1 / 60 }));
    const firstFrameOffset = camera.position.x - frame.position.x;

    // 满幅视差是 0.16，一帧（dt=1/60, λ=3.2）只应走其中很小一部分。
    expect(Math.abs(firstFrameOffset)).toBeLessThan(0.16 * 0.3);
    expect(Math.abs(firstFrameOffset)).toBeGreaterThan(0);
  });

  it('持续输入后逼近满幅偏移', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    const frame = createFrame();

    for (let index = 0; index < 120; index += 1) {
      rig.apply(frame, createContext({ pointerX: 1, pointerY: 0, delta: 1 / 60 }));
    }

    const offset = camera.position.x - frame.position.x;
    // 呼吸项 ±0.055，视差项 0.16，合计应在 0.1 ~ 0.22 之间。
    expect(offset).toBeGreaterThan(0.1);
    expect(offset).toBeLessThan(0.23);
  });
});

describe('CameraRig：resize', () => {
  it('同步宽高比并重算投影矩阵', () => {
    const camera = new PerspectiveCamera(55, 1, 0.1, 100);
    const rig = new CameraRig(camera);

    rig.resize(1600, 900);
    expect(camera.aspect).toBeCloseTo(1600 / 900, 6);

    rig.resize(390, 844);
    expect(camera.aspect).toBeCloseTo(390 / 844, 6);
  });

  it('高度为 0 时不产生 Infinity / NaN', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);

    rig.resize(100, 0);
    expect(Number.isFinite(camera.aspect)).toBe(true);
  });
});
