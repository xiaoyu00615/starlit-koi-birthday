import { Group, Vector3, type BufferAttribute, type Line } from 'three';

import { createRouteTrail, type RouteTrail } from '../scene/SceneObjects';
import type { StarfieldPalette } from '../starfield/StarfieldConfig';

import { sampleSegmentPoints, segmentsCovering, type OrbitPlan } from './OrbitPlan';

export type OrbitRenderer = {
  group: Group;
  /** 高亮一段轨道（uFrom→uTo 覆盖到的所有可见轨段）；传 null 全部熄灭。 */
  setActive: (uFrom: number, uTo: number) => void;
  clearActive: () => void;
  /** 入场引导线是否处于「正在被走」的亮度。 */
  setEntryActive: (active: boolean) => void;
  /**
   * 重画入场引导线的端点。
   *
   * 首次入场途中改选别的星时，镜头是从**当前位置**飞向新目标的，
   * 所以画出来的线也必须换成「当前位置 → 新目标停靠位」。
   * 只改 `CameraMotion` 的终点不够——那会让画面上的线和镜头的路径分家。
   */
  setEntry: (from: Vector3, to: Vector3) => void;
  /** 复原成计划里的默认引导线（全景机位 → 第一颗星）。 */
  resetEntry: () => void;
  /** 当前画出来的引导线顶点（与摄像机采样逐点一致，验收用）。 */
  getEntryPoints: () => [number, number, number][];
  /** 当前画出来的引导线两个端点（逐帧遥测用，不分配整条折线）。 */
  getEntryEndpoints: () => { from: [number, number, number]; to: [number, number, number] };
  /** 闲置态亮度。穿梭时由舞台抬亮被激活的那几段。 */
  setIntensity: (idle: number, active: number) => void;
  update: (elapsed: number) => void;
  /** 当前被点亮的轨段 id（验收用：摄像机应该贴着这些线飞）。 */
  getActiveSegments: () => string[];
  /** 入场引导线是否正在被走（遥测用：入场段没有主轨参数，只有这个标记）。 */
  isEntryActive: () => boolean;
  dispose: () => void;
};

const ROUTE_SAMPLES = 520;
const SEGMENT_SAMPLES = 72;
/** 入场引导线的采样数：它是直线，不需要很密，但要有足够顶点让光带流动。 */
const ENTRY_SAMPLES = 64;

/**
 * 星轨渲染。
 *
 * 画的就是 `OrbitPlan.curve`——**摄像机取位用的同一条曲线**。
 * 上一版这里用 `buildRouteCurve` 单独画一条，摄像机却按 `buildTravelCurve`
 * 飞另一条，只能靠肉眼判断「像不像沿着轨道」，无法用数值验收。
 *
 * 结构：整条轨道一条暗线 + 每两颗相邻星之间一条可点亮的高亮线 +
 * 一条更淡的**入场引导线**（全景机位 → 第一颗星）。三者在创建时一次性
 * 建好，运行时只切 `visible` / 改 `uOpacity`，不重建几何体。
 */
