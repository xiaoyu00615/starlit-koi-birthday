import { CAMERA_BUILD_TAG, type PathCandidateId } from '../../../../engine/camera/CameraPathCandidates';
import type { StarfieldStage } from '../../../../engine/starfield/StarfieldStage';

type PlanView = ReturnType<StarfieldStage['getPlanView']>;

/** Lab 调试叠加层绘制（G22 模块化拆分自 CameraLabPanel）。 */

export const TONE_COLORS: Record<string, string> = {
  camera: '#ffffff',
  forward: '#7ff0ff',
  path: '#8d9bff',
  travel: '#ffcf70',
  look: '#ff8fd0',
};

/**
 * 俯视轨迹图（内嵌小图）。
 *
 * 主画布本来就是**真实场景里的摄像机视角**，这一块补的是「镜头在轨道上的
 * 哪个位置、朝哪看」。两张图并排，才不会被一次俯视图骗过去——俯视图看不出
 * 姿态迟滞，真实视角看不出全局位置。
 */
export function drawPlanInset(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: PlanView,
  pathId: PathCandidateId,
): void {
  const size = Math.min(260, Math.max(180, Math.round(Math.min(width, height) * 0.3)));
  const pad = 16;
  // 放**左下角**：右侧 280px 是面板本体，放右下会被它整块盖住
  // （第一版就是这样，截图里只剩一条边）。
  const left = pad;
  const top = height - size - pad;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 10, 22, 0.86)';
  ctx.fillRect(left, top, size, size);
  ctx.strokeStyle = 'rgba(140, 170, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, size - 1, size - 1);

  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of view.rail) {
    xs.push(x);
    ys.push(y);
  }
  if (view.path) {
    for (const [x, y] of view.path) {
      xs.push(x);
      ys.push(y);
    }
  }
  for (const star of view.stars) {
    xs.push(star.x);
    ys.push(star.y);
  }
  xs.push(view.camera.x);
  ys.push(view.camera.y);

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = Math.min((size - 26) / Math.max(1e-3, maxX - minX), (size - 26) / Math.max(1e-3, maxY - minY));
  const cx = left + size / 2;
  const cy = top + size / 2;
  const worldCx = (minX + maxX) / 2;
  const worldCy = (minY + maxY) / 2;
  const project = (x: number, y: number): [number, number] => [cx + (x - worldCx) * scale, cy + (y - worldCy) * scale];

  const stroke = (points: Array<[number, number]>, color: string, lineWidth: number): void => {
    if (points.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    const first = project(points[0]![0], points[0]![1]);
    ctx.moveTo(first[0], first[1]);
    for (let index = 1; index < points.length; index += 1) {
      const point = project(points[index]![0], points[index]![1]);
      ctx.lineTo(point[0], point[1]);
    }
    ctx.stroke();
  };

  stroke(view.rail, 'rgba(120, 160, 255, 0.45)', 1);
  if (view.path) stroke(view.path, pathId === 'G5' ? '#ffd166' : '#7ff0ff', 1.6);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  for (const star of view.stars) {
    const projected = project(star.x, star.y);
    ctx.beginPath();
    ctx.arc(projected[0], projected[1], 2, 0, Math.PI * 2);
    ctx.fill();
  }

  const [cameraX, cameraY] = project(view.camera.x, view.camera.y);
  const heading = Math.atan2(view.camera.fy, view.camera.fx);
  ctx.save();
  ctx.translate(cameraX, cameraY);
  ctx.rotate(-heading);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(6, 0);
  ctx.lineTo(-4, 3.4);
  ctx.lineTo(-4, -3.4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = '#ff8fd0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cameraX, cameraY);
  ctx.lineTo(cameraX + Math.cos(heading) * 16, cameraY + Math.sin(heading) * 16);
  ctx.stroke();

  ctx.fillStyle = 'rgba(180, 200, 255, 0.85)';
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillText(`TOP VIEW · 当前 ${pathId}`, left + 8, top + 14);
  ctx.fillText(CAMERA_BUILD_TAG, left + 8, top + 26);
  ctx.restore();
}

