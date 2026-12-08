import { describe, expect, it } from 'vitest';

import { traceLegs, type LegTraceFrame } from '../../src/engine/camera/CameraLegTrace';
import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { createOrbitLeg, splitLegAtNodes } from '../../src/engine/orbit/OrbitPlan';

import { buildLegs, plan, runLeg } from './red-harness';

/**
 * J-01…J-04：**多节点航段在中途节点处的位置跳变**（本轮浏览器位姿采集发现）。
 *
 * ## 怎么发现的
 *
 * §III-D 的真实浏览器位姿采集（`tests/e2e/camera-poses.spec.ts` 的 P-01）
 * 在 `guardian → wish` 这条反向航段上采到一帧位移 **7.04 u**，而同一段的中位
 * 步长是 **0.45 u**（15.6 倍）。跳变发生在 `progress ≈ 0.50`：既不是抵达，
 * 也不是切段边界，之后轨迹又从新位置平滑继续——说明是**轨迹本身**断了。
 *
 * ## 根因（本轮定位，未修）
 *
 * 1. `plan.curve` 是**分段拼接**的曲线：相邻子曲线在节点处只保证 C0（位置连续），
 *    切向会跳。实测 fortune 处切向在 `Δu ≈ 0.0024`（约 0.16 u 弧长）内转了 ~35°。
 * 2. 伴轨偏移由**切向**定义：`-T·pullBack + UP·rise + lateral·midLateral`，
 *    其中 `lateral` 是 `T` 的水平垂线。切向一跳，偏移方向整体跟着跳。
 * 3. 偏移模长约 3.2 u，35° 的方向跳变就是 **~1.9 u 的位置跳变**；
 *    而一帧（60fps）本来只走 0.07 u。
 * 4. 相邻航段看不到这件事：那时节点就在航段**端点**，被 `startWeight / endWeight`
 *    的锚定窗口吸收（段首锚到出发机位、段尾锚到抵达机位）。
 *
 * 换句话说：**跨节点不切段，镜头就会在途经的星星旁瞬移。**
 * 这正是方案 C（`splitLegAtNodes`）要解决的问题，但它至今只在诊断脚本
 * （`CameraComparison`）里被调用，**没有接进生产路径**。
 *
 * ## 判据怎么定
 *
 * 用「最大单帧位移 ÷ 同段中位步长」，不看绝对值：绝对值同时受弧长、时长与 fps
 * 影响，比值只反映「这一帧是否异常」。
 *
 * 实测（60fps，基准种子 20260421）：
 *
 * | 航段 | 段数 | 未切段 max/中位 | 切段后 max/中位 |
 * | --- | --- | --- | --- |
 * | `courage→guardian`（相邻，对照） | 1 | **6.66** | 6.66 |
 * | `guardian→wish`（途经 2 颗） | 3 | **47.15** | 6.27 |
 * | `departure→guardian`（途经 5 颗） | 6 | **26.51** | 7.18 |
 * | `encounter→wish`（途经 1 颗） | 2 | **22.89** | 6.48 |
 *
 * 相邻航段的 6.66 是这条判据的**地板**（缓动峰值导数 × 抵达段收尾，本来就快），
 * 所以阈值取 **8**：切段后 6.3–7.2 全过，未切段 22.9–47.2 全红，两群之间
 * 有 3 倍以上的空档，不会出现「阈值附近抖一下结果就翻」。
 */

const FPS = 60;
/** 相邻航段实测 6.66 是地板，留 ~20% 余量。 */
const STEP_RATIO_LIMIT = 8;

type StepStats = {
  frames: number;
  median: number;
  max: number;
  ratio: number;
};

function stepStats(frames: LegTraceFrame[]): StepStats {
  const steps: number[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    const a = frames[index - 1]!.position;
    const b = frames[index]!.position;
    steps.push(Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!));
  }
  const sorted = [...steps].sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  return {
    frames: frames.length,
    median: Number(median.toFixed(4)),
    max: Number(max.toFixed(4)),
    ratio: median > 1e-9 ? Number((max / median).toFixed(2)) : Number.POSITIVE_INFINITY,
  };
}

function legFor(pair: string) {
  const row = buildLegs().find((item) => item.pair === pair);
  expect(row, `基准矩阵里没有 ${pair}`).toBeDefined();
  return row!.leg;
}

