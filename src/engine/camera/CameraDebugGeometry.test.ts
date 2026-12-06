import { describe, expect, it } from 'vitest';

import {
  buildCameraDebug,
  buildCameraReadout,
  type CameraDebugInput,
  type DebugProjector,
} from './CameraDebugGeometry';

/**
 * 调试几何：唯一会出错的地方是「投影到屏幕」。
 *
 * 第一条约束是被真浏览器打出来的：**镜头永远投影不出自己**。
 * 视图空间里 `camera.position` 的 z 恒为 0，比近裁剪面还近，
 * 于是「以镜头位置为起点的线」在真机上一条都画不出来——而假投影器
 * 会老老实实返回坐标，单测照样全绿。所以这里有一条专门的负对照：
 * 投影器对镜头位置返回 null，其余线仍然必须画出来。
 *
 * 第二条：点在相机背后时投影会翻折到画面上，那是叠加层最典型的假象
 * （明明在身后的前视点被画到前方，看起来像「镜头在看别处」）。
 * 不可投影的端点必须**整条丢掉**，而不是画到边界或镜像位置。
 */

const INPUT: CameraDebugInput = {
  position: [0, 0, 0],
  forward: [0, 0, -1],
  lookTarget: [0, 0, -6],
  pathForward: [0.2, 0, -1],
  travelDirection: [0.4, 0, -1],
  lookErrorDeg: 1.5,
  headingErrorDeg: 7,
  angularSpeedDeg: 42,
  speed: 12,
  phase: 'traveling',
  progress: 0.4,
};

/** 只保留「前方」（z<0）的点，其余当作在相机背后。 */
const frontOnly: DebugProjector = (point) =>
  point[2] < 0 ? [point[0] * 10 + 100, point[1] * 10 + 100] : null;
const allVisible: DebugProjector = (point) => [point[0] * 10 + 100, point[1] * 10 + 100];

/** 面板传的是视口中心；测试里随便给一个已知值。 */
const ANCHOR: [number, number] = [640, 360];

const tones = (overlay: ReturnType<typeof buildCameraDebug>) => overlay.segments.map((s) => s.tone);

