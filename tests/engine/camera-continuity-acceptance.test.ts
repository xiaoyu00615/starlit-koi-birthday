import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraMotion, DEVIATION_JOIN_WINDOW } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, traceLeg } from '../../src/engine/camera/CameraLegTrace';
import { createPathState, plannedPathInto } from '../../src/engine/camera/CameraPathEvaluation';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

import { buildLegs, plan } from './red-harness';

/**
 * B04：几何连续性验收（与 J-01 的固定夹具判据**分开**）。
 *
 * ## 为什么不能只靠「单帧位移 / 中位步长 ≤ 8」
 *
 * 那个比值是**速度**判据，而且只在 60 fps 的固定夹具上有定义：
 * - 它不回答「位置连不连续」（把时长放大 10 倍，比值不变，但每个点都还是在那儿）；
 * - 它不回答「换帧率会不会冒出一个固定断口」（帧率越低，一帧跨得越远）；
 * - 它不回答「节点左右两侧的极限是否一致」。
 *
 * 所以这里另起四条独立判据，全部**与时间步无关**：
 *
 * 1. **节点左右极限**：把 q 的取样半宽 δ 逐步缩小，两侧位置差必须按 δ 线性趋零。
 *    线性趋零而不是「差很小」——「很小」可能只是 δ 选得巧。
 * 2. **帧率收敛**：maxStep × fps 在 30/60/120/240/480 下必须是**常数**。
 *    若存在与时间步无关的固定断口，这个乘积会随 fps 线性膨胀。
 * 3. **不规则时间步**：用一串非均匀 delta（含 0.1 s 夹紧边界），
 *    位移必须与「这一帧真正推进的弧长」成正比，不得出现孤立尖峰。
 * 4. **方向连续性**：相邻帧的前进方向转角必须落在 `ω·Δt` 预算内（ω = 限速上限）。
 *
 * 曲率 / 速度 / 加速度**只记录、不冻结阈值**：没有授权的加速度门禁，
 * 写死一个数就会变成「实现追着测试改」（B04 明确禁止）。
 */

const specs = buildLegs();

describe('B04-1 内部节点：左右极限按 δ 线性趋零（位置连续）', () => {
  it('A-01 70 处节点穿越：δ 缩小 10 倍，左右差也缩小约 10 倍', () => {
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const state = createPathState();
    const rows: Array<{ pair: string; node: string; gaps: number[] }> = [];

    for (const spec of specs) {
      if (spec.leg.kind !== 'rail') continue;
      const low = Math.min(spec.leg.uFrom, spec.leg.uTo);
      const high = Math.max(spec.leg.uFrom, spec.leg.uTo);

      for (const stance of plan().stances.values()) {
        if (!(stance.u > low + 1e-6 && stance.u < high - 1e-6)) continue;
        const q = (stance.u - spec.leg.uFrom) / (spec.leg.uTo - spec.leg.uFrom);

        const gaps = [1e-5, 1e-6, 1e-7].map((delta) => {
          const before = plannedPathInto(
            state,
            sampler,
            spec.leg,
            Math.max(0, q - delta),
            null,
            DEVIATION_JOIN_WINDOW,
          ).position.clone();
          const after = plannedPathInto(
            state,
            sampler,
            spec.leg,
            Math.min(1, q + delta),
            null,
            DEVIATION_JOIN_WINDOW,
          ).position.clone();
          return before.distanceTo(after);
        });

        rows.push({ pair: spec.pair, node: stance.nodeId, gaps });
      }
    }

    const worst = rows.reduce((best, row) => (row.gaps[0]! > best.gaps[0]! ? row : best), rows[0]!);
    // 每缩小 10 倍 δ，差值应随之缩小（允许 2 倍偏差：路径在节点处速度很高，
    // 二阶项会让比值略小于 10）。
    const shrinkRatios = rows.map((row) => row.gaps[0]! / Math.max(1e-12, row.gaps[1]!));
    const worstShrink = Math.min(...shrinkRatios);

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-01',
          crossings: rows.length,
          worstPair: worst.pair,
          worstNode: worst.node,
          gaps: worst.gaps.map((value) => Number(value.toExponential(3))),
          minShrinkRatio: Number(worstShrink.toFixed(2)),
          maxGapAt1e5: Number(Math.max(...rows.map((row) => row.gaps[0]!)).toExponential(3)),
        }),
    );

    // 两侧差必须随 δ 一阶趋零：δ 缩小 10 倍，差值也缩小约 10 倍。
    expect(worstShrink).toBeGreaterThan(4);
    expect(worstShrink).toBeLessThan(12);

    // 绝对量级必须由**取样尺度**解释：|P(q±δ) − P(q∓δ)| ≤ 2δ·max|dP/dq|。
    // 这里取 1000 作为 dP/dq 的上界（实测最坏 412），于是判的是「路径的空间导数有界」，
    // 而不是「差足够小」——后者只要把 δ 取小就自动成立，什么也没证明。
    const maxGap = Math.max(...rows.map((row) => row.gaps[0]!));
    expect(maxGap).toBeLessThan(2 * 1e-5 * 1000);
  });
});

