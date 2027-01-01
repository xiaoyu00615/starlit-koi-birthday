import {
  CAMERA_TUNING,
  type CameraTuning,
} from '../../../../engine/camera/CameraConfig';
import type { CameraDebugInput } from '../../../../engine/camera/CameraDebugGeometry';
import {
  CAMERA_LAB_STORAGE_KEY,
  parseLabTuning,
} from '../../../../engine/camera/CameraLab';
import type { PathCandidateId } from '../../../../engine/camera/CameraPathCandidates';
import type {
  CameraSnapshot,
  StarfieldStage,
} from '../../../../engine/starfield/StarfieldStage';

/** Lab 共享常量与小工具（G22 模块化拆分自 CameraLabPanel）。 */

export type Tone = 'overlay' | 'path' | 'travel' | 'look' | 'plan';

export type LabMetrics = ReturnType<StarfieldStage['getLabMetrics']>;

export const PATH_CHOICES: Array<{ id: PathCandidateId; label: string }> = [
  { id: 'G2', label: 'G2 连续伴轨（对照）' },
  { id: 'G4', label: 'G4 等弧长样条' },
  { id: 'G5', label: 'G5 样条+前视弦' },
  { id: 'G7', label: 'G7 电影式独立路径（正式默认）' },
  { id: 'G8', label: 'G8 外圈变速（实验）' },
  { id: 'G9', label: 'G9 全程外圈·边飞边转（实验）' },
  { id: 'G10', label: 'G10 轨道过山车（实验）' },
  { id: 'G11', label: 'G11 少弯折轨道（实验）' },
  { id: 'G12', label: 'G12 新摄影机核心（实验）' },
  { id: 'G13', label: 'G13 随机图案·边飞边转（实验）' },
  { id: 'G14', label: 'G14 终局拉起·出发即动（实验）' },
  { id: 'G15', label: 'G15 无尖角图案·终局拉起（实验）' },
  { id: 'G16', label: 'G16 八字回程·沿节点路线（实验）' },
  { id: 'G17', label: 'G17 贝塞尔变速·大角度速度感（实验）' },
  { id: 'G18', label: 'G18 关键逻辑修复·星旋入场（实验）' },
  { id: 'G19', label: 'G19 空星空入场·首星渐入（实验）' },
  { id: 'G20', label: 'G20 完成后直飞·入场前移·图案美学（实验）' },
  { id: 'G21', label: 'G21 单向前行·终局展示·进入登录·图案四方案（实验）' },
  { id: 'G22', label: 'G22 随机不重复线路·行星节点（实验·最新）' },
];

export const GROUPS: { title: string; keys: string[] }[] = [
  { title: '镜头', keys: ['fov'] },
  // speedShaping = 方案 A 曲率自适应速度（0 = 关闭）。放在「速度」组里，
  // 因为它的效果就是「急弯降速、直道不变」。
  { title: '速度 / 时长', keys: ['cruiseSpeed', 'speedShaping', 'minDuration', 'maxDuration'] },
  { title: '前视', keys: ['lookAhead.base', 'lookAhead.speedGain', 'lookAhead.min', 'lookAhead.max', 'lookAhead.maxChord'] },
  { title: '朝向', keys: ['orientation.maxTurnRate', 'orientation.damping'] },
  { title: '伴轨', keys: ['companion.midPullBack', 'companion.midRise', 'companion.midLateral', 'companion.edge'] },
  { title: '抵达几何（刷新后生效）', keys: ['arrivalDistance', 'arrivalRise'] },
];

export function readStoredTuning(): CameraTuning {
  if (typeof localStorage === 'undefined') {
    return CAMERA_TUNING;
  }
  const stored = localStorage.getItem(CAMERA_LAB_STORAGE_KEY);
  if (!stored) {
    return CAMERA_TUNING;
  }
  const parsed = parseLabTuning(stored);
  return parsed.rejected.length === 0 ? parsed.tuning : CAMERA_TUNING;
}

export function toDebugInput(snapshot: CameraSnapshot): CameraDebugInput {
  return {
    position: snapshot.position,
    forward: snapshot.forward,
    lookTarget: snapshot.lookTarget,
    pathForward: snapshot.pathForward,
    travelDirection: snapshot.travelDirection,
    lookErrorDeg: snapshot.lookErrorDeg,
    headingErrorDeg: snapshot.headingErrorDeg,
    angularSpeedDeg: snapshot.angularSpeedDeg,
    speed: snapshot.speed,
    phase: snapshot.paused ? 'paused' : snapshot.phase,
    progress: snapshot.progress,
  };
}

