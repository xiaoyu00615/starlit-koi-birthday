import { Group, Vector3, type BufferAttribute, type Line } from 'three';

import { createRouteTrail, type RouteTrail } from '../scene/SceneObjects';
import type { StarfieldPalette } from '../starfield/StarfieldConfig';

import { createG10Track } from './G10Track';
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
  update: (elapsed: number, delta?: number) => void;
  /** 当前被点亮的轨段 id（验收用：摄像机应该贴着这些线飞）。 */
  getActiveSegments: () => string[];
  /** 入场引导线是否正在被走（遥测用：入场段没有主轨参数，只有这个标记）。 */
  isEntryActive: () => boolean;
  /**
   * G10 轨道模式：平滑外圈双轨线常显（淡入后恒定亮度，未点击/飞行中/
   * 抵达后都在），同时抑制金轨活跃段高亮与入场引导线，避免点击瞬间
   * 线条突然出现/跳亮。关闭时淡出，恢复 G7 默认视觉。
   */
  setTrackMode: (enabled: boolean) => void;
  /** G10 轨道线状态（验收用：是否常显、当前不透明度、轨道总长）。 */
  getTrackState: () => {
    enabled: boolean;
    opacity: number;
    visible: boolean;
    totalLength: number;
    stationIds: string[];
  };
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

  // G10 双轨线：座位下方的平行双轨（见 G10Track），与金色星轨区分——
  // 金轨是饱和金色单线，轨道是淡香槟色双线；默认不可见（G7 视觉不变），
  // 切到 G10 后淡入常显。几何在创建时一次性建好，运行时只改不透明度。
  const track = createG10Track(plan);
  const downsample = (points: readonly Vector3[]): Vector3[] =>
    points.filter((_, index) => index % 2 === 0 || index === points.length - 1);
  const trackLeft = createRouteTrail(downsample(track.railLeft), palette, {
    color: palette.champagne,
  });
  const trackRight = createRouteTrail(downsample(track.railRight), palette, {
    color: palette.champagne,
  });
  for (const rail of [trackLeft, trackRight]) {
    rail.uniforms.uOpacity.value = 0;
    rail.line.visible = false;
    rail.line.renderOrder = -3;
    group.add(rail.line);
  }

  let activeIds: string[] = [];
  let entryActive = false;
  let idleOpacity = 0.32;
  let activeOpacity = 0.86;
  let trackMode = false;
  // 不透明度阻尼：所有线条亮度变化都渐变，不在点击/切换瞬间跳变。
  let routeOpacityCurrent = idleOpacity;
  let entryOpacityCurrent = idleOpacity * 0.6;
  let activeOpacityCurrent = 0;
  let trackOpacityCurrent = 0;
  const TRACK_OPACITY = 0.62;

  const opacityTargets = () => ({
    route: idleOpacity,
    entry: trackMode ? 0 : entryActive ? activeOpacity * 0.85 : idleOpacity * 0.6,
    active: trackMode ? 0 : activeOpacity,
    track: trackMode ? TRACK_OPACITY : 0,
  });

  const writeOpacity = () => {
    route.uniforms.uOpacity.value = routeOpacityCurrent;
    entry.uniforms.uOpacity.value = entryOpacityCurrent;
    entry.line.visible = entryOpacityCurrent > 0.005;
    for (const [id, entryTrail] of segmentTrails) {
      const active = !trackMode && activeIds.includes(id);
      entryTrail.line.visible = active && activeOpacityCurrent > 0.005;
      entryTrail.trail.uniforms.uOpacity.value = active ? activeOpacityCurrent : 0;
    }
    trackLeft.uniforms.uOpacity.value = trackOpacityCurrent;
    trackRight.uniforms.uOpacity.value = trackOpacityCurrent;
    const trackVisible = trackOpacityCurrent > 0.005;
    trackLeft.line.visible = trackVisible;
    trackRight.line.visible = trackVisible;
  };

  const applyOpacity = () => {
    writeOpacity();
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

  const update = (elapsed: number, delta = 0) => {
    const phase = (elapsed * 0.055) % 1;
    route.uniforms.uPhase.value = phase;
    entry.uniforms.uPhase.value = (elapsed * 0.04) % 1;
    // 轨道线光带缓慢流动（方向感），亮度恒定——常显不闪烁。
    trackLeft.uniforms.uPhase.value = (elapsed * 0.03) % 1;
    trackRight.uniforms.uPhase.value = (elapsed * 0.03) % 1;

    for (const item of segmentTrails.values()) {
      // 活跃轨段上光带跑得更快，读起来就是「这段在通光」。
      item.trail.uniforms.uPhase.value = (elapsed * 0.16) % 1;
    }

    if (delta > 0) {
      const targets = opacityTargets();
      const blend = 1 - Math.exp(-delta * 3.5);
      routeOpacityCurrent += (targets.route - routeOpacityCurrent) * blend;
      entryOpacityCurrent += (targets.entry - entryOpacityCurrent) * blend;
      activeOpacityCurrent += (targets.active - activeOpacityCurrent) * blend;
      trackOpacityCurrent += (targets.track - trackOpacityCurrent) * blend;
      writeOpacity();
    }
  };

  const dispose = () => {
    route.dispose();
    entry.dispose();
    trackLeft.dispose();
    trackRight.dispose();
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
    setTrackMode: (enabled: boolean) => {
      trackMode = enabled;
      applyOpacity();
    },
    getTrackState: () => ({
      enabled: trackMode,
      opacity: trackOpacityCurrent,
      visible: trackLeft.line.visible,
      totalLength: track.totalLength,
      stationIds: track.stations.map((station) => station.id),
    }),
    dispose,
  };
}
