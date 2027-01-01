import type { Vector3 } from 'three';

import type { OrbitPlan } from '../../orbit/OrbitPlan';
import type { TrackNetwork } from '../network';

/**
 * 图案模块类型层（G22 模块化拆分）：只放类型，不放生成逻辑。
 * 旧导入路径 `camera-core/pattern` 由 barrel 转出，调用方不变。
 */

export type StarPatternVariant = 'g13' | 'g15' | 'g17' | 'g18' | 'g20' | 'g21' | 'g22';

/** G21 设计图案方案（四方案探索，未定版；G22 随机家族之一）。 */
export type G21PatternStyle = 'enso' | 'dipper' | 'koi' | 'vortex';

export type StarPattern = {
  seed: number;
  /** 尝试次数（1 = 第一组就合格）。 */
  attempts: number;
  /** 节点 id → 图案位置（访问顺序即传入顺序）。 */
  positions: ReadonlyMap<string, Vector3>;
  /** 图案金轨计划（访问顺序锚点）。 */
  plan: OrbitPlan;
  /** 图案主线/双车道/停靠网络（与摄影机共用）。 */
  network: TrackNetwork;
  /** G20 美学评分（多候选择优结果；旧变体无此字段）。 */
  aesthetics?: PatternAesthetics;
  /** G21 图案方案 id（仅 g21 变体）。 */
  patternStyle?: G21PatternStyle;
  /** G22 随机线路信息（家族/参数/指纹；旧变体无此字段）。 */
  route?: {
    family: PatternFamily;
    familyLabel: string;
    params: Record<string, number>;
    fingerprint: string;
  };
  metrics: {
    minSeparation: number;
    totalCurvature: number;
    directionReversals: number;
    minRadius: number;
    selfClearance: number;
    dockDistanceMin: number;
    dockDistanceMax: number;
    mainlineLength: number;
    /** 顶点最小内角（3D，度）：越小越尖。 */
    minInteriorDeg: number;
    /** 顶点最小俯视内角（XZ 投影，度）：截图里看到的尖角口径。 */
    minTopInteriorDeg: number;
    /** 相邻弦最大转角（度）= 180 − 最小内角（同口径）。 */
    maxChordTurnDeg: number;
    /** 金轨任意 2u 窗口内切向最大转角（度）：转角集中度。 */
    goldMaxTurn2uDeg: number;
    /** 金轨最小转弯半径（u）= 1/曲率峰值。 */
    goldMinRadius: number;
    /** 图案 x 跨度（u）：横向张开程度。 */
    xSpan: number;
    /** 图案 y 跨度（u）：高低起伏程度。 */
    ySpan: number;
    /** 相邻弦俯视航向摆幅（度）：路线左右摆动幅度。 */
    headingSwingDeg: number;
    /** 相邻弦俯仰角摆幅（度）：路线上下起伏幅度。 */
    pitchSwingDeg: number;
    /** 航向转向反转次数：≥1 = S 弯（左右都弯）。 */
    headingReversals: number;
    /** 俯视航向总转角（度，展开累计 |Δheading|）：G18 星旋约 209–240。 */
    totalHeadingChangeDeg: number;
    /** 相邻弦转角总和（度）：全程弯曲总量。 */
    totalChordTurnDeg: number;
    /** 图案 z 跨度（u）：俯视纵深张开程度（G18 星旋成面）。 */
    zSpan: number;
  };
};


export type PatternFamily = 'golden-spiral' | 'galaxy-arm' | 'crescent' | 'constellation' | 'spiral' | G21PatternStyle;

export type PatternAesthetics = {
  /** 总分 0–100。 */
  score: number;
  family: PatternFamily;
  /** 参与择优的候选数（硬约束通过者）。 */
  candidates: number;
  parts: {
    spacing: number;
    rhythm: number;
    composition: number;
    balance: number;
    clearance: number;
    elevation: number;
  };
  chordCv: number;
  turnMeanDeg: number;
  turnCv: number;
  aspectRatio: number;
  segmentClearance: number;
};