export function createOrbitRenderer(plan: OrbitPlan, palette: StarfieldPalette): OrbitRenderer {
  const group = new Group();
  group.name = 'memoria-orbit';

  const routePoints = sampleSegmentPoints(plan, 0, 1, ROUTE_SAMPLES);
  const route = createRouteTrail(routePoints, palette);
  route.uniforms.uOpacity.value = 0.32;
  group.add(route.line);

  // 入场引导线：默认是「全景机位 → 第一颗星停靠位」的直线。
  // 摄像机在第一段飞行里就走这条线，所以它必须**可见**——
  // 否则观者看到的是「镜头凭空飘进来」，而不是「沿一条路进场」。
  //
  // 顶点数固定（ENTRY_SAMPLES + 1），改道时**原地改写这批顶点**而不是重建几何：
  // 一来每帧零分配、没有旧几何残留；二来「反复改道」不可能留下上一条线的碎片。
  const entryPoints: Vector3[] = [];
  for (let index = 0; index <= ENTRY_SAMPLES; index += 1) {
    entryPoints.push(new Vector3());
  }
  const entry = createRouteTrail(entryPoints, palette);
  entry.uniforms.uOpacity.value = 0.18;
  entry.line.renderOrder = -5;
  group.add(entry.line);

  const entryAttribute = entry.line.geometry.getAttribute('position') as BufferAttribute;
  const entryScratch = new Vector3();

  const writeEntry = (from: Vector3, to: Vector3) => {
    for (let index = 0; index <= ENTRY_SAMPLES; index += 1) {
      entryScratch.lerpVectors(from, to, index / ENTRY_SAMPLES);
      entryAttribute.setXYZ(index, entryScratch.x, entryScratch.y, entryScratch.z);
    }
    entryAttribute.needsUpdate = true;
  };

  writeEntry(plan.entry.from, plan.entry.to);

  const segmentTrails = new Map<string, { trail: RouteTrail; line: Line }>();

  for (const segment of plan.segments) {
    const points = sampleSegmentPoints(plan, segment.uStart, segment.uEnd, SEGMENT_SAMPLES);
    const trail = createRouteTrail(points, palette);
    trail.uniforms.uOpacity.value = 0;
    trail.line.visible = false;
    trail.line.renderOrder = -4;
    group.add(trail.line);
    segmentTrails.set(segment.id, { trail, line: trail.line });
  }

  let activeIds: string[] = [];
  let entryActive = false;
  let idleOpacity = 0.32;
  let activeOpacity = 0.86;

  const applyOpacity = () => {
    route.uniforms.uOpacity.value = idleOpacity;
    // 引导线比主轨更淡：它是「进门的路」，不该和主轨争视觉重量；
    // 正在走这一段时抬亮，读起来就是「这条路正在被踩亮」。
    entry.uniforms.uOpacity.value = entryActive ? activeOpacity * 0.85 : idleOpacity * 0.6;
    for (const [id, entryTrail] of segmentTrails) {
      const active = activeIds.includes(id);
      entryTrail.line.visible = active;
      entryTrail.trail.uniforms.uOpacity.value = active ? activeOpacity : 0;
    }
  };

  const setEntryActive = (active: boolean) => {
    entryActive = active;
    applyOpacity();
  };

  const setEntry = (from: Vector3, to: Vector3) => {
    writeEntry(from, to);
  };

  const resetEntry = () => {
    writeEntry(plan.entry.from, plan.entry.to);
  };

  const getEntryPoints = (): [number, number, number][] => {
    const points: [number, number, number][] = [];

    for (let index = 0; index <= ENTRY_SAMPLES; index += 1) {
      points.push([
        entryAttribute.getX(index),
        entryAttribute.getY(index),
        entryAttribute.getZ(index),
      ]);
    }

    return points;
  };

  const getEntryEndpoints = (): {
    from: [number, number, number];
    to: [number, number, number];
  } => ({
    from: [entryAttribute.getX(0), entryAttribute.getY(0), entryAttribute.getZ(0)],
    to: [
      entryAttribute.getX(ENTRY_SAMPLES),
      entryAttribute.getY(ENTRY_SAMPLES),
      entryAttribute.getZ(ENTRY_SAMPLES),
    ],
  });

  const setActive = (uFrom: number, uTo: number) => {
    activeIds = segmentsCovering(plan, uFrom, uTo).map((segment) => segment.id);
    applyOpacity();
  };

  const clearActive = () => {
    activeIds = [];
    applyOpacity();
  };

  const setIntensity = (nextIdle: number, nextActive: number) => {
    idleOpacity = nextIdle;
    activeOpacity = nextActive;
    applyOpacity();
  };

  const update = (elapsed: number) => {
    const phase = (elapsed * 0.055) % 1;
    route.uniforms.uPhase.value = phase;
    entry.uniforms.uPhase.value = (elapsed * 0.04) % 1;

    for (const item of segmentTrails.values()) {
      // 活跃轨段上光带跑得更快，读起来就是「这段在通光」。
      item.trail.uniforms.uPhase.value = (elapsed * 0.16) % 1;
    }
  };

  const dispose = () => {
    route.dispose();
    entry.dispose();
    for (const item of segmentTrails.values()) {
      item.trail.dispose();
    }
    segmentTrails.clear();
    group.clear();
  };

  applyOpacity();

  return {
    group,
    setActive,
    clearActive,
    setEntryActive,
    setEntry,
    resetEntry,
    getEntryPoints,
    getEntryEndpoints,
    setIntensity,
    update,
    getActiveSegments: () => [...activeIds],
    isEntryActive: () => entryActive,
    dispose,
  };
}