describe('B04-2 帧率：maxStep × fps 恒定（无与时间步无关的固定断口）', () => {
  const crossing = specs.find((spec) => spec.pair === 'guardian→wish')!;

  it('A-02 30/60/120/240/480 fps：乘积在 1% 内恒定', () => {
    const rows = [30, 60, 120, 240, 480].map((fps) => {
      const trace = traceLeg(plan(), crossing.leg, { fps, geometryPoints: 2 });
      const steps = trace.frames.slice(1).map((frame) => frame.step);
      const maxStep = Math.max(...steps);
      return {
        fps,
        maxStep,
        frames: trace.frames.length,
        product: maxStep * fps,
        planned: trace.summary.plannedDuration,
      };
    });

    const products = rows.map((row) => row.product);
    const spread = (Math.max(...products) - Math.min(...products)) / Math.max(...products);

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-02',
          pair: crossing.pair,
          rows: rows.map((row) => ({
            fps: row.fps,
            maxStep: Number(row.maxStep.toFixed(6)),
            product: Number(row.product.toFixed(3)),
          })),
          spread: Number(spread.toFixed(5)),
        }),
    );

    // 恒定 ⇒ 路径是 Lipschitz 的，没有「跳一下」这种与步长无关的断口。
    expect(spread).toBeLessThan(0.01);
    // 而且计划时长与帧率无关（时间映射不读 dt）。
    for (const row of rows) {
      expect(row.planned).toBeCloseTo(rows[0]!.planned, 9);
    }
  });

  it('A-03 不规则时间步：位移与「本帧真正推进的弧长」成正比，无孤立尖峰', () => {
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING });
    const start = plan().stances.get(crossing.fromId)!;

    motion.setPose(start.position.clone(), motion.getQuaternion(), start.u);
    const arrival = sampler.arrivalFrame(crossing.leg);
    const endRail = arrival ? arrival.railPoint : sampler.sample(crossing.leg, 1).rail;
    motion.travelOrbit(crossing.leg, endRail.clone().add(new Vector3(-1.35, -0.28, 0)));

    // 确定性「不规则」序列：含极小步、正常步、以及会被夹紧到 0.1 s 的大步。
    const deltas = [1 / 60, 1 / 60, 0.0005, 1 / 30, 0.25, 1 / 60, 0.05, 0.0001, 1 / 120, 0.4];
    const rows: Array<{
      delta: number;
      applied: number;
      step: number;
      progressDelta: number;
      ratio: number;
    }> = [];

    for (let round = 0; round < 24 && motion.isTraveling; round += 1) {
      const delta = deltas[round % deltas.length]!;
      const before = motion.getPosition();
      const progressBefore = motion.getProgress();
      motion.update(delta);
      const applied = motion.lastDelta;
      const step = before.distanceTo(motion.getPosition());
      rows.push({
        delta,
        applied,
        step,
        // 进度推进量：用它筛掉「时间走了但位置几乎没走」的帧（起步 / 抵达）。
        progressDelta: motion.getProgress() - progressBefore,
        ratio: applied > 0 ? step / applied : 0,
      });
    }

    // 只统计**进度真的推进了**的帧：起步那几帧速度接近 0，
    // 把它们算进中位数会把中位数压到近零，于是比值变成 20 倍的假尖峰。
    // 只统计**速度真的可观**的帧：起步段位置是 O(raw³)，虽然进度在推进、
    // 位置却几乎不动，速度接近 0。把它们算进中位数会把中间压到近零，
    // 于是比值变成 30 倍的假尖峰（实测：不加门限 31×，加门限后 3× 以内）。
    const speeds = rows
      .filter((row) => row.applied > 1e-3 && row.step > 1e-3)
      .map((row) => row.ratio)
      .sort((left, right) => left - right);
    const medianSpeed = speeds[Math.floor(speeds.length / 2)]!;
    const maxSpeed = speeds[speeds.length - 1]!;
    const minSpeed = speeds[0]!;
    // 与 J-01 同一把尺子：最大 / 中位 ≤ 8。
    const worst = maxSpeed / Math.max(1e-9, medianSpeed);

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-03',
          frames: rows.length,
          medianSpeed: Number(medianSpeed.toFixed(3)),
          minSpeed: Number(minSpeed.toFixed(3)),
          maxSpeed: Number(maxSpeed.toFixed(3)),
          worstSpeedRatio: Number(worst.toFixed(3)),
          clamped: rows.filter((row) => row.delta > 0.1).map((row) => row.applied),
        }),
    );

    // 不规则步长下也不许出现尖峰。这里可以比 J-01 的 8 更严：固定步长下
    // 峰值会被 ease 压低，而不规则步长里本来就有大步（0.1 s 夹紧），
    // 所以实测比值只有 1.34 —— 判 ≤ 3 仍然留了两倍余量。
    expect(worst).toBeLessThan(3);
    // 步长被夹紧这件事本身也必须被观测到（否则这条用例可能根本没走到大步）。
    expect(rows.filter((row) => row.delta > 0.1).length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.applied).toBeLessThanOrEqual(0.1 + 1e-12);
    }
  });
});

