import type { Vector3 } from 'three';

import type { LaneId, TrackNetwork } from './network';
import type { CameraRoute } from './route';

/**
 * G12 开发者调试视图的数据层（纯函数，可单测）。
 *
 * 用户确认：正式画面只有一根主线；开发者调试视图在 Camera Lab
 * 常驻可开关，实时多线（主线/去回车道/观察方向/速度向量/停靠
 * 节点）+ 实时数据（速度/加速度/jerk/角速度/角加速度/曲率/
 * 弧长/状态），支持 JSON 快照导出。本模块只产出数据：
 * - `buildDebugGeometry`：多线几何（主线/车道/停靠标记）；
 * - `buildDebugSnapshot`：一帧的全部量测 → JSON 可序列化对象；
 * - `serializeDebugSnapshot`：导出文本（下载/复制共用）。
 * 渲染（debugRenderer.ts）与面板只消费这里的数据，不另算一套。
 */

export type DebugGeometry = {
  mainLine: readonly Vector3[];
  outboundLane: readonly Vector3[];
  returnLane: readonly Vector3[];
  dockMarkers: Array<{
    id: string;
    lane: LaneId;
    position: Vector3;
  }>;
};

export function buildDebugGeometry(network: TrackNetwork): DebugGeometry {
  return {
    mainLine: network.mainLineRenderPoints,
    outboundLane: network.lanePoints.outbound,
    returnLane: network.lanePoints.return,
    dockMarkers: network.nodes.flatMap((node) => [
      { id: node.id, lane: 'outbound' as LaneId, position: node.outbound.position.clone() },
      { id: node.id, lane: 'return' as LaneId, position: node.return.position.clone() },
    ]),
  };
}

export type DebugSnapshotInput = {
  candidateId: string;
  phase: string;
  traveling: boolean;
  paused: boolean;
  targetStationId: string | null;
  lane: LaneId | null;
  direction: 1 | -1 | null;
  position: Vector3;
  forward: Vector3;
  velocity: Vector3;
  accel: Vector3;
  jerk: Vector3;
  angularVelocity: Vector3;
  angularAccel: Vector3;
  angularJerk: Vector3;
  curvature: number;
  /** 路线弧长位置 d 与路线总长（u）。 */
  arcPosition: number;
  routeLength: number;
  /** 主线弧长坐标 s（投影，u）。 */
  mainArcPosition: number | null;
  lateralOffset: number | null;
  progress: number;
  durationSeconds: number;
  remainingSeconds: number;
  route: CameraRoute | null;
  network: TrackNetwork | null;
  /** G17 速度-时间曲线与贝塞尔分段（调试可视化，缺省 null）。 */
  speedCurve?: ReadonlyArray<{
    t: number;
    distance: number;
    speed: number;
    targetSpeed: number;
  }> | null;
  bezier?: {
    shape: { x1: number; x2: number; gateFraction: number; peakScale: number };
    peakRatio: number;
    segments: ReadonlyArray<{
      start: number;
      end: number;
      peakSpeed: number;
      startGate: number;
      endGate: number;
    }>;
  } | null;
  /** G17 速度感实时量（FOV/banking/星尘，舞台层填入）。 */
  speedFeel?: {
    fovDeg: number;
    fovDeltaDeg: number;
    bankDeg: number;
    dustFlow: number;
    speedNorm: number;
  } | null;
};

export type DebugSnapshot = {
  kind: 'memoria-camera-debug';
  version: 1;
  candidateId: string;
  phase: string;
  traveling: boolean;
  paused: boolean;
  targetStationId: string | null;
  lane: LaneId | null;
  direction: 1 | -1 | null;
  position: [number, number, number];
  forward: [number, number, number];
  speed: number;
  velocity: [number, number, number];
  accel: number;
  accelVector: [number, number, number];
  jerk: number;
  jerkVector: [number, number, number];
  angularSpeedDeg: number;
  angularVelocityDeg: [number, number, number];
  angularAccelDeg: number;
  angularJerkDeg: number;
  curvature: number;
  turnRadius: number | null;
  arcPosition: number;
  routeLength: number;
  mainArcPosition: number | null;
  lateralOffset: number | null;
  progress: number;
  durationSeconds: number;
  remainingSeconds: number;
  route: {
    length: number;
    lane: LaneId;
    direction: 1 | -1;
    turnaround: boolean;
    intermediateIds: readonly string[];
    laneDeviation: number;
    maxMainOffset: number;
    pieces: Array<{ kind: string; length: number; stopAtEnd: boolean }>;
  } | null;
  speedCurve: ReadonlyArray<{
    t: number;
    distance: number;
    speed: number;
    targetSpeed: number;
  }> | null;
  bezier: DebugSnapshotInput['bezier'];
  speedFeel: DebugSnapshotInput['speedFeel'];
  network: {
    totalLength: number;
    laneOffset: number;
    minRadius: number;
    maxCurvature: number;
    mainlineDeviation: number;
    selfClearance: { main: number; outbound: number; return: number };
    loopOrderIds: readonly string[];
    nodes: Array<{
      id: string;
      s: number;
      outboundDockDistance: number;
      returnDockDistance: number;
    }>;
  } | null;
};

