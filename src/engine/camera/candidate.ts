/**
 * 摄影机候选分类（G22 模块化）：候选 id 与家族判断的单一事实源。
 * 此前各文件散写 `id === 'G13' || id === 'G14' || ...` 长链，
 * 新增候选要改十几处且容易漏；现在只改这里的集合。
 */

export type PathCandidateId =
  | 'G2' | 'G4' | 'G5' | 'G7' | 'G8' | 'G9' | 'G10' | 'G11'
  | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18'
  | 'G19' | 'G20' | 'G21' | 'G22';

export const PATH_CANDIDATE_IDS: readonly PathCandidateId[] = [
  'G2', 'G4', 'G5', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13',
  'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
];

/** 新摄影机核心候选（CameraCoreController 执行）。 */
const CORE: ReadonlySet<string> = new Set([
  'G12', 'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);
/** 随机/设计图案候选（节点坐标由图案生成）。 */
const PATTERN: ReadonlySet<string> = new Set([
  'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);
/** 空星空入场候选。 */
const ENTRY: ReadonlySet<string> = new Set(['G19', 'G20', 'G21', 'G22']);
/** 八字网络候选（无外圈，沿节点路线）。 */
const FIGURE_EIGHT: ReadonlySet<string> = new Set([
  'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);
/** 终点近停靠候选。 */
const TERMINAL_DOCK: ReadonlySet<string> = new Set(['G18', 'G19', 'G20', 'G21', 'G22']);
/** G20 飞行管线家族（入场前移/贝塞尔/终局延后展示）。 */
const G20_FAMILY: ReadonlySet<string> = new Set(['G20', 'G21', 'G22']);
/** 简化流程候选：只向前、终局 hover、进入登录（G21 定稿，G22 继承）。 */
const FORWARD_ONLY: ReadonlySet<string> = new Set(['G21', 'G22']);
/** 终局增亮候选。 */
const FINALE_BOOST: ReadonlySet<string> = new Set([
  'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);
/** 温和鼠标视差候选。 */
const GENTLE_SWAY: ReadonlySet<string> = new Set([
  'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);
/** 主线常显的轨道模式候选。 */
const TRACK_MODE: ReadonlySet<string> = new Set([
  'G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22',
]);

export const isCoreCandidate = (id: string): boolean => CORE.has(id);
export const isPatternCandidate = (id: string): boolean => PATTERN.has(id);
export const isEntryCandidate = (id: string): boolean => ENTRY.has(id);
export const isFigureEightCandidate = (id: string): boolean => FIGURE_EIGHT.has(id);
export const isTerminalDockCandidate = (id: string): boolean => TERMINAL_DOCK.has(id);
export const isG20FamilyCandidate = (id: string): boolean => G20_FAMILY.has(id);
export const isForwardOnlyCandidate = (id: string): boolean => FORWARD_ONLY.has(id);
export const isFinaleBoostCandidate = (id: string): boolean => FINALE_BOOST.has(id);
export const isGentleSwayCandidate = (id: string): boolean => GENTLE_SWAY.has(id);
export const isTrackModeCandidate = (id: string): boolean => TRACK_MODE.has(id);

/** 图案变体映射（候选 → generateStarPattern variant）。 */
export function patternVariantFor(
  id: string,
): 'g13' | 'g15' | 'g17' | 'g18' | 'g20' | 'g21' | 'g22' | null {
  switch (id) {
    case 'G22': return 'g22';
    case 'G21': return 'g21';
    case 'G20': return 'g20';
    case 'G18':
    case 'G19': return 'g18';
    case 'G17': return 'g17';
    case 'G15':
    case 'G16': return 'g15';
    case 'G13':
    case 'G14': return 'g13';
    default: return null;
  }
}