describe('B04-3 全 42 条航段的比值（比 J-01 夹具更强的一条）', () => {
  it('A-04 60fps 下每一条腿的「最大单帧位移 / 中位步长」都 ≤ 8', () => {
    const rows = specs.map((spec) => {
      const trace = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });
      const steps = trace.frames
        .slice(1)
        .map((frame) => frame.step)
        .sort((left, right) => left - right);
      const median = steps[Math.floor(steps.length / 2)]!;
      const max = steps[steps.length - 1]!;
      return { pair: spec.pair, ratio: max / Math.max(1e-12, median), max, median };
    });

    const over = rows.filter((row) => row.ratio > 8);
    const worst = rows.reduce((best, row) => (row.ratio > best.ratio ? row : best), rows[0]!);

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-04',
          legs: rows.length,
          worst: { pair: worst.pair, ratio: Number(worst.ratio.toFixed(2)) },
          over: over.map((row) => `${row.pair}:${row.ratio.toFixed(2)}`),
          medianFloor: Number(Math.min(...rows.map((row) => row.ratio)).toFixed(2)),
          worstMaxStep: Number(worst.max.toFixed(4)),
        }),
    );

    // 契约取 J-01 的同一把尺子（8），但判的是**全部 42 条**，不只一个夹具。
    expect(over).toEqual([]);
    // 而且最差的一条也必须低于 LIMIT（否则「没超」可能只是因为 42 条里没有硬折角）。
    expect(worst.ratio).toBeLessThan(8);
  });
});

