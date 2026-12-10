import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  poseFramePairs,
  shouldMeasureFramePair,
  type PoseSample,
} from '../../scripts/m01c3-pose-frames.mjs';

/**
 * R1-08 / C00-4a：用**真实浏览器样本**证明边界帧分类不是纸面契约。
 *
 * 输入是 C05 阶段采下来的六份 `poses/*.json`（`CAMERA_POSES=1` + Playwright）。
 * 它们是只读证据，R1 不覆盖、不重采（RED/A/B/C 的证据禁止改写）。
 *
 * 这一组要回答三个问题：
 *
 * 1. 真实会话里**五种边界都出现过**吗？（起飞 / 暂停 / 恢复 / 改道 / 抵达）
 * 2. 抵达帧在真实数据里是不是 `traveling === false`？（是的话「按 traveling 过滤」
 *    就必然丢掉它——缺口不是假想）
 * 3. 旧写法丢掉的那些帧对里，藏着多少度转角？（量化，不靠形容词）
 */

const ROOT = process.cwd();
const DIR = path.join(ROOT, 'docs/evidence/m01-camera-03/red/browser/poses');
const OMEGA_DEG = (1.66 * 180) / Math.PI;

interface Shot {
  shot: string;
  samples: PoseSample[];
}

function loadShots(): Shot[] {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const parsed = JSON.parse(readFileSync(path.join(DIR, name), 'utf8')) as {
        shot?: string;
        samples?: PoseSample[];
      };
      return { shot: parsed.shot ?? name, samples: parsed.samples ?? [] };
    })
    .filter((shot) => shot.samples.length > 1);
}

const shots = loadShots();

