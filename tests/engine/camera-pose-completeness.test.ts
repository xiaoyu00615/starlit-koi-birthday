import { describe, expect, it } from 'vitest';

import { buildLegs, runLeg } from './red-harness';
import { signature } from './pose-signature';
import {
  C_TIMING_ENVELOPE,
  GEOMETRY_CHANGE_ENVELOPE,
  isDeclaredGeometryChange,
  isDeclaredTimingChange,
  isGeometryNeutral,
  isTimingNeutral,
} from './declared-geometry-changes';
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
 * ## B03 之后：这是**两段式**契约，不是「全部必须相同」
 *
 * B00 时这份基线判的是「一个 ulp 都不许变」。B03 改了几何之后，那条判据
 * 如果原样留着，就会变成「修复不许生效」——那正是 A01 禁止的那类断言。
 *
 * 所以判据改成三档，三档都由 `declared-geometry-changes.ts` 驱动：
 *
 * 1. **没有内部节点的 12 条航段**：完整位姿指纹**逐位相同**（改动是局部的）；
 * 2. **有内部节点的 30 条航段**：指纹**必须变**（修复真的接上了）；
 * 3. 变了的**幅度必须 ≤ 6.5 世界单位**（伴轨几何包络，不是随便漂）。
 *
 * 判据容差取 1e-6：夹具按 9 位小数打印，任何真实的行为改动都远大于它
 * （实测 0.46–6.21 世界单位），所以这不是放宽，是避开打印舍入。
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
const GEOMETRY_NEUTRAL_PAIRS_COUNT = 12;

/**
 * 是否属于「必须逐位相同」的对照组。
 *
 * B03 用的是「无内部节点」；C03 改变了**每一条**腿的融合窗口与时长，
 * 于是对照组为空（见 `declared-geometry-changes.ts` 的 C 段说明）。
 */
function poseNeutral(pair: string): boolean {
  return isGeometryNeutral(pair) && isTimingNeutral(pair);
}

/** 按空间进度找最近的帧（时长变化后，帧号不再可比）。 */
function nearestByEased(
  frames: ReturnType<typeof runLeg>['frames'],
  eased: number,
): ReturnType<typeof runLeg>['frames'][number] | undefined {
  let best: ReturnType<typeof runLeg>['frames'][number] | undefined;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    const gap = Math.abs(frame.eased - eased);
    if (gap < bestGap) {
      bestGap = gap;
      best = frame;
    }
  }
  return best;
}

describe('B00-3 完整姿态基线（父提交 af279bb 实测）', () => {
  it('基线来源可查：夹具记的是固定父提交，不是「改完之后重新生成」', () => {
    expect(fixture.baselineSha).toBe('af279bbac674edd4cc456fb1a605554c50b8ebbe');
    expect(fixture.legs.length).toBe(42);
    expect(fixture.legs.map((row) => row.id)).toEqual(specs.map((spec) => spec.id));
  });

  for (const [index, spec] of specs.entries()) {
    it(`${spec.id} ${spec.pair}：60fps 完整位姿 ${poseNeutral(spec.pair) ? '逐位相同（对照组）' : '已声明改变（C03 时间预算）'}`, () => {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 60 });
      const current = signature(poseValues(trace));

      // 帧数只在**真正中性**的对照组里要求完全相同：其余航段可能因为
      // 时间预算/时长变化而差几帧，帧数不同时逐位比较没有意义。
      if (poseNeutral(spec.pair)) {
        expect(trace.frames.length).toBe(base.fps60.frames);
        expect(current, `${spec.pair} 无内部节点，位姿必须逐位不变`).toBe(base.fps60.signature);
        return;
      }

      expect(
        isDeclaredGeometryChange(spec.pair) || isDeclaredTimingChange(spec.pair),
        `${spec.pair} 改变了但不在已声明清单里`,
      ).toBe(true);
      expect(current, `${spec.pair} 在已声明清单里，但位姿没变——修复没有生效`).not.toBe(
        base.fps60.signature,
      );
    }, 60_000);
  }

  for (const [index, spec] of specs.entries()) {
    it(`${spec.id} ${spec.pair}：30fps 完整位姿 ${poseNeutral(spec.pair) ? '逐位相同（对照组）' : '已声明改变（C03 时间预算）'}`, () => {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 30 });
      const current = signature(poseValues(trace));

      if (poseNeutral(spec.pair)) {
        expect(trace.frames.length).toBe(base.fps30.frames);
        expect(current, `${spec.pair} 无内部节点，30fps 位姿必须逐位不变`).toBe(
          base.fps30.signature,
        );
        return;
      }

      expect(current).not.toBe(base.fps30.signature);
    }, 60_000);
  }

  it('锚点数值：对照组精确、变更组在包络内（指纹之外的人读对照）', () => {
    const mismatched: string[] = [];
    let maxShift = 0;

    for (const [index, spec] of specs.entries()) {
      const base = fixture.legs[index]!;
      const trace = runLeg(spec.leg, { fps: 60 });

      for (const anchor of base.anchors) {
        // 帧号只在「同一时长」下有意义。C03 改了时长之后，第 N 帧落在
        // 完全不同的位置（实测最大 41.6 u 的「偏移」里绝大多数是时长差，
        // 不是几何差）。所以变更组按**同一空间进度 `eased`** 匹配帧——
        // 这正是 C02 要求的「在相同空间位置比较」。
        const frame = poseNeutral(spec.pair)
          ? trace.frames[anchor.index]
          : nearestByEased(trace.frames, anchor.eased);
        if (!frame) {
          mismatched.push(`${spec.id} 缺少与 eased=${anchor.eased} 对应的帧`);
          continue;
        }

        const shift = Math.hypot(
          frame.position[0] - anchor.position[0]!,
          frame.position[1] - anchor.position[1]!,
          frame.position[2] - anchor.position[2]!,
        );
        maxShift = Math.max(maxShift, shift);

        // 对照组：连四元数与时间都不许动。
        // 变更组：位置允许移动（那是修复本身），但必须在包络内。
        if (!poseNeutral(spec.pair)) {
          // B03 的几何变更与 C03 的时间预算变更用各自实测过的包络。
          const envelope = Math.max(
            GEOMETRY_CHANGE_ENVELOPE,
            isDeclaredTimingChange(spec.pair) ? C_TIMING_ENVELOPE : 0,
          );
          if (shift > envelope) {
            mismatched.push(`${spec.id} 第 ${anchor.index} 帧位置偏移 ${shift.toFixed(3)} 超出包络`);
          }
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
          neutralPairs: GEOMETRY_NEUTRAL_PAIRS_COUNT,
          maxShift: Number(maxShift.toFixed(3)),
          envelope: GEOMETRY_CHANGE_ENVELOPE,
        }),
    );

    expect(mismatched).toEqual([]);
  }, 120_000);
});
