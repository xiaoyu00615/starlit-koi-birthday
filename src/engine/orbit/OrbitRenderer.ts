import { Group, type Line } from 'three';

import { createRouteTrail, type RouteTrail } from '../scene/SceneObjects';
import type { StarfieldPalette } from '../starfield/StarfieldConfig';

import { sampleSegmentPoints, segmentsCovering, type OrbitPlan } from './OrbitPlan';

export type OrbitRenderer = {
  group: Group;
  /** 高亮一段轨道（uFrom→uTo 覆盖到的所有可见轨段）；传 null 全部熄灭。 */
  setActive: (uFrom: number, uTo: number) => void;
  clearActive: () => void;
  /** 闲置态亮度。穿梭时由舞台抬亮被激活的那几段。 */
  setIntensity: (idle: number, active: number) => void;
  update: (elapsed: number) => void;
  /** 当前被点亮的轨段 id（验收用：摄像机应该贴着这些线飞）。 */
  getActiveSegments: () => string[];
  dispose: () => void;
};

const ROUTE_SAMPLES = 520;
const SEGMENT_SAMPLES = 72;

/**
 * 星轨渲染。
 *
 * 画的就是 `OrbitPlan.curve`——**摄像机取位用的同一条曲线**。
 * 上一版这里用 `buildRouteCurve` 单独画一条，摄像机却按 `buildTravelCurve`
 * 飞另一条，只能靠肉眼判断「像不像沿着轨道」，无法用数值验收。
 *
 * 结构：整条轨道一条暗线 + 每两颗相邻星之间一条可点亮的高亮线。
 * 高亮线在创建时一次性建好，运行时只切 `visible`，不重建几何体。
 */
export function createOrbitRenderer(plan: OrbitPlan, palette: StarfieldPalette): OrbitRenderer {
  const group = new Group();
  group.name = 'memoria-orbit';

  const routePoints = sampleSegmentPoints(plan, 0, 1, ROUTE_SAMPLES);
  const route = createRouteTrail(routePoints, palette);
  route.uniforms.uOpacity.value = 0.32;
  group.add(route.line);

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
  let idleOpacity = 0.32;
  let activeOpacity = 0.86;

  const applyOpacity = () => {
    route.uniforms.uOpacity.value = idleOpacity;
    for (const [id, entry] of segmentTrails) {
      const active = activeIds.includes(id);
      entry.line.visible = active;
      entry.trail.uniforms.uOpacity.value = active ? activeOpacity : 0;
    }
  };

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

    for (const entry of segmentTrails.values()) {
      // 活跃轨段上光带跑得更快，读起来就是「这段在通光」。
      entry.trail.uniforms.uPhase.value = (elapsed * 0.16) % 1;
    }
  };

  const dispose = () => {
    route.dispose();
    for (const entry of segmentTrails.values()) {
      entry.trail.dispose();
    }
    segmentTrails.clear();
    group.clear();
  };

  applyOpacity();

  return {
    group,
    setActive,
    clearActive,
    setIntensity,
    update,
    getActiveSegments: () => [...activeIds],
    dispose,
  };
}