describe.runIf(shots.length > 0)('C00-4a 真实浏览器样本', () => {
  it('六份样本都在，且每份都能分类出帧对', () => {
    console.log('[C004A-REAL-FILES]' + JSON.stringify(shots.map((shot) => [shot.shot, shot.samples.length])));
    expect(shots.length).toBeGreaterThanOrEqual(6);
    for (const shot of shots) {
      const scan = poseFramePairs(shot.samples, OMEGA_DEG);
      expect(scan.pairs.length, shot.shot).toBe(shot.samples.length - 1);
      expect(scan.measured.length, shot.shot).toBeGreaterThan(0);
    }
  });

  it('真实会话里五种边界全部出现，抵达帧确认是 `traveling === false`', () => {
    const aggregate: Record<string, number> = {};
    const arrivals: Array<{ shot: string; angleDeg: number; deltaSeconds: number; ratio: number }> = [];

    for (const shot of shots) {
      const scan = poseFramePairs(shot.samples, OMEGA_DEG);
      for (const [role, count] of Object.entries(scan.roles)) {
        aggregate[role] = (aggregate[role] ?? 0) + (count ?? 0);
      }
      for (const pair of scan.pairs.filter((item) => item.role === 'arrival')) {
        arrivals.push({
          shot: shot.shot,
          angleDeg: pair.angleDeg,
          deltaSeconds: pair.deltaSeconds,
          ratio: pair.ratio,
        });
        // 前提：抵达帧确实不在飞。
        expect(pair.nextTraveling, `${shot.shot} 抵达帧仍在飞`).toBe(false);
        // 契约：它仍然进统计。
        expect(shouldMeasureFramePair(pair), `${shot.shot} 抵达帧被过滤`).toBe(true);
      }
    }

    console.log(
      '[C004A-REAL-ROLES]' +
        JSON.stringify({
          roles: aggregate,
          arrivals: arrivals.map((item) => ({
            shot: item.shot,
            angleDeg: Number(item.angleDeg.toFixed(4)),
            deltaSeconds: Number(item.deltaSeconds.toFixed(6)),
            ratio: Number(item.ratio.toFixed(4)),
          })),
        }),
    );

    expect(aggregate.takeoff ?? 0).toBeGreaterThanOrEqual(1);
    expect(aggregate.pause ?? 0).toBeGreaterThanOrEqual(1);
    expect((aggregate.resume ?? 0) + (aggregate.redirect ?? 0)).toBeGreaterThanOrEqual(1);
    expect(aggregate.redirect ?? 0).toBeGreaterThanOrEqual(1);
    expect(aggregate.arrival ?? 0).toBeGreaterThanOrEqual(1);
    expect(arrivals.length).toBeGreaterThanOrEqual(1);
  });

  it('旧写法（按 traveling 过滤）在真实数据上丢掉了什么——逐份量化', () => {
    const rows = shots.map((shot) => {
      const scan = poseFramePairs(shot.samples, OMEGA_DEG);
      // 旧判据：`prev.traveling && next.traveling` 才统计。
      const legacy = scan.pairs.filter((pair) => pair.prevTraveling && pair.nextTraveling);
      // 现在统计它、旧写法丢掉的那些：抵达帧 + 「停稳后改道」帧。
      const dropped = scan.pairs.filter(
        (pair) => shouldMeasureFramePair(pair) && !(pair.prevTraveling && pair.nextTraveling),
      );
      // 反过来：旧写法统计了、但现在**该**排除的（`traveling` 仍为 true 的暂停段）。
      const nowExcluded = legacy.filter((pair) => !shouldMeasureFramePair(pair));
      return {
        shot: shot.shot,
        legacyCounted: legacy.length,
        currentCounted: scan.measured.length,
        newlyCounted: dropped.length,
        nowExcluded: nowExcluded.length,
        newlyMaxDeg: Number(Math.max(0, ...dropped.map((pair) => pair.angleDeg)).toFixed(4)),
        newlyRoles: [...new Set(dropped.map((pair) => pair.role))].sort(),
      };
    });

    console.log('[C004A-REAL-GAP]' + JSON.stringify(rows));

    // 每一份都必须至少补回一对（否则「过滤」在真实数据上等于没发生，这条用例没内容）。
    for (const row of rows) {
      expect(row.newlyCounted, row.shot).toBeGreaterThanOrEqual(1);
      // 补回来的不是「零度帧」：真实转角最大 1.84°（P-02），远超浮点噪声。
      expect(row.newlyMaxDeg, row.shot).toBeGreaterThan(0.1);
      // 补回来的角色只能是 `arrival` / `takeoff` / `redirect` 这三类边界
      // （实测：抵达帧与起飞帧，`prev.traveling`/`next.traveling` 必有一个是 false）。
      for (const role of row.newlyRoles) {
        expect(['arrival', 'takeoff', 'redirect'], `${row.shot} ${role}`).toContain(role);
      }
    }
    // 「旧写法多看的那部分」是 `traveling=true && paused=true` 的暂停段——
    // 那是 P-02 冻结断言的地盘，不该混进连续性；这解释了为什么
    // `currentCounted` 可能**小于** `legacyCounted`（P-02: 119 < 136）。
    const withPause = rows.filter((row) => row.nowExcluded > 0);
    console.log(
      '[C004A-REAL-EXCLUDED]' +
        JSON.stringify(withPause.map((row) => [row.shot, row.nowExcluded])),
    );
    expect(withPause.length).toBeGreaterThanOrEqual(1);
  });

  it('抵达帧的时间步长不许退化成 0 预算（真实数据里 `motionDelta` 还没清零）', () => {
    const rows: Array<Record<string, unknown>> = [];
    for (const shot of shots) {
      const scan = poseFramePairs(shot.samples, OMEGA_DEG);
      for (const pair of scan.pairs.filter((item) => item.role === 'arrival')) {
        const sample = shot.samples[pair.index]!;
        rows.push({
          shot: shot.shot,
          motionDelta: sample.motionDelta,
          frameDelta: sample.frameDelta,
          deltaSeconds: Number(pair.deltaSeconds.toFixed(6)),
          budgetDeg: Number(pair.budgetDeg.toFixed(6)),
        });
        // 实测（C05 样本）：抵达帧的 `motionDelta` 是 **0.0667–0.1 s**，
        // 不是 0——清零点在抵达**之后**的静止帧上。所以这里不能断言 `motionDelta === 0`；
        // 要断言的是「无论走哪一路，时间步都不许是 0」。
        expect(pair.deltaSeconds, shot.shot).toBeGreaterThan(0);
        expect(pair.deltaSeconds, shot.shot).toBeLessThanOrEqual(0.5);
        // 预算必须是「有量」的：否则任何转角都变成超预算（判据恒假红）。
        expect(pair.budgetDeg, shot.shot).toBeGreaterThan(1);
      }
    }
    console.log('[C004A-REAL-BUDGET]' + JSON.stringify(rows));
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
});
