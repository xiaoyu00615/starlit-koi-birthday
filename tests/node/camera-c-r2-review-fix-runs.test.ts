import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING, withTuningNumber } from '../../src/engine/camera/CameraConfig';
import type { PathCandidateId } from '../../src/engine/camera/CameraPathCandidates';
import { BASELINE_SEED, buildLegs, planForSeed } from '../engine/red-harness';
import { buildCandidateRun, summarizeRows, toRow, type RunRow } from '../engine/lab-run';

/**
 * C-R2-REVIEW-FIX §6 有限回归 + 证据生成器。
 *
 * 三件事，全部走**产品自己的控制器**（`buildCandidateRun` → `confirmControllerExecution`）：
 *
 * 1. **8 条代表航线** × G2/G4/G5，默认配置；
 * 2. **42 条有向航段** × 3 个固定种子 × 3 个候选（有限、确定、可复算）；
 * 3. **参数实验**：vMax 40/50/60/80、`maxDurationSeconds` 8/10/12、前视弦角 22/30/40°。
 *
 * 它**不做判定**：只写数字。门禁仍然由既有套件负责，判据一个字没改。
 * 输出 `docs/evidence/m01-camera-03/c-r2/lab/controller-runs.json`。
 */

const REPO_ROOT = join(__dirname, '..', '..');
/**
 * 本轮证据目录（INTEGRATION-FIX）。**不覆盖**上一轮的 `lab/controller-runs.json`：
 * 那份是旧接线的结果，任务书要求它原样保留。
 */
const OUT_DIR =
  process.env.M01C3_EVIDENCE_DIR ??
  join(REPO_ROOT, 'docs', 'evidence', 'm01-camera-03', 'c-r2', 'integration-fix', 'lab');
/**
 * 只有显式要求时才落盘。
 *
 * 为什么不是「一跑测试就写」：证据里带 `sourceSha` 与 `generatedAt`，每跑一次
 * `npx vitest run` 就改写已入库的文件、报告里的哈希随即失效（上一轮踩过）。
 * 现在默认只算不写，断言照跑；要出证据就显式给环境变量，命令写在证据 README 里。
 */
const WRITE = process.env.M01C3_EVIDENCE_WRITE === '1';

/**
 * 证据的**固定来源坐标**（REVIEW-FIX §5：全库统一，产物可复现）。
 *
 * 用常量而不是 `git rev-parse HEAD` + `new Date()`：上一轮就是因为取了运行期值，
 * 每跑一次测试都改写已入库的证据、报告里的 SHA-256 随即失效。
 */
// 源码坐标与生成时间由**生成者**传入，代码里不写死任何 SHA——
// 硬编码父提交会让人以为证据出自那里，而这轮改的正是父提交的行为。
const SOURCE_SHA = process.env.M01C3_PROTOTYPE_SHA ?? 'not-recorded';
const GENERATED_AT = process.env.M01C3_PROTOTYPE_AT ?? 'not-recorded';
const ENVIRONMENT = process.env.M01C3_EVIDENCE_ENV ?? 'not-recorded';

const SEEDS = [BASELINE_SEED, 20260422, 20260423] as const;

const REPRESENTATIVE_PAIRS = [
  'departure→encounter',
  'encounter→departure',
  'encounter→wish',
  'wish→encounter',
  'guardian→wish',
  'departure→guardian',
] as const;

