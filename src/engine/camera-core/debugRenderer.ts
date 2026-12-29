import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  Points,
  PointsMaterial,
  Vector3,
} from 'three';

import { buildDebugGeometry } from './debug';
import type { TrackNetwork } from './network';

/**
 * G12 开发者调试视图渲染层（Camera Lab 常驻可开关）。
 *
 * 正式画面只有一根主线；开启调试后额外显示：
 * - 主线（香槟）、去程车道（粉）、回程车道（绿）；
 * - 观察方向射线（青）、速度向量（黄）；
 * - 去/回停靠节点标记（粉/绿点）。
 * 静态线几何预建一次；动态射线/向量用预分配缓冲原地更新，
 * 关闭时整组不可见、零视觉干扰。
 */
export type CameraDebugRenderer = {
  group: Group;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  update: (position: Vector3, forward: Vector3, velocity: Vector3) => void;
  dispose: () => void;
};

function lineFromPoints(points: readonly Vector3[], color: number, opacity: number): Line {
  const positions = new Float32Array(points.length * 3);
  points.forEach((point, index) => {
    positions[index * 3] = point.x;
    positions[index * 3 + 1] = point.y;
    positions[index * 3 + 2] = point.z;
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  const material = new LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const line = new Line(geometry, material);
  line.renderOrder = 20;
  line.frustumCulled = false;
  return line;
}

function dynamicLine(color: number): { line: Line; attribute: BufferAttribute } {
  const positions = new Float32Array(6);
  const geometry = new BufferGeometry();
  const attribute = new BufferAttribute(positions, 3);
  geometry.setAttribute('position', attribute);
  const material = new LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const line = new Line(geometry, material);
  line.renderOrder = 21;
  line.frustumCulled = false;
  return { line, attribute };
}

export function createCameraDebugRenderer(network: TrackNetwork): CameraDebugRenderer {
  const group = new Group();
  group.name = 'memoria-camera-debug';
  group.visible = false;

  const geometry = buildDebugGeometry(network);
  const downsample = (points: readonly Vector3[]): Vector3[] =>
    points.filter((_, index) => index % 2 === 0 || index === points.length - 1);

  group.add(lineFromPoints(downsample(geometry.mainLine), 0xf2d8a7, 0.9));
  group.add(lineFromPoints(downsample(geometry.outboundLane), 0xff7eb6, 0.85));
  group.add(lineFromPoints(downsample(geometry.returnLane), 0x6fe3a5, 0.85));

  for (const lane of ['outbound', 'return'] as const) {
    const markers = geometry.dockMarkers.filter((marker) => marker.lane === lane);
    const positions = new Float32Array(markers.length * 3);
    markers.forEach((marker, index) => {
      positions[index * 3] = marker.position.x;
      positions[index * 3 + 1] = marker.position.y;
      positions[index * 3 + 2] = marker.position.z;
    });
    const markerGeometry = new BufferGeometry();
    markerGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    const points = new Points(
      markerGeometry,
      new PointsMaterial({
        color: lane === 'outbound' ? 0xff7eb6 : 0x6fe3a5,
        size: 0.55,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    );
    points.renderOrder = 21;
    points.frustumCulled = false;
    group.add(points);
  }

  const lookRay = dynamicLine(0x53d8fb);
  const velocityRay = dynamicLine(0xffd166);
  group.add(lookRay.line);
  group.add(velocityRay.line);

  let enabled = false;
  const scratch = new Vector3();

  return {
    group,
    setEnabled: (next: boolean) => {
      enabled = next;
      group.visible = next;
    },
    isEnabled: () => enabled,
    update: (position: Vector3, forward: Vector3, velocity: Vector3) => {
      if (!enabled) return;
      // 观察方向射线：固定长度 14u。
      scratch.copy(position).addScaledVector(forward, 14);
      lookRay.attribute.setXYZ(0, position.x, position.y, position.z);
      lookRay.attribute.setXYZ(1, scratch.x, scratch.y, scratch.z);
      lookRay.attribute.needsUpdate = true;
      // 速度向量：长度 = 速度 × 0.8s（静止时退化为点）。
      scratch.copy(position).addScaledVector(velocity, 0.8);
      velocityRay.attribute.setXYZ(0, position.x, position.y, position.z);
      velocityRay.attribute.setXYZ(1, scratch.x, scratch.y, scratch.z);
      velocityRay.attribute.needsUpdate = true;
    },
    dispose: () => {
      group.traverse((child) => {
        const mesh = child as Line | Points;
        mesh.geometry?.dispose();
        const material = mesh.material as LineBasicMaterial | PointsMaterial | undefined;
        material?.dispose();
      });
      group.clear();
    },
  };
}
