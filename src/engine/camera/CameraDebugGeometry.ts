/**
 * Camera Lab 的**调试几何**：把「镜头此刻的位姿」画成可读的线条与标记。
 *
 * 为什么单独一个纯模块、而不是在场景里加一组 three 对象：
 * 1. 叠加层要能随时关掉并且**不保留逐帧计算**——纯函数没有生命周期，
 *    关掉就是不再调用；
 * 2. 「投影到屏幕」这一步是唯一会出错的地方（点在相机背后会被翻折到
 *    画面上），把它做成纯函数就能用假投影器逐条断言；
 * 3. 生产构建里这套东西根本不存在（面板只在开发模式挂载）。
 *
 * 只画**真实的量**：镜头位置、实际视线、实际前进方向、前视目标、路径标向。
 * 不画「理想曲线上的点」——那会让人误以为镜头就在那条线上。
 */

export type DebugTone = 'camera' | 'forward' | 'look' | 'path' | 'travel';

export type DebugSegment = {
  a: [number, number];
  b: [number, number];
  tone: DebugTone;
};

export type DebugMarker = {
  at: [number, number];
  tone: DebugTone;
};

export type DebugLabel = {
  at: [number, number];
  text: string;
  tone: DebugTone;
};

export type DebugOverlay = {
  /** 画在**最前面**的短线（视线 / 路径标向 / 前视 / 前进方向）。 */
  segments: DebugSegment[];
  markers: DebugMarker[];
  labels: DebugLabel[];
};

/** 世界坐标 → 屏幕像素；落在相机背后时返回 null。 */
export type DebugProjector = (point: [number, number, number]) => [number, number] | null;

/**
 * 只取本模块要用的字段，不依赖 `StarfieldStage` 的快照类型。
 *
 * 这样这个模块能在没有 three、没有 DOM 的环境里被完整测试，
 * 也不会因为舞台快照多一个字段就编译失败。
 */
export type CameraDebugInput = {
  position: [number, number, number];
  forward: [number, number, number];
  lookTarget: [number, number, number];
  pathForward: [number, number, number];
  travelDirection: [number, number, number] | null;
  lookErrorDeg: number;
  headingErrorDeg: number | null;
  angularSpeedDeg: number | null;
  speed: number;
  phase: string;
  progress: number;
};

export type CameraDebugOptions = {
  /**
   * 镜头在屏幕上的锚点（主点）。
   *
   * **必须由调用方给**：镜头永远投影不出自己——它就在主点上，视图空间 z = 0，
   * 比近裁剪面还近。真浏览器里 `project(camera.position)` 恒为 null，
   * 曾经因此整层一条线都不画（单测用假投影器时看不出来）。
   * 面板传视口中心，与 three 的投影约定一致。
   */
  anchor: [number, number];
  /** 方向线的世界长度（世界单位）。 */
  forwardLength?: number;
  /** 是否画「路径标向」与「实际前进方向」这两条对照线。 */
  showPath?: boolean;
  showTravel?: boolean;
  showLook?: boolean;
};

const DEFAULT_LENGTH = 8;
/** 十字准星的臂长（屏幕像素）。 */
const CROSSHAIR_ARM = 7;

function addScaled(
  origin: [number, number, number],
  direction: [number, number, number],
  length: number,
): [number, number, number] {
  return [
    origin[0] + direction[0] * length,
    origin[1] + direction[1] * length,
    origin[2] + direction[2] * length,
  ];
}

/**
 * 从锚点指向某个世界方向的屏幕线段。
 *
 * 端点投影不出来（方向朝后）就整条丢掉——不做「背后翻折」，
 * 那是另一种假象，比不画更糟。
 */
function castFrom(
  from: [number, number],
  to: [number, number] | null,
  tone: DebugTone,
  segments: DebugSegment[],
): [number, number] | null {
  if (to === null) {
    return null;
  }
  segments.push({ a: from, b: to, tone });
  return to;
}

export function buildCameraDebug(
  input: CameraDebugInput,
  project: DebugProjector,
  options: CameraDebugOptions,
): DebugOverlay {
  const length = options.forwardLength ?? DEFAULT_LENGTH;
  const segments: DebugSegment[] = [];
  const markers: DebugMarker[] = [];
  const labels: DebugLabel[] = [];
  const anchor = options.anchor;

  // 实际视线**不画线**：镜头看向哪里，哪里就落在主点上，线段长度恒为 0。
  // 画成十字准星才诚实——那是「屏幕上哪个点代表镜头前方」，不是一条方向线。
  segments.push({ a: [anchor[0] - CROSSHAIR_ARM, anchor[1]], b: [anchor[0] + CROSSHAIR_ARM, anchor[1]], tone: 'camera' });
  segments.push({ a: [anchor[0], anchor[1] - CROSSHAIR_ARM], b: [anchor[0], anchor[1] + CROSSHAIR_ARM], tone: 'camera' });
  markers.push({ at: anchor, tone: 'camera' });
  labels.push({ at: [anchor[0] + CROSSHAIR_ARM, anchor[1] + CROSSHAIR_ARM], text: '实际朝向', tone: 'camera' });

  if (options.showPath !== false) {
    const pathEnd = castFrom(anchor, project(addScaled(input.position, input.pathForward, length)), 'path', segments);
    if (pathEnd) {
      markers.push({ at: pathEnd, tone: 'path' });
      labels.push({ at: pathEnd, text: '路径标向', tone: 'path' });
    }
  }

  if (options.showTravel !== false && input.travelDirection) {
    const travelEnd = castFrom(
      anchor,
      project(addScaled(input.position, input.travelDirection, length)),
      'travel',
      segments,
    );
    if (travelEnd) {
      markers.push({ at: travelEnd, tone: 'travel' });
      labels.push({ at: travelEnd, text: '前进方向', tone: 'travel' });
    }
  }

  if (options.showLook !== false) {
    const look = project(input.lookTarget);
    if (look) {
      // 前视目标连着主点：长度就是「前视误差」在屏幕上的直观读数。
      // 收敛到位时这条线会缩成 0 长度（目标就在正前方），这正是它该有的样子。
      segments.push({ a: anchor, b: look, tone: 'look' });
      markers.push({ at: look, tone: 'look' });
      labels.push({ at: look, text: `前视目标 ${input.lookErrorDeg.toFixed(1)}°`, tone: 'look' });
    }
  }

  return { segments, markers, labels };
}

/** 面板上的数值读数：与叠加层同一份输入，避免「图上一套、数字一套」。 */
export function buildCameraReadout(input: CameraDebugInput): { label: string; value: string }[] {
  const deg = (value: number | null, digits = 1): string =>
    value === null ? '—' : `${value.toFixed(digits)}°`;

  return [
    { label: '阶段', value: input.phase },
    { label: '进度', value: `${(input.progress * 100).toFixed(0)}%` },
    { label: '速度', value: `${input.speed.toFixed(1)} u/s` },
    { label: '前视误差', value: deg(input.lookErrorDeg) },
    { label: '航向误差', value: deg(input.headingErrorDeg) },
    { label: '角速度', value: deg(input.angularSpeedDeg, 0) },
  ];
}
