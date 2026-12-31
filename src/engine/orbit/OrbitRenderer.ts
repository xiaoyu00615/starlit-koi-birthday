import { Group, Vector3, type BufferAttribute, type Line } from 'three';

import { createRibbonTrail, createRouteTrail, type RouteTrail } from '../scene/SceneObjects';
import type { StarfieldPalette } from '../starfield/StarfieldConfig';

import { createG10Track } from './G10Track';
import { createG11Track } from './G11Track';
import { createTrackNetwork } from '../camera-core/network';
import { createFigureEightNetwork } from '../camera-core/figureEight';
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
   * 轨道模式（G10 开放链 / G11 闭环）：双轨线常显（淡入后恒定亮度，
   * 未点击/飞行中/抵达后都在），同时抑制金轨活跃段高亮与入场引导线，
   * 避免点击瞬间线条突然出现/跳亮。null 时淡出，恢复 G7 默认视觉；
   * G10↔G11 切换交叉淡入淡出，不跳变。
   */
  setTrackMode: (mode: 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' | null) => void;
  /** G14 终局增亮：拉远/全景时主线与金轨 ribbon 抬到全亮（阻尼渐变）。 */
  setFinaleBoost: (enabled: boolean) => void;
  /** G19 主线生长显现进度 0–1（仅 G19 生效，其余全线可见）。 */
  setSpineReveal: (fraction: number) => void;
  /** ribbon 线宽的屏幕像素基准（设备像素宽高）。 */
  setViewport: (widthPx: number, heightPx: number) => void;
  /** 轨道线状态（验收用：模式、是否常显、当前不透明度、轨道总长、站台顺序）。 */
  getTrackState: () => {
    enabled: boolean;
    mode: 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' | null;
    opacity: number;
    visible: boolean;
    totalLength: number;
    stationIds: string[];
    /** G12 正式画面主线条数（恒为 1；其它模式为双轨 2）。 */
    mainLineCount: number;
    /** G19 主线生长显现进度 0–1（非 G19 恒 1）。 */
    spineReveal: number;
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

  // G10/G11 双轨线：座位下方的平行双轨（见 G10Track/G11Track），与金色
  // 星轨区分——金轨是饱和金色单线，轨道是淡香槟色双线；默认不可见
  // （G7 视觉不变），切到轨道候选后淡入常显。两条轨道几何在创建时
  // 一次性建好，运行时只改不透明度（切换交叉淡变，不跳变）。
  const downsample = (points: readonly Vector3[]): Vector3[] =>
    points.filter((_, index) => index % 2 === 0 || index === points.length - 1);
  const buildRails = (railLeft: readonly Vector3[], railRight: readonly Vector3[]) => {
    const left = createRouteTrail(downsample(railLeft), palette, {
      color: palette.champagne,
    });
    const right = createRouteTrail(downsample(railRight), palette, {
      color: palette.champagne,
    });
    for (const rail of [left, right]) {
      rail.uniforms.uOpacity.value = 0;
      rail.line.visible = false;
      rail.line.renderOrder = -3;
      group.add(rail.line);
    }
    return { left, right };
  };
  const trackG10 = createG10Track(plan);
  const trackG11 = createG11Track(plan);
  const railsByMode = {
    G10: buildRails(trackG10.railLeft, trackG10.railRight),
    G11: buildRails(trackG11.railLeft, trackG11.railRight),
  } as const;
  const trackByMode = { G10: trackG10, G11: trackG11 } as const;
  // G12：正式画面只有一根主线（座位高下方单线，香槟色常显）。
  // 去/回车道是内部概念，正式画面不画，只在开发者调试视图出现。
  const network = createTrackNetwork(plan);
  const mainLine = createRouteTrail(
    downsample([...network.mainLineRenderPoints]),
    palette,
    { color: palette.champagne },
  );
  mainLine.uniforms.uOpacity.value = 0;
  mainLine.line.visible = false;
  mainLine.line.renderOrder = -3;
  group.add(mainLine.line);

  // G14：主线与金轨改屏幕空间 ribbon（恒定像素宽，远距离不发淡；
  // 仍只有一根主线）。G12/G13 继续 1px 线对照，互不影响。
  const mainRibbon = createRibbonTrail(
    downsample([...network.mainLineRenderPoints]),
    palette,
    { color: palette.champagne, widthPx: 2.8 },
  );
  mainRibbon.mesh.visible = false;
  group.add(mainRibbon.mesh);
  const routeRibbon = createRibbonTrail(routePoints, palette, { widthPx: 2.2 });
  routeRibbon.mesh.visible = false;
  routeRibbon.mesh.renderOrder = -4;
  group.add(routeRibbon.mesh);
  // G16：唯一主线 = 连接七星的节点路线脊线（C2 样条），常显；
  // 无外圈主线、无金轨第二根线。车道/交叉帽只在调试视图出现。
  const figureEight = createFigureEightNetwork(plan);
  const spineRibbon = createRibbonTrail(
    [...figureEight.spinePoints],
    palette,
    { widthPx: 2.6 },
  );
  spineRibbon.mesh.visible = false;
  spineRibbon.mesh.renderOrder = -4;
  group.add(spineRibbon.mesh);

  let activeIds: string[] = [];
  let entryActive = false;
  let idleOpacity = 0.32;
  let activeOpacity = 0.86;
  let trackMode: 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' | null = null;
  let finaleBoost = false;
  let spineReveal = 1;
  let finaleBoostCurrent = 0;
  // 不透明度阻尼：所有线条亮度变化都渐变，不在点击/切换瞬间跳变。
  let routeOpacityCurrent = idleOpacity;
  let entryOpacityCurrent = idleOpacity * 0.6;
  let activeOpacityCurrent = 0;
  const trackOpacityCurrent = { G10: 0, G11: 0, G12: 0, G13: 0, G14: 0, G15: 0, G16: 0, G17: 0, G18: 0, G19: 0, G20: 0, G21: 0 };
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
    for (const mode of ['G10', 'G11'] as const) {
      const rails = railsByMode[mode];
      rails.left.uniforms.uOpacity.value = trackOpacityCurrent[mode];
      rails.right.uniforms.uOpacity.value = trackOpacityCurrent[mode];
      const visible = trackOpacityCurrent[mode] > 0.005;
      rails.left.line.visible = visible;
      rails.right.line.visible = visible;
    }
    const mainOpacity = Math.max(trackOpacityCurrent.G12, trackOpacityCurrent.G13);
    mainLine.uniforms.uOpacity.value = mainOpacity;
    mainLine.line.visible = mainOpacity > 0.005;
    // G14 ribbon：主线常态 0.9、终局增亮到 1；金轨常态随 idle
    // 强度，终局抬到 0.95 让全部星轨在全景里读得出来。
    const g14Opacity = Math.max(trackOpacityCurrent.G14, trackOpacityCurrent.G15);
    mainRibbon.uniforms.uOpacity.value = g14Opacity * (0.9 + 0.1 * finaleBoostCurrent);
    mainRibbon.mesh.visible = g14Opacity > 0.005;
    routeRibbon.uniforms.uOpacity.value = trackMode === 'G14' || trackMode === 'G15'
      ? Math.max(routeOpacityCurrent, finaleBoostCurrent * 0.95)
      : 0;
    routeRibbon.mesh.visible = trackMode === 'G14' || trackMode === 'G15';
    route.line.visible = trackMode !== 'G14' && trackMode !== 'G15' && trackMode !== 'G16' && trackMode !== 'G17' && trackMode !== 'G18' && trackMode !== 'G19' && trackMode !== 'G20' && trackMode !== 'G21';
    // G16/G17 脊线常显（终局增亮）；正式画面只有这一根线。
    spineRibbon.uniforms.uOpacity.value = Math.max(trackOpacityCurrent.G16, trackOpacityCurrent.G17, trackOpacityCurrent.G18, trackOpacityCurrent.G19, trackOpacityCurrent.G20, trackOpacityCurrent.G21)
      * (0.95 + 0.05 * finaleBoostCurrent) / 0.62 * 0.95;
    spineRibbon.mesh.visible = Math.max(trackOpacityCurrent.G16, trackOpacityCurrent.G17, trackOpacityCurrent.G18, trackOpacityCurrent.G19, trackOpacityCurrent.G20, trackOpacityCurrent.G21) > 0.005
      && (trackMode !== 'G19' && trackMode !== 'G20' && trackMode !== 'G21' || spineReveal > 0.002);
    spineRibbon.uniforms.uReveal.value = trackMode === 'G19' || trackMode === 'G20' || trackMode === 'G21'
      ? spineReveal * 1.06 - 0.03
      : 1.03;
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
    for (const mode of ['G10', 'G11'] as const) {
      railsByMode[mode].left.uniforms.uPhase.value = (elapsed * 0.03) % 1;
      railsByMode[mode].right.uniforms.uPhase.value = (elapsed * 0.03) % 1;
    }
    mainLine.uniforms.uPhase.value = (elapsed * 0.03) % 1;
    mainRibbon.uniforms.uPhase.value = (elapsed * 0.03) % 1;
    spineRibbon.uniforms.uPhase.value = (elapsed * 0.03) % 1;
    routeRibbon.uniforms.uPhase.value = phase;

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
      for (const mode of ['G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21'] as const) {
        const target = trackMode === mode ? targets.track : 0;
        trackOpacityCurrent[mode] += (target - trackOpacityCurrent[mode]) * blend;
      }
      finaleBoostCurrent += ((finaleBoost ? 1 : 0) - finaleBoostCurrent) * blend;
      writeOpacity();
    }
  };

  const dispose = () => {
    route.dispose();
    entry.dispose();
    for (const mode of ['G10', 'G11'] as const) {
      railsByMode[mode].left.dispose();
      railsByMode[mode].right.dispose();
    }
    mainLine.dispose();
    mainRibbon.dispose();
    routeRibbon.dispose();
    spineRibbon.dispose();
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
    setTrackMode: (mode: 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' | null) => {
      trackMode = mode;
      applyOpacity();
    },
    setFinaleBoost: (enabled: boolean) => {
      finaleBoost = enabled;
    },
    setSpineReveal: (fraction: number) => {
      spineReveal = Math.min(1, Math.max(0, fraction));
      applyOpacity();
    },
    setViewport: (widthPx: number, heightPx: number) => {
      mainRibbon.setViewport(widthPx, heightPx);
      routeRibbon.setViewport(widthPx, heightPx);
      spineRibbon.setViewport(widthPx, heightPx);
    },
    getTrackState: () => {
      if (trackMode === 'G16' || trackMode === 'G17' || trackMode === 'G18' || trackMode === 'G19' || trackMode === 'G20' || trackMode === 'G21') {
        return {
          enabled: true,
          mode: trackMode,
          opacity: Math.max(trackOpacityCurrent.G16, trackOpacityCurrent.G17, trackOpacityCurrent.G18, trackOpacityCurrent.G19, trackOpacityCurrent.G20, trackOpacityCurrent.G21),
          visible: spineRibbon.mesh.visible,
          totalLength: figureEight.spineLength,
          stationIds: [...figureEight.loopOrderIds],
          mainLineCount: 1,
          spineReveal: trackMode === 'G19' || trackMode === 'G20' || trackMode === 'G21' ? spineReveal : 1,
        };
      }
      if (trackMode === 'G12' || trackMode === 'G13' || trackMode === 'G14' || trackMode === 'G15') {
        return {
          enabled: true,
          mode: trackMode,
          opacity: trackOpacityCurrent[trackMode],
          visible: trackMode === 'G14' || trackMode === 'G15' ? mainRibbon.mesh.visible : mainLine.line.visible,
          totalLength: network.totalLength,
          stationIds: [...network.loopOrderIds],
          mainLineCount: 1,
          spineReveal: 1,
        };
      }
      const active = trackMode ? trackByMode[trackMode] : null;
      return {
        enabled: trackMode !== null,
        mode: trackMode,
        opacity: trackMode ? trackOpacityCurrent[trackMode] : 0,
        visible: trackMode ? railsByMode[trackMode].left.line.visible : false,
        totalLength: active ? active.totalLength : 0,
        stationIds: active
          ? trackMode === 'G11'
            ? [...trackG11.loopOrderIds]
            : active.stations.map((station) => station.id)
          : [],
        mainLineCount: trackMode ? 2 : 0,
        spineReveal: 1,
      };
    },
    dispose,
  };
}