describe('J 多节点航段的中途节点跳变', () => {
  it('J-01 guardian→wish：未切段时单帧位移不许超过中位步长的 8 倍', () => {
    const leg = legFor('guardian→wish');
    const unsplit = stepStats(runLeg(leg).frames);

    console.log(
      '[M01C3-JUMP]' +
        JSON.stringify({
          case: 'J-01',
          pair: 'guardian→wish',
          segments: splitLegAtNodes(plan(), leg).length,
          unsplit,
          limit: STEP_RATIO_LIMIT,
        }),
    );

    // 期望：跨节点航段不该出现「一帧走完一段路」。
    // 现状：47 倍（红）——节点处切向断裂把伴轨偏移甩了一下。
    expect(unsplit.ratio, `guardian→wish 未切段单帧位移 ${unsplit.max} / 中位 ${unsplit.median}`).toBeLessThanOrEqual(
      STEP_RATIO_LIMIT,
    );
  });

  it('J-02 同一航段切段后必须回到相邻航段的量级（证明判据有判别力）', () => {
    const leg = legFor('guardian→wish');
    const segments = splitLegAtNodes(plan(), leg);
    const split = stepStats(traceLegs(plan(), segments, { fps: FPS }).frames);
    const unsplit = stepStats(runLeg(leg).frames);

    console.log(
      '[M01C3-JUMP]' +
        JSON.stringify({
          case: 'J-02',
          pair: 'guardian→wish',
          segments: segments.length,
          split,
          unsplit,
        }),
    );

    // 契约：切段后必须过判据：这就是「方案 C 接进生产」之后该有的样子。
    expect(split.ratio, `切段后单帧位移 ${split.max} / 中位 ${split.median}`).toBeLessThanOrEqual(
      STEP_RATIO_LIMIT,
    );

    // 「未切段必须明显更差」**不**是本用例的契约：那是历史缺陷的复现要求，
    // 生产路径接上切段之后它自然消失，那时断言 `unsplit.max > split.max * 2`
    // 会让正确实现失败（A01）。这里只把两者的关系记录在证据里。
    console.log(
      '[M01C3A-HISTORY]' +
        JSON.stringify({
          case: 'J-02',
          unsplitMax: unsplit.max,
          splitMax: split.max,
          ratioOfMax: Number((unsplit.max / Math.max(1e-9, split.max)).toFixed(2)),
          segmentedBetterBy2x: unsplit.max > split.max * 2,
        }),
    );
  });

  it('J-03 departure→guardian（途经 5 颗）同样红，且切段后回到量级', () => {
    const leg = legFor('departure→guardian');
    const segments = splitLegAtNodes(plan(), leg);
    const split = stepStats(traceLegs(plan(), segments, { fps: FPS }).frames);
    const unsplit = stepStats(runLeg(leg).frames);

    console.log(
      '[M01C3-JUMP]' +
        JSON.stringify({
          case: 'J-03',
          pair: 'departure→guardian',
          segments: segments.length,
          split,
          unsplit,
        }),
    );

    // 契约：切段后必须过判据。
    expect(split.ratio).toBeLessThanOrEqual(STEP_RATIO_LIMIT);
    // 「未切段必须红」是历史缺陷的复现要求（A01），不再当契约；只记录。
    console.log(
      '[M01C3A-HISTORY]' +
        JSON.stringify({
          case: 'J-03',
          unsplitRatio: unsplit.ratio,
          splitRatio: split.ratio,
          unsplitStillRed: unsplit.ratio > STEP_RATIO_LIMIT,
        }),
    );
  });

  it('J-04 相邻航段是判据地板：单段航段本来就接近上限', () => {
    // 相邻航段（courage→guardian）只有 1 段，未切段 = 切段，
    // 它的比值就是「正常飞行」的上界，用来证明 8 这个阈值不是凭空定的。
    const leg = createOrbitLeg(plan(), 'courage', 'guardian', CAMERA_TUNING)!;
    const stats = stepStats(traceLegs(plan(), [leg], { fps: FPS }).frames);
    const segments = splitLegAtNodes(plan(), leg);

    console.log('[M01C3-JUMP]' + JSON.stringify({ case: 'J-04', pair: 'courage→guardian', segments: segments.length, stats }));

    expect(segments.length).toBe(1);
    expect(stats.ratio).toBeLessThanOrEqual(STEP_RATIO_LIMIT);
    // 地板不能太低，否则 8 这个阈值等于没留余量。
    expect(stats.ratio).toBeGreaterThan(3);
  });
});