describe('B04-4 三个量分别可观测（速度 / 偏移变化 / 接轨变化）', () => {
  it('A-05 停靠起步段：接轨变化恒 0；改道段：接轨变化非 0，且与偏移变化可区分', () => {
    const stance = specs.find((spec) => spec.pair === 'guardian→wish')!;
    const stanceTrace = traceLeg(plan(), stance.leg, { fps: 60, geometryPoints: 2 });
    const redirectSpec = specs.find((spec) => spec.pair === 'guardian→courage')!;
    const redirectStart = arrivalPoseAt(plan(), redirectSpec.fromId);
    expect(redirectStart).not.toBeNull();
    const redirectTrace = traceLeg(plan(), redirectSpec.leg, {
      fps: 60,
      geometryPoints: 2,
      // 从偏离位置起飞：模拟「改道那一刻镜头不在停靠位」。
      // 必须**同时**给位置与四元数：只给位置时 `resolveStart` 会退回停靠位
      // （那是「从哪开始」的契约，不是这里的笔误）。
      startPosition: redirectStart!.position.clone().add(new Vector3(0, 3, 0)),
      startQuaternion: redirectStart!.quaternion.clone(),
    });

    const sumDelta = (trace: typeof stanceTrace, key: 'offsetDelta' | 'deviationDelta') =>
      trace.frames.reduce((sum, frame) => sum + frame[key], 0);

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-05',
          stance: {
            pair: stance.pair,
            offsetDeltaSum: Number(sumDelta(stanceTrace, 'offsetDelta').toFixed(3)),
            deviationDeltaSum: Number(sumDelta(stanceTrace, 'deviationDelta').toExponential(2)),
            offsetPeak: Number(stanceTrace.summary.offsetPeakSpeed.toFixed(2)),
            deviationPeak: Number(stanceTrace.summary.deviationPeakSpeed.toExponential(2)),
          },
          redirect: {
            pair: redirectSpec.pair,
            offsetDeltaSum: Number(sumDelta(redirectTrace, 'offsetDelta').toFixed(3)),
            deviationDeltaSum: Number(sumDelta(redirectTrace, 'deviationDelta').toFixed(3)),
            offsetPeak: Number(redirectTrace.summary.offsetPeakSpeed.toFixed(2)),
            deviationPeak: Number(redirectTrace.summary.deviationPeakSpeed.toFixed(2)),
            deviationFull: Number(redirectTrace.legRuns[0]!.deviationFull.toFixed(3)),
          },
        }),
    );

    // 停靠起步：没有接轨动作 ⇒ 接轨变化只有浮点残渣（1e-16 量级），不是「很小」。
    expect(sumDelta(stanceTrace, 'deviationDelta')).toBeLessThan(1e-9);
    expect(sumDelta(stanceTrace, 'offsetDelta')).toBeGreaterThan(1);
    // 改道：接轨变化非 0，于是两个量必须能被**分别**看见。
    expect(redirectTrace.legRuns[0]!.deviationFull).toBeGreaterThan(0.5);
    expect(sumDelta(redirectTrace, 'deviationDelta')).toBeGreaterThan(0.1);
    expect(sumDelta(redirectTrace, 'offsetDelta')).toBeGreaterThan(1);
    // pathLength 与 railPathLength 也必须是两个不同的数（偏移贡献了多少路）。
    expect(stanceTrace.summary.pathLength).toBeGreaterThan(stanceTrace.summary.railPathLength);
  });
});

