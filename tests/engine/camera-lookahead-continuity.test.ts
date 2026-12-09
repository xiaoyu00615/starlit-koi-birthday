import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  createPathState,
  evaluatePathInto,
  progressAtU,
} from '../../src/engine/camera/CameraPathEvaluation';
import { resolveLookAhead, type LookAheadResult, type LookAheadSettle } from '../../src/engine/camera/CameraLookAhead';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * 前视目标的**连续性**（CAMERA-03-C / C01）。
 *
 * ## 为什么这条要单独一个套件
 *
 * 42 条航段的巡航视线误差峰有过 100°+ 的一批。逐帧看下来，那些峰不是
 * 「镜头转得慢」，而是**前视目标自己瞬移**：`departure→fortune` 在
 * `u ≈ 0.4485` 处单帧跳 70°，`angDemLook` 66.8°，`lookError` 12.3° → 81.5°。
 * 根因是 `limitChord` 的二分在下限处不连续（见该函数注释）。
 *
 * 这类缺陷不会被「平均误差」「峰值速度」发现——它们都在问「转得快不快」，
 * 而这里的问题是「目标连不连续」。所以判据必须直接量**目标方向的一阶差分**。
 *
 * ## 判据：不是「步长小于某个角度」，而是「不需要爬到龟速才跟得上」
 *
 * 固定角度阈值是错的：Δq 相同，长航段的一步弧长是短航段的好几倍，
 * 「一步 5°」在 14 u 的段上是急弯、在 148 u 的段上是正常弯曲。
 *
 * 正确的量是**每单位弧长的转角** `|dθ/ds|`，它直接换算成「要跟上，速度必须
 * 低于多少」：
 *
 * ```
 * 允许的最大速度 = maxTurnRate / |dθ/ds|
 * ```
 *
 * 判据定为：任何一步都不允许要求速度低于 `MIN_TRACK_SPEED`（1.5 u/s）。
 * 这是「镜头不许爬到龟速才追得上」的可执行版本，与航段长短无关。
 *
 * 修复前实测：70° / 0.229 u = 5.28 rad/u ⇒ 0.31 u/s（远低于 1.5，变红）；
 * 修复后最差 0.825 rad/u ⇒ 2.01 u/s（通过）。
 */
const MIN_TRACK_SPEED = 1.5;
const STEP = 1 / 500;

const DEG = 180 / Math.PI;

function targetAt(
  sampler: OrbitSampler,
  leg: ReturnType<typeof buildLegs>[number]['leg'],
  q: number,
  out: LookAheadResult,
  settle: LookAheadSettle | null,
): Vector3 | null {
  const state = evaluatePathInto(createPathState(), sampler, leg, q, null, 0.45);
  if (settle) settle.progress = q;
  const look = resolveLookAhead(
    sampler,
    leg,
    state.position,
    state.u,
    CAMERA_TUNING.cruiseSpeed,
    CAMERA_TUNING,
    out,
    settle,
  );
  const direction = new Vector3().subVectors(look.target, state.position);
  return direction.lengthSq() < 1e-12 ? null : direction.normalize();
}

describe('C01 前视目标连续性', () => {
  const target = plan();
  const sampler = new OrbitSampler(target, CAMERA_TUNING);
  const legs = buildLegs(target);

  it('42 条航段：目标方向不需要爬到 1.5 u/s 以下才跟得上', () => {
    let worst = Number.POSITIVE_INFINITY;
    let worstPair = '';
    let worstQ = 0;

    for (const spec of legs) {
      const out: LookAheadResult = { target: new Vector3(), u: null, distance: 0, requested: 0 };
      // 段尾收敛与控制器同一规则：不传它，末帧目标会退化成「零距离」，
      // 方向变成 0/0——那是量测伪峰，不是几何阶跃。
      const arrival = sampler.arrivalFrame(spec.leg);
      const settle: LookAheadSettle | null = arrival
        ? { target: arrival.railPoint.clone().add(new Vector3(...CAMERA_TUNING.desktopLookOffset)), from: 0.75, to: 0.999, progress: 0 }
        : null;

      const arcStep = Math.max(1e-6, spec.arcLength * STEP);
      const minAllowed = (CAMERA_TUNING.orientation.maxTurnRate / MIN_TRACK_SPEED) * arcStep * DEG;
      let previous: Vector3 | null = null;
      for (let step = 10; step <= 490; step += 1) {
        const q = step / 500;
        const direction = targetAt(sampler, spec.leg, q, out, settle);
        if (!direction) continue;
        if (previous) {
          const angle = previous.angleTo(direction) * DEG;
          const implied = angle > 1e-9 ? (CAMERA_TUNING.orientation.maxTurnRate / (angle / arcStep / DEG)) : Number.POSITIVE_INFINITY;
          if (implied < worst) {
            worst = implied;
            worstPair = spec.pair;
            worstQ = q;
          }
          expect(
            angle,
            `${spec.id} ${spec.pair} q=${q.toFixed(3)}（u=${progressAtU(spec.leg, out.u)?.toFixed(3) ?? '-'}）目标方向一步 ${angle.toFixed(2)}° ⇒ 要跟上需 ${implied.toFixed(2)} u/s（下限 ${MIN_TRACK_SPEED}）`,
          ).toBeLessThanOrEqual(minAllowed);
        }
        previous = direction.clone();
      }
    }

    // 记录实际最差，供证据对账（不是判据）。
    console.log(
      `[M01C3]${JSON.stringify({ kind: 'lookahead-continuity', worstImpliedSpeed: Number(worst.toFixed(3)), worstPair, worstQ: Number(worstQ.toFixed(3)), minTrackSpeed: MIN_TRACK_SPEED, legs: legs.length })}`,
    );
  }, 600_000);
});