const DEG = 180 / Math.PI;

function tuple(v: Vector3): [number, number, number] {
  return [v.x, v.y, v.z];
}

function round(value: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function buildDebugSnapshot(input: DebugSnapshotInput): DebugSnapshot {
  const route = input.route;
  const network = input.network;
  return {
    kind: 'memoria-camera-debug',
    version: 1,
    candidateId: input.candidateId,
    phase: input.phase,
    traveling: input.traveling,
    paused: input.paused,
    targetStationId: input.targetStationId,
    lane: input.lane,
    direction: input.direction,
    position: tuple(input.position),
    forward: tuple(input.forward),
    speed: round(input.velocity.length()),
    velocity: tuple(input.velocity),
    accel: round(input.accel.length()),
    accelVector: tuple(input.accel),
    jerk: round(input.jerk.length()),
    jerkVector: tuple(input.jerk),
    angularSpeedDeg: round(input.angularVelocity.length() * DEG, 4),
    angularVelocityDeg: tuple(input.angularVelocity.clone().multiplyScalar(DEG)),
    angularAccelDeg: round(input.angularAccel.length() * DEG, 4),
    angularJerkDeg: round(input.angularJerk.length() * DEG, 4),
    curvature: round(input.curvature),
    turnRadius: input.curvature > 1e-9 ? round(1 / input.curvature, 4) : null,
    arcPosition: round(input.arcPosition, 4),
    routeLength: round(input.routeLength, 4),
    mainArcPosition: input.mainArcPosition === null ? null : round(input.mainArcPosition, 4),
    lateralOffset: input.lateralOffset === null ? null : round(input.lateralOffset, 4),
    progress: round(input.progress, 6),
    durationSeconds: round(input.durationSeconds, 4),
    remainingSeconds: round(input.remainingSeconds, 4),
    speedCurve: input.speedCurve
      ? input.speedCurve.map((point) => ({
          t: round(point.t, 4),
          distance: round(point.distance, 3),
          speed: round(point.speed, 3),
          targetSpeed: round(point.targetSpeed, 3),
        }))
      : null,
    bezier: input.bezier ?? null,
    speedFeel: input.speedFeel ?? null,
    route: route
      ? {
          length: round(route.length, 4),
          lane: route.lane,
          direction: route.direction,
          turnaround: route.turnaround,
          intermediateIds: route.intermediateIds,
          laneDeviation: round(route.laneDeviation, 6),
          maxMainOffset: round(route.maxMainOffset, 4),
          pieces: route.pieces.map((piece) => ({
            kind: piece.kind,
            length: round(piece.length, 4),
            stopAtEnd: piece.stopAtEnd,
          })),
        }
      : null,
    network: network
      ? {
          totalLength: round(network.totalLength, 4),
          laneOffset: network.laneOffset,
          minRadius: round(network.minRadius, 4),
          maxCurvature: round(network.maxCurvature, 6),
          mainlineDeviation: round(network.mainlineDeviation, 6),
          selfClearance: {
            main: round(network.selfClearance.main, 4),
            outbound: round(network.selfClearance.outbound, 4),
            return: round(network.selfClearance.return, 4),
          },
          loopOrderIds: network.loopOrderIds,
          nodes: network.nodes.map((node) => ({
            id: node.id,
            s: round(node.s, 4),
            outboundDockDistance: round(node.outbound.dockDistance, 4),
            returnDockDistance: round(node.return.dockDistance, 4),
          })),
        }
      : null,
  };
}

export function serializeDebugSnapshot(snapshot: DebugSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}