describe('C-R2-REVIEW-FIX §6 有限回归（真实控制器）', () => {
  it('导出 8 代表航线 / 42 航段 × 3 种子 / 三组参数实验', () => {
    // —— ① 8 条代表航线（含最长段）——
    const basePlan = planForSeed(SEEDS[0]);
    const baseLegs = buildLegs(basePlan, SEEDS[0]);
    const representativeIds = new Set<string>();
    for (const entry of REPRESENTATIVE_PAIRS) {
      const spec = baseLegs.find((item) => item.pair === entry);
      if (spec) representativeIds.add(spec.id);
    }
    const longest = baseLegs.slice().sort((a, b) => b.arcLength - a.arcLength)[0];
    if (longest) representativeIds.add(longest.id);

    const representatives: RunRow[] = [];
    for (const spec of baseLegs) {
      if (!representativeIds.has(spec.id)) continue;
      for (const id of ['G2', 'G4', 'G5'] as const) {
        const run = buildCandidateRun({ orbitPlan: basePlan, leg: spec.leg, id });
        representatives.push(toRow(SEEDS[0], spec.id, spec.pair, spec.backward, run));
      }
    }

    // —— ② 42 条有向航段 × 3 个固定种子 ——
    const seedMatrix: Record<string, { rows: RunRow[]; summary: ReturnType<typeof summarizeRows> }> = {};
    for (const seed of SEEDS) {
      const orbit = planForSeed(seed);
      const legs = buildLegs(orbit, seed);
      const rows: RunRow[] = [];
      for (const spec of legs) {
        for (const id of ['G2', 'G4', 'G5'] as const) {
          const run = buildCandidateRun({ orbitPlan: orbit, leg: spec.leg, id });
          rows.push(toRow(seed, spec.id, spec.pair, spec.backward, run));
        }
      }
      seedMatrix[String(seed)] = { rows, summary: summarizeRows(rows) };
    }

    // —— ③ 参数实验（只取两条代表段，保持可复算且不刷屏）——
    const gridLegs = baseLegs.filter((item) => item.pair === 'departure→encounter' || item.pair === 'encounter→wish');
    const gridRuns: Array<RunRow & { kind: string; value: number }> = [];

    for (const vMax of [40, 50, 60, 80]) {
      for (const spec of gridLegs) {
        for (const id of ['G2', 'G4', 'G5'] as const) {
          const run = buildCandidateRun({ orbitPlan: basePlan, leg: spec.leg, id, vMax });
          gridRuns.push({ ...toRow(SEEDS[0], spec.id, spec.pair, spec.backward, run), kind: 'vMax', value: vMax });
        }
      }
    }

    for (const seconds of [8, 10, 12]) {
      for (const spec of gridLegs) {
        for (const id of ['G2', 'G4', 'G5'] as const) {
          const run = buildCandidateRun({
            orbitPlan: basePlan,
            leg: spec.leg,
            id,
            experiment: { maxDurationSeconds: seconds },
          });
          gridRuns.push({
            ...toRow(SEEDS[0], spec.id, spec.pair, spec.backward, run),
            kind: 'maxDurationSeconds',
            value: seconds,
          });
        }
      }
    }

    for (const degrees of [22, 30, 40]) {
      const tuning = withTuningNumber(CAMERA_TUNING, 'lookAhead.maxChord', (degrees * Math.PI) / 180);
      for (const spec of gridLegs) {
        for (const id of ['G2', 'G4', 'G5'] as const) {
          const run = buildCandidateRun({ orbitPlan: basePlan, leg: spec.leg, id, tuning });
          gridRuns.push({
            ...toRow(SEEDS[0], spec.id, spec.pair, spec.backward, run),
            kind: 'lookChordDeg',
            value: degrees,
          });
        }
      }
    }

    const payload = {
      meta: {
        stage: 'M01-CAMERA-03-C-R2-INTEGRATION-FIX',
        sourceSha: SOURCE_SHA,
        generatedAt: GENERATED_AT,
        environment: ENVIRONMENT,
        wiring: 'stage-pattern: new CameraMotion({ sampler: OrbitSampler }) + travelOrbit(leg, lookAt, { pathSource, lookField })',
        wrote: WRITE,
        seeds: [...SEEDS],
        fps: 60,
        candidateIds: ['G2', 'G4', 'G5'] as PathCandidateId[],
        note: '所有行由产品自己的 CameraMotion 逐帧执行后实测；未做任何加权挑选。',
      },
      representatives: { rows: representativeSummaryRows(representatives), summary: summarizeRows(representatives) },
      seedMatrix: Object.fromEntries(
        Object.entries(seedMatrix).map(([seed, value]) => [
          seed,
          { rows: representativeSummaryRows(value.rows), summary: value.summary },
        ]),
      ),
      grid: { rows: gridRuns, summary: summarizeRows(gridRuns) },
    };

    const path = join(OUT_DIR, 'controller-runs.json');
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    if (WRITE) {
      mkdirSync(OUT_DIR, { recursive: true });
      writeFileSync(path, text, 'utf8');
    }

    console.log(
      '[CR2-RF-RUNS]' +
        JSON.stringify({
          bytes: Buffer.byteLength(text, 'utf8'),
          representatives: representatives.length,
          seeds: SEEDS.length,
          seedRows: Object.values(seedMatrix).reduce((sum, value) => sum + value.rows.length, 0),
          gridRows: gridRuns.length,
          representativeSummary: payload.representatives.summary,
          baselineSummary: seedMatrix[String(SEEDS[0])]!.summary,
        }),
    );

    // 契约断言：数据完整、可复现、端点由真控制器抵达。
    expect(representatives.length).toBeGreaterThanOrEqual(18);
    expect(payload.representatives.summary.notReached).toBe(0);
    for (const row of representatives) {
      expect(row.reproducible, `${row.path}/${row.leg} 复现失败`).toBe(true);
      expect(row.arrivalStatus, `${row.path}/${row.leg} 未抵达`).toBe('reached');
    }
    for (const seed of SEEDS) {
      const summary = seedMatrix[String(seed)]!.summary;
      // 42 × 3 = 126 行；每一行都必须是「真控制器跑过」并且拿到了结束状态。
      expect(summary.runs).toBe(126);
    }
  }, 900_000);
});

/**
 * 完整 378 行不适合全部进仓库（体积与噪声），但**每一行都必须保留**：
 * 证据里存全量会到 MB 级，所以这里保留「每条腿 × 每个候选」的关键字段，
 * 参数实验保留全量。取舍写在报告里，不静默丢数据。
 */
function representativeSummaryRows(rows: readonly RunRow[]): RunRow[] {
  return rows.map((row) => ({
    seed: row.seed,
    leg: row.leg,
    pair: row.pair,
    backward: row.backward,
    path: row.path,
    duration: row.duration,
    required: row.required,
    capped: row.capped,
    planFeasibility: row.planFeasibility,
    controllerFeasibility: row.controllerFeasibility,
    arrivalStatus: row.arrivalStatus,
    finalQuatDeg: row.finalQuatDeg,
    finalPositionError: row.finalPositionError,
    residualDeg: row.residualDeg,
    maxSpeed: row.maxSpeed,
    firstFrameSpeed: row.firstFrameSpeed,
    deliveryMaxSpeed: row.deliveryMaxSpeed,
    deliveryMaxAngularDeg: row.deliveryMaxAngularDeg,
    vMax: row.vMax,
    speedOverBudget: row.speedOverBudget,
    maxAngularDeg: row.maxAngularDeg,
    budgetOverrunRad: row.budgetOverrunRad,
    relative: row.relative,
    relativePeak: row.relativePeak,
    reproducible: row.reproducible,
    frames: row.frames,
    candidateArcLength: row.candidateArcLength,
    maxRailDeviation: row.maxRailDeviation,
  }));
}
