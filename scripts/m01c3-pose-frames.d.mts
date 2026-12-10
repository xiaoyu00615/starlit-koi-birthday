/**
 * `scripts/m01c3-pose-frames.mjs` 的类型声明。
 *
 * 这个模块是纯 ESM 脚本（`node scripts/m01c3-browser-poses.mjs` 直接 import，
 * 不能是 `.ts`），但 `tests/engine/camera-pose-frames.test.ts` 要 import 它，
 * 而 `tsconfig.json` 的 `include` 覆盖了 `tests`，所以必须给一份声明。
 */

export type PoseRole =
  | 'pause'
  | 'redirect'
  | 'resume'
  | 'takeoff'
  | 'arrival'
  | 'rest'
  | 'cruise';

export interface PoseSample {
  traveling?: boolean;
  paused?: boolean;
  leg?: readonly [string, string, string] | null;
  position: readonly [number, number, number];
  quaternion: readonly [number, number, number, number];
  frameDelta?: number;
  motionDelta?: number;
  [key: string]: unknown;
}

export interface PoseFramePair {
  index: number;
  role: PoseRole;
  prevTraveling: boolean;
  nextTraveling: boolean;
  prevPaused: boolean;
  nextPaused: boolean;
  legBefore: string | null;
  legAfter: string | null;
  step: number;
  angleDeg: number;
  deltaSeconds: number;
  budgetDeg: number;
  ratio: number;
  last: boolean;
}

export interface PoseFrameScan {
  pairs: PoseFramePair[];
  measured: PoseFramePair[];
  roles: Partial<Record<PoseRole, number>>;
}

export const MIN_FRAME_SECONDS: number;

export function legKeyOf(sample: PoseSample | null | undefined): string | null;
export function quatAngleDeg(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number;
export function dist(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number;
export function classifyFramePair(
  prev: PoseSample,
  next: PoseSample,
): PoseRole;
export function frameSecondsOf(sample: PoseSample | null | undefined): number;
export function measureFramePair(
  prev: PoseSample,
  next: PoseSample,
  index: number,
  lastIndex: number,
  omegaDeg: number,
): PoseFramePair;
export function shouldMeasureFramePair(pair: PoseFramePair): boolean;
export function poseFramePairs(samples: readonly PoseSample[], omegaDeg: number): PoseFrameScan;
export function median(values: readonly number[]): number;
