import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { pickNodeAt, projectNodes, type ProjectedNode } from './StarNodeInteraction';

const WIDTH = 1200;
const HEIGHT = 800;

/** 一台看向 −Z、位于原点的相机（three 的默认约定）。 */
function createCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(55, WIDTH / HEIGHT, 0.1, 2000);
  camera.position.set(0, 0, 0);
  camera.lookAt(new Vector3(0, 0, -1));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

function node(id: string, x: number, y: number, z: number) {
  return { id, position: new Vector3(x, y, z) };
}

function projected(overrides: Partial<ProjectedNode> & { id: string }): ProjectedNode {
  return {
    x: 0,
    y: 0,
    radius: 20,
    depth: 10,
    visible: true,
    ...overrides,
  };
}

describe('projectNodes：世界坐标 → 屏幕坐标', () => {
  it('正前方的节点投影到画面中心', () => {
    const [result] = projectNodes(createCamera(), [node('center', 0, 0, -20)], WIDTH, HEIGHT);

    expect(result?.visible).toBe(true);
    expect(result?.x).toBeCloseTo(WIDTH / 2, 3);
    expect(result?.y).toBeCloseTo(HEIGHT / 2, 3);
    expect(result?.depth).toBeCloseTo(20, 3);
  });

  it('右侧的节点 x 更大，上方的节点 y 更小（屏幕 y 向下）', () => {
    const [right] = projectNodes(createCamera(), [node('right', 4, 0, -20)], WIDTH, HEIGHT);
    const [up] = projectNodes(createCamera(), [node('up', 0, 4, -20)], WIDTH, HEIGHT);

    expect(right!.x).toBeGreaterThan(WIDTH / 2);
    expect(up!.y).toBeLessThan(HEIGHT / 2);
  });

  it('相机背后的节点一律不可见，且不产生屏幕坐标', () => {
    const [behind] = projectNodes(createCamera(), [node('behind', 0, 0, 12)], WIDTH, HEIGHT);

    expect(behind?.visible).toBe(false);
    expect(behind?.x).toBe(-9999);
    expect(behind?.y).toBe(-9999);
    expect(behind?.radius).toBe(0);
  });

  it('贴在相机平面上的节点也判为不可见（避免镜像到屏幕上）', () => {
    const [near] = projectNodes(createCamera(), [node('near', 0, 0, -0.2)], WIDTH, HEIGHT);
    expect(near?.visible).toBe(false);
  });

  it('画面外的节点可见标记为 false，但坐标是真实投影', () => {
    const [outside] = projectNodes(createCamera(), [node('outside', 40, 0, -20)], WIDTH, HEIGHT);

    expect(outside?.visible).toBe(false);
    expect(outside?.x).toBeGreaterThan(WIDTH);
    expect(outside?.radius).toBeGreaterThan(0);
  });

  it('命中半径随距离衰减，并被上下限夹住', () => {
    const [near] = projectNodes(createCamera(), [node('near', 0, 0, -3)], WIDTH, HEIGHT);
    const [far] = projectNodes(createCamera(), [node('far', 0, 0, -600)], WIDTH, HEIGHT);

    expect(near!.radius).toBeGreaterThan(far!.radius);
    expect(near!.radius).toBeLessThanOrEqual(76);
    expect(far!.radius).toBeGreaterThanOrEqual(15);
  });

  it('自定义命中参数生效', () => {
    const [result] = projectNodes(createCamera(), [node('n', 0, 0, -20)], WIDTH, HEIGHT, {
      minRadius: 5,
      maxRadius: 8,
    });

    expect(result!.radius).toBeGreaterThanOrEqual(5);
    expect(result!.radius).toBeLessThanOrEqual(8);
  });

  it('保持输入顺序与 id 一一对应', () => {
    const inputs = [node('a', 0, 0, -10), node('b', 2, 0, -10), node('c', -2, 0, -10)];
    const results = projectNodes(createCamera(), inputs, WIDTH, HEIGHT);

    expect(results.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('pickNodeAt：命中测试', () => {
  it('点中圆心返回该节点', () => {
    const nodes = [projected({ id: 'a', x: 100, y: 100, radius: 30 })];
    expect(pickNodeAt(nodes, 100, 100)).toBe('a');
  });

  it('点在圆外返回 null', () => {
    const nodes = [projected({ id: 'a', x: 100, y: 100, radius: 30 })];
    expect(pickNodeAt(nodes, 200, 200)).toBeNull();
  });

  it('边界上（相对距离 = 1）算命中', () => {
    const nodes = [projected({ id: 'a', x: 100, y: 100, radius: 30 })];
    expect(pickNodeAt(nodes, 130, 100)).toBe('a');
  });

  it('两圆重叠时取相对距离更小的那个（远处的小星也点得中）', () => {
    const nodes = [
      projected({ id: 'big', x: 100, y: 100, radius: 80 }),
      projected({ id: 'small', x: 110, y: 100, radius: 12 }),
    ];

    // 点在小星圆心上：到 big 的相对距离 0.125，到 small 是 0。
    expect(pickNodeAt(nodes, 110, 100)).toBe('small');
    // 点在 big 圆心稍外：small 已出圈。
    expect(pickNodeAt(nodes, 60, 100)).toBe('big');
  });

  it('不可见节点不参与命中，哪怕鼠标正好在上面', () => {
    const nodes = [
      projected({ id: 'hidden', x: 100, y: 100, radius: 40, visible: false }),
      projected({ id: 'shown', x: 400, y: 400, radius: 40 }),
    ];

    expect(pickNodeAt(nodes, 100, 100)).toBeNull();
  });

  it('半径为 0 的节点不参与命中', () => {
    const nodes = [projected({ id: 'zero', x: 100, y: 100, radius: 0 })];
    expect(pickNodeAt(nodes, 100, 100)).toBeNull();
  });

  it('空集合返回 null', () => {
    expect(pickNodeAt([], 0, 0)).toBeNull();
  });

  it('完全相同的两个候选时结果稳定（不会随机漂移）', () => {
    const nodes = [
      projected({ id: 'first', x: 100, y: 100, radius: 30 }),
      projected({ id: 'second', x: 100, y: 100, radius: 30 }),
    ];

    const results = new Set(Array.from({ length: 20 }, () => pickNodeAt(nodes, 100, 100)));
    expect(results.size).toBe(1);
  });
});