describe('调试几何：只画真实的量', () => {
  it('默认画出准星、路径标向、前进方向、前视目标', () => {
    const overlay = buildCameraDebug(INPUT, allVisible, { anchor: ANCHOR });

    // 两条准星臂 + 三条对照线。
    expect(overlay.segments).toHaveLength(5);
    expect(tones(overlay)).toEqual(['camera', 'camera', 'path', 'travel', 'look']);
    expect(overlay.markers.map((m) => m.tone).sort()).toEqual(
      ['camera', 'look', 'path', 'travel'].sort(),
    );
  });

  it('镜头位置投影不出来（真浏览器里的恒真条件）时，对照线照样画', () => {
    // 这一条就是那次「叠加层一条线都不画」的回归测试：
    // 投影器专门对镜头自己返回 null，行为必须与能投影时完全一致。
    const cameraInvisible: DebugProjector = (point) =>
      point[0] === 0 && point[1] === 0 && point[2] === 0 ? null : allVisible(point);

    const overlay = buildCameraDebug(INPUT, cameraInvisible, { anchor: ANCHOR });

    expect(tones(overlay)).toContain('path');
    expect(tones(overlay)).toContain('travel');
    expect(tones(overlay)).toContain('look');
  });

  it('准星画在锚点上：镜头在屏幕上的位置由调用方给，不由投影算', () => {
    const overlay = buildCameraDebug(INPUT, allVisible, { anchor: ANCHOR });
    const [horizontal, vertical] = overlay.segments;

    // 两条臂以锚点为中心、水平与垂直各一条。
    expect(horizontal?.a[1]).toBe(ANCHOR[1]);
    expect(horizontal?.b[1]).toBe(ANCHOR[1]);
    expect(vertical?.a[0]).toBe(ANCHOR[0]);
    expect(vertical?.b[0]).toBe(ANCHOR[0]);
    // 对称：锚点在两臂中点。
    expect((horizontal!.a[0] + horizontal!.b[0]) / 2).toBe(ANCHOR[0]);
    expect((vertical!.a[1] + vertical!.b[1]) / 2).toBe(ANCHOR[1]);

    // 所有对照线都从锚点出发。
    for (const segment of overlay.segments.slice(2)) {
      expect(segment.a).toEqual(ANCHOR);
    }
  });

  it('前视目标在相机背后时整条连线丢掉，准星不受影响', () => {
    const behind: CameraDebugInput = { ...INPUT, lookTarget: [0, 0, 6] };
    const overlay = buildCameraDebug(behind, frontOnly, { anchor: ANCHOR });

    expect(overlay.segments.some((s) => s.tone === 'look')).toBe(false);
    expect(overlay.markers.some((m) => m.tone === 'look')).toBe(false);
    expect(overlay.labels.some((l) => l.text.startsWith('前视目标'))).toBe(false);
    // 一个点失效不该让整层消失。
    expect(overlay.segments.filter((s) => s.tone === 'camera')).toHaveLength(2);
  });

  it('所有点都投影不出来时只剩准星，读数仍在', () => {
    const overlay = buildCameraDebug(INPUT, () => null, { anchor: ANCHOR });

    expect(tones(overlay)).toEqual(['camera', 'camera']);
    expect(buildCameraReadout(INPUT).length).toBeGreaterThan(0);
  });

  it('三个开关能分别摘掉对应分支（关闭时不留下无意义渲染）', () => {
    const overlay = buildCameraDebug(INPUT, allVisible, {
      anchor: ANCHOR,
      showPath: false,
      showTravel: false,
      showLook: false,
    });

    expect(tones(overlay)).toEqual(['camera', 'camera']);
  });

  it('没有前进方向（入场 / 收尾段）时不画虚线，也不报错', () => {
    const overlay = buildCameraDebug({ ...INPUT, travelDirection: null }, allVisible, {
      anchor: ANCHOR,
    });

    expect(overlay.segments.some((s) => s.tone === 'travel')).toBe(false);
    expect(overlay.segments.some((s) => s.tone === 'path')).toBe(true);
  });

  it('方向线长度可调，端点就是 position + direction × length', () => {
    const short = buildCameraDebug(INPUT, allVisible, { anchor: ANCHOR, forwardLength: 2 });
    const long = buildCameraDebug(INPUT, allVisible, { anchor: ANCHOR, forwardLength: 8 });

    const shortPath = short.segments.find((s) => s.tone === 'path');
    const longPath = long.segments.find((s) => s.tone === 'path');

    // 投影器把 x/y 放大 10 并平移 100，所以端点 = position + dir·len 投过去。
    expect(shortPath?.b).toEqual([0.2 * 2 * 10 + 100, 0 + 100]);
    expect(longPath?.b).toEqual([0.2 * 8 * 10 + 100, 0 + 100]);
  });
});

describe('数值读数', () => {
  it('缺值显示为「—」，不伪装成 0', () => {
    const rows = buildCameraReadout({ ...INPUT, headingErrorDeg: null, angularSpeedDeg: null });
    const byLabel = new Map(rows.map((row) => [row.label, row.value]));

    expect(byLabel.get('航向误差')).toBe('—');
    expect(byLabel.get('角速度')).toBe('—');
    expect(byLabel.get('前视误差')).toBe('1.5°');
  });

  it('读数与叠加层同源（同一份输入）', () => {
    const rows = buildCameraReadout(INPUT);
    const byLabel = new Map(rows.map((row) => [row.label, row.value]));

    expect(byLabel.get('速度')).toBe('12.0 u/s');
    expect(byLabel.get('进度')).toBe('40%');
    expect(byLabel.get('阶段')).toBe('traveling');
  });
});
