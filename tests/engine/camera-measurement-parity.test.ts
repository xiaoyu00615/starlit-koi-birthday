import { describe, expect, it } from 'vitest';

import { buildLegs, runLeg } from './red-harness';
import { signature } from './pose-signature';
import baseline from '../../tests/fixtures/camera-pose-baseline.json';
import {
  isDeclaredGeometryChange,
  isDeclaredTimingChange,
  isGeometryNeutral,
  isTimingNeutral,
} from './declared-geometry-changes';

/**
 * B：**量测接线没有改变运动行为**。
 *
 * 做法是「基线指纹 vs 当前指纹」。基线夹具
 * （`tests/fixtures/camera-pose-baseline.json`）在 `e934103` 上、**尚未加接线**时
 * 由 `__capture` 一次性生成，捕获的是求解器的**全部输入**：
 * 每帧的 `t`、`raw`、`position`、`lookTarget`。
 *
 * 为什么这足以说明「朝向也没变」：`CameraOrientationSolver.solve` 是纯函数式的，
 * 输入就是这个五元组再加每段固定的 `startQuaternion` / `endQuaternion` / `tuning`。
 * 输入逐位相同 ⇒ 输出逐位相同。于是不必（也无法）在旧代码上捕获朝向。
 *
 * 指纹量化到 `toExponential(17)`：不做任何舍入，任何 1 ulp 的漂移都会换指纹。
 *
 * ## B03 之后的读法：两段式
 *
 * 这份夹具仍然是「没有内部节点的航段一个 ulp 都不许变」的**硬对照**；
 * 而带内部节点的航段在 B03 里被**声明改变**（见 `declared-geometry-changes.ts`）。
 * 判据因此变成：
 *
 * - 无内部节点 → 指纹必须逐位相同（局部性的硬证据）；
 * - 有内部节点 → 指纹必须**不同**（修复真的接上了），且必须出现在声明清单里。
 */
type BaselineRow = { id: string; pair: string; frames: number; signature: string };

const rows = (baseline as { legs: BaselineRow[] }).legs;
const specs = buildLegs();

function signatureOf(spec: (typeof specs)[number]): { frames: number; signature: string } {
  const trace = runLeg(spec.leg);
  const values: number[] = [];

  for (const frame of trace.frames) {
    values.push(
      frame.t,
      frame.raw,
      frame.position[0],
      frame.position[1],
      frame.position[2],
      frame.lookTarget[0],
      frame.lookTarget[1],
      frame.lookTarget[2],
    );
  }

  return { frames: trace.frames.length, signature: signature(values) };
}

/**
 * 是否属于「必须逐位相同」的对照组。
 *
 * B03 的分法是「无内部节点」；C03 改变了**每一条**腿的时长与融合窗口，
 * 于是对照组为空（见 `declared-geometry-changes.ts` 的 C 段说明）。
 * 判据因此变成「相对 A 的父基线，42 条全部改变、且全部必须真的改变」。
 */
function poseNeutral(pair: string): boolean {
  return isGeometryNeutral(pair) && isTimingNeutral(pair);
}

describe('B 量测接线的行为中性（位姿序列对照）', () => {
  it('42 条航段的帧数与基线一致', () => {
    expect(rows.length).toBe(42);
    const mismatched = specs
      .map((spec, index) => ({ spec, base: rows[index] }))
      .filter(({ spec, base }) => base && base.id !== spec.id)
      .map(({ spec, base }) => `${spec.id}≠${base?.id}`);

    expect(mismatched).toEqual([]);
  });

  for (const [index, spec] of specs.entries()) {
    it(`${spec.id} ${spec.pair} 位姿指纹 ${poseNeutral(spec.pair) ? '与基线逐位相同' : '按声明改变'}`, () => {
      const base = rows[index]!;
      const current = signatureOf(spec);

      if (poseNeutral(spec.pair)) {
        // 帧数先比：帧数不同说明时长/步长变了，指纹比较就没有意义。
        expect(current.frames).toBe(base.frames);
        expect(current.signature).toBe(base.signature);
        return;
      }

      expect(
        isDeclaredGeometryChange(spec.pair) || isDeclaredTimingChange(spec.pair),
        `${spec.pair} 改变了但未声明`,
      ).toBe(true);
      expect(current.signature, `${spec.pair} 已声明改变，但指纹没变`).not.toBe(base.signature);
    }, 60_000);
  }

  it('同一段跑两次得到同一指纹（确定性）', () => {
    const first = signatureOf(specs[0]!);
    const second = signatureOf(specs[0]!);
    expect(second).toEqual(first);
  }, 60_000);
});
