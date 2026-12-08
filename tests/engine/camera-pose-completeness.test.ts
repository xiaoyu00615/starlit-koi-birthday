import { describe, expect, it } from 'vitest';

import { buildLegs, runLeg } from './red-harness';
import { signature } from './pose-signature';
import baseline from '../fixtures/m01-camera-03b-pose-baseline.json';

/**
 * B00-3：**完整姿态**基线对照。
 *
 * ## 为什么旧的 44 例指纹不够
 *
 * `camera-measurement-parity.test.ts` 的基线只捕获求解器的**输入**
 * （`t / raw / position / lookTarget` 八个量）。它证明「朝向也不会变」靠的是
 * 一条推理：「`solve` 是纯函数，输入相同 ⇒ 输出相同」。这个推理成立，但它
 * **没有量到**四元数本身：一旦有人改了 `CameraOrientationSolver` 而输入不变，
 * 旧指纹照样通过。
 *
 * 所以这里补一份**实测**：帧的完整位姿 `(tActual, localT, raw, eased, position,
 * quaternion, lookTarget, legIndex)` 折成一个指纹，基线在固定父提交
 * `af279bb` 上、未改任何几何时捕获（`__capture-b.test.ts`，生成后立即删除）。
 *
 * ## 两条不同性质判据
 *
 * - 指纹逐位相同：**行为未变**（改几何之前必须成立）。
 * - 锚点数值：可人读的对照。它在同一份夹具里，用来在指纹不同时立刻定位到
 *   「是位置变了还是朝向变了」——指纹只回答「变了」。
 *
 * 判据容差取 1e-6：夹具按 9 位小数打印，任何真实的行为改动都远大于它
 * （B 阶段的几何改动实测是 0.1 世界单位量级），所以这不是放宽，是避开
 * 打印舍入。
 */
type LegRow = {
  id: string;
  pair: string;
  fps60: { frames: number; signature: string; plannedDuration: number };
  fps30: { frames: number; signature: string; plannedDuration: number };
  anchors: Array<{
    index: number;
    tActual: number;
    localT: number;
    eased: number;
    position: number[];
    quaternion: number[];
    lookTarget: number[];
  }>;
};

const fixture = baseline as unknown as {
  baselineSha: string;
  anchorsFractions: number[];
  legs: LegRow[];
};

/** 与捕获脚本逐字相同的一串量：任何一项变化都会换指纹。 */
function poseValues(trace: ReturnType<typeof runLeg>): number[] {
  const values: number[] = [];

  for (const frame of trace.frames) {
    values.push(
      frame.tActual,
      frame.localT,
      frame.raw,
      frame.eased,
      frame.position[0],
      frame.position[1],
      frame.position[2],
      frame.outputQuaternion[0],
      frame.outputQuaternion[1],
      frame.outputQuaternion[2],
      frame.outputQuaternion[3],
      frame.lookTarget[0],
      frame.lookTarget[1],
      frame.lookTarget[2],
      frame.legIndex,
    );
  }

  return values;
}

const specs = buildLegs();

describe('B00-3 完整姿态基线（父提交 af279bb 实测）', () => {
  it('基线来源可查：夹具记的是固定父提交，不是「改完之后重新生成」', () => {
    expect(fixture.baselineSha).toBe('af279bbac674edd4cc456fb1a605554c50b8ebbe');
    expect(fixture.legs.length).toBe(42);
    expect(fixture.legs.map((row) => row.id)).toEqual(specs.map((spec) => spec.id));
  });

  for (const [index, spec] of specs.entries()) {
    it(`${spec.id} ${spec.pair}：60fps 完整位姿指纹与父基线一致`, () => {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 60 });

      expect(trace.frames.length).toBe(base.fps60.frames);
      expect(signature(poseValues(trace))).toBe(base.fps60.signature);
    }, 60_000);
  }

  for (const [index, spec] of specs.entries()) {
    it(`${spec.id} ${spec.pair}：30fps 完整位姿指纹与父基线一致`, () => {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 30 });

      expect(trace.frames.length).toBe(base.fps30.frames);
      expect(signature(poseValues(trace))).toBe(base.fps30.signature);
    }, 60_000);
  }

  it('锚点数值（位置 / 四元数 / 前视）与父基线一致：指纹之外的人读对照', () => {
    const mismatched: string[] = [];

    for (const [index, spec] of specs.entries()) {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 60 });

      for (const anchor of base.anchors) {
        const frame = trace.frames[anchor.index];
        if (!frame) {
          mismatched.push(`${spec.id} 缺少第 ${anchor.index} 帧`);
          continue;
        }

        const pairs: Array<[string, number, number]> = [
          ['tActual', anchor.tActual, frame.tActual],
          ['localT', anchor.localT, frame.localT],
          ['eased', anchor.eased, frame.eased],
          ...anchor.position.map((value, axis) => [`position.${axis}`, value, frame.position[axis]!] as [string, number, number]),
          ...anchor.quaternion.map(
            (value, axis) => [`quaternion.${axis}`, value, frame.outputQuaternion[axis]!] as [string, number, number],
          ),
          ...anchor.lookTarget.map(
            (value, axis) => [`lookTarget.${axis}`, value, frame.lookTarget[axis]!] as [string, number, number],
          ),
        ];

        for (const [label, expected, actual] of pairs) {
          const gap = Math.abs(actual - expected);
          const tolerance = Math.max(1e-6, Math.abs(expected) * 1e-9);
          if (gap > tolerance) {
            mismatched.push(`${spec.id} 第 ${anchor.index} 帧 ${label}: ${actual} ≠ ${expected}（差 ${gap}）`);
          }
        }
      }
    }

    console.log(
      '[M01C3B-POSE]' +
        JSON.stringify({
          case: 'P-01',
          baselineSha: fixture.baselineSha.slice(0, 7),
          legs: fixture.legs.length,
          anchorsPerLeg: fixture.legs[0]!.anchors.length,
          mismatched: mismatched.length,
        }),
    );

    expect(mismatched).toEqual([]);
  }, 120_000);
});