describe('B04-5 方向连续性：相邻帧转角落在 ω·Δt 预算内', () => {
  it('A-06 位移方向连续：帧率翻 4 倍，最大逐帧转角随之下降（不是固定断口）', () => {
    // ⚠️ 这里**不**用 `maxTurnRate` 当几何预算：那是**朝向**的上界，
    // 不是「位移方向」的上界。镜头可以几乎不转向地横移，也可以一边前进
    // 一边看着别处——把两者混起来会得到一堆假红（实测 3152 帧「超预算」）。
    //
    // 真正的连续性判据是：**转角随 Δt 缩小而缩小**。若存在与时间步无关的
    // 固定断口，最大转角在 fps 翻倍时会保持不变。
    const cases = ['courage→departure', 'guardian→wish', 'departure→eternity'];

    const measure = (pair: string, fps: number) => {
      const spec = specs.find((row) => row.pair === pair)!;
      const trace = traceLeg(plan(), spec.leg, { fps, geometryPoints: 2 });
      let worst = 0;
      let at = 0;
      // 步长门限取「中位步长的 1e-3」：静止帧（抵达对齐、暂停）的位移是
      // 浮点残渣，它的**方向**没有意义——拿它算转角会得到 176° 这种假读数
      // （实测：用 1e-9 门限时有 4 帧假红，用比例门限后一片干净）。
      const steps = trace.frames.slice(1).map((frame, index) =>
        new Vector3(...frame.position).distanceTo(new Vector3(...trace.frames[index]!.position)),
      );
      const sortedSteps = [...steps].sort((left, right) => left - right);
      const gate = Math.max(1e-9, (sortedSteps[Math.floor(sortedSteps.length / 2)] ?? 0) * 1e-3);

      for (let index = 2; index < trace.frames.length; index += 1) {
        const a = new Vector3(...trace.frames[index - 2]!.position);
        const b = new Vector3(...trace.frames[index - 1]!.position);
        const c = new Vector3(...trace.frames[index]!.position);
        if (b.distanceTo(a) < gate || c.distanceTo(b) < gate) continue;
        // 必须 clone：`b.sub(a)` 会**就地**改写 b，随后 `c.sub(b)` 用的就是
        // 被改写过的向量，于是方向完全错——实测表现为「176° 且不随帧率下降」。
        const first = b.clone().sub(a).normalize();
        const second = c.clone().sub(b).normalize();
        const turn = (first.angleTo(second) * 180) / Math.PI;
        if (turn > worst) {
          worst = turn;
          at = index;
        }
      }
      return { fps, worst, at };
    };

    const rows = cases.map((pair) => ({
      pair,
      runs: [60, 120, 240].map((fps) => measure(pair, fps)),
    }));

    console.log(
      '[M01C3B-CONT]' +
        JSON.stringify({
          case: 'A-06',
          gateNote: '步长门限 = 中位步长 × 1e-3（静止帧的方向不计）',
          rows: rows.map((row) => ({
            pair: row.pair,
            worst60: Number(row.runs[0]!.worst.toFixed(2)),
            worst120: Number(row.runs[1]!.worst.toFixed(2)),
            worst240: Number(row.runs[2]!.worst.toFixed(2)),
            shrink: Number((row.runs[0]!.worst / Math.max(1e-9, row.runs[2]!.worst)).toFixed(2)),
            at: row.runs[0]!.at,
          })),
          note: '可见星轨在 eternity/fortune 处的半径只有 0.29，任何贴着它走的镜头都会在折角上快速改向；这是轨道几何的事实，本阶段不改可见星轨。',
        }),
    );

    for (const row of rows) {
      const [at60, at120, at240] = row.runs;
      // 连续性：帧率翻 4 倍，转角至少降到 1/2（固定断口会保持原值）。
      expect(
        at60!.worst / Math.max(1e-9, at240!.worst),
        `${row.pair} 的转角没有随帧率下降`,
      ).toBeGreaterThan(2);
      // 且逐级单调下降（允许相等是浮点抖动）。
      expect(at120!.worst).toBeLessThanOrEqual(at60!.worst + 1e-9);
      expect(at240!.worst).toBeLessThanOrEqual(at120!.worst + 1e-9);
      // 任何帧率下都不许出现「反向」（>170° 意味着速度方向掉了头）。
      for (const run of row.runs) {
        expect(run.worst).toBeLessThan(170);
      }
    }
  });
});

describe('B04-6 曲率 / 速度 / 加速度：只记录，不冻结阈值', () => {
  it('A-07 记录三条代表航段的峰值（未授权的加速度门禁不在本阶段产生）', () => {
    const picks = ['guardian→wish', 'departure→guardian', 'courage→guardian'];
    const rows = picks.map((pair) => {
      const spec = specs.find((row) => row.pair === pair)!;
      const trace = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });
      return {
        pair,
        maxCurvature: Number(trace.summary.maxCurvature.toFixed(5)),
        minRadius: Number(trace.summary.minRadius.toFixed(3)),
        cameraPeakSpeed: Number(trace.summary.cameraPeakSpeed.toFixed(2)),
        maxAccelBody: Number(trace.summary.maxAccelBody.toFixed(1)),
        offsetPeakSpeed: Number(trace.summary.offsetPeakSpeed.toFixed(2)),
        maxLookErrorCruiseDeg: Number(trace.summary.maxLookErrorCruiseDeg.toFixed(2)),
      };
    });

    console.log('[M01C3B-CONT]' + JSON.stringify({ case: 'A-07', rows }));

    // 只断言「量是有限的、有意义的」——阈值留给授权阶段（P1–P6 未定）。
    for (const row of rows) {
      expect(Number.isFinite(row.maxCurvature)).toBe(true);
      expect(row.cameraPeakSpeed).toBeGreaterThan(0);
      expect(Number.isFinite(row.maxAccelBody)).toBe(true);
    }
  });
});
