import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
  type CameraTuning,
} from '../../../engine/camera/CameraConfig';
import {
  buildCameraDebug,
  buildCameraReadout,
  type CameraDebugInput,
} from '../../../engine/camera/CameraDebugGeometry';
import {
  CAMERA_LAB_STORAGE_KEY,
  changedKeys,
  parseLabTuning,
  reloadRequiredKeys,
  resetLabTuning,
  serializeLabTuning,
} from '../../../engine/camera/CameraLab';
import {
  CAMERA_BUILD_TAG,
  type PathCandidateId,
} from '../../../engine/camera/CameraPathCandidates';
import type { CameraSnapshot, StarfieldStage } from '../../../engine/starfield/StarfieldStage';
import type { DebugSnapshot } from '../../../engine/camera-core/debug';
import {
  G17_BEZIER_PRESETS,
  type BezierSpeedShape,
} from '../../../engine/camera-core/bezier';
import type { SpeedFeelSettings } from '../../../engine/camera-core/speedFeel';
import type { EntrySequenceSettings } from '../../../engine/camera-core/entrySequence';
import type { StarRecessionSettings } from '../../../engine/camera-core/starRecession';
import {
  G21_PATTERN_STYLES,
  type G21PatternStyle,
} from '../../../engine/camera-core/pattern';
import { useJourney } from '../state/useJourney';

import styles from './CameraLabPanel.module.css';

/**
 * 开发模式摄像机工作台（Camera Lab）。
 *
 * 它**只在开发模式 / 证据构建里挂载**（见 `JourneyStage` 的门槛），
 * 生产构建不显示按钮、不挂载面板、不暴露可改参数的接口——面板本身是
 * 一个独立模块，没人 import 它，打包器就会把整块摇掉。
 *
 * 三条设计约束，都是被「调参把画面调坏」这件事逼出来的：
 * 1. 拖滑块**不允许让镜头瞬移**：实时参数只改后续帧的取值，
 *    已经算好的终点朝向与融合窗口不重算（`CameraMotion.setTuning` 的注释里有原因）。
 * 2. 需要重建轨道计划的参数（停靠距离 / 抬升）标成「刷新后生效」，
 *    并写进本地存储，下次创建舞台时生效——不会假装已经生效。
 * 3. 本地参数只存在 `memoria.camera-lab.tuning.v1`，不进用户旅程存档。
 */

type Tone = 'overlay' | 'path' | 'travel' | 'look' | 'plan';

type LabMetrics = ReturnType<StarfieldStage['getLabMetrics']>;
type PlanView = ReturnType<StarfieldStage['getPlanView']>;

const PATH_CHOICES: Array<{ id: PathCandidateId; label: string }> = [
  { id: 'G2', label: 'G2 连续伴轨（对照）' },
  { id: 'G4', label: 'G4 等弧长样条' },
  { id: 'G5', label: 'G5 样条+前视弦' },
  { id: 'G7', label: 'G7 电影式独立路径（正式默认）' },
  { id: 'G8', label: 'G8 外圈变速（实验）' },
  { id: 'G9', label: 'G9 全程外圈·边飞边转（实验）' },
  { id: 'G10', label: 'G10 轨道过山车（实验）' },
  { id: 'G11', label: 'G11 少弯折轨道（实验）' },
  { id: 'G12', label: 'G12 新摄影机核心（实验）' },
  { id: 'G13', label: 'G13 随机图案·边飞边转（实验）' },
  { id: 'G14', label: 'G14 终局拉起·出发即动（实验）' },
  { id: 'G15', label: 'G15 无尖角图案·终局拉起（实验）' },
  { id: 'G16', label: 'G16 八字回程·沿节点路线（实验）' },
  { id: 'G17', label: 'G17 贝塞尔变速·大角度速度感（实验）' },
  { id: 'G18', label: 'G18 关键逻辑修复·星旋入场（实验）' },
  { id: 'G19', label: 'G19 空星空入场·首星渐入（实验）' },
  { id: 'G20', label: 'G20 完成后直飞·入场前移·图案美学（实验）' },
  { id: 'G21', label: 'G21 单向前行·终局展示·进入登录·图案四方案（实验·最新）' },
];

const GROUPS: { title: string; keys: string[] }[] = [
  { title: '镜头', keys: ['fov'] },
  // speedShaping = 方案 A 曲率自适应速度（0 = 关闭）。放在「速度」组里，
  // 因为它的效果就是「急弯降速、直道不变」。
  { title: '速度 / 时长', keys: ['cruiseSpeed', 'speedShaping', 'minDuration', 'maxDuration'] },
  { title: '前视', keys: ['lookAhead.base', 'lookAhead.speedGain', 'lookAhead.min', 'lookAhead.max', 'lookAhead.maxChord'] },
  { title: '朝向', keys: ['orientation.maxTurnRate', 'orientation.damping'] },
  { title: '伴轨', keys: ['companion.midPullBack', 'companion.midRise', 'companion.midLateral', 'companion.edge'] },
  { title: '抵达几何（刷新后生效）', keys: ['arrivalDistance', 'arrivalRise'] },
];

function readStoredTuning(): CameraTuning {
  if (typeof localStorage === 'undefined') {
    return CAMERA_TUNING;
  }
  const stored = localStorage.getItem(CAMERA_LAB_STORAGE_KEY);
  if (!stored) {
    return CAMERA_TUNING;
  }
  const parsed = parseLabTuning(stored);
  return parsed.rejected.length === 0 ? parsed.tuning : CAMERA_TUNING;
}

function toDebugInput(snapshot: CameraSnapshot): CameraDebugInput {
  return {
    position: snapshot.position,
    forward: snapshot.forward,
    lookTarget: snapshot.lookTarget,
    pathForward: snapshot.pathForward,
    travelDirection: snapshot.travelDirection,
    lookErrorDeg: snapshot.lookErrorDeg,
    headingErrorDeg: snapshot.headingErrorDeg,
    angularSpeedDeg: snapshot.angularSpeedDeg,
    speed: snapshot.speed,
    phase: snapshot.paused ? 'paused' : snapshot.phase,
    progress: snapshot.progress,
  };
}

const TONE_COLORS: Record<string, string> = {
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
function drawPlanInset(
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

export function CameraLabPanel({ stage }: { stage: StarfieldStage }) {
  const [tuning, setTuning] = useState<CameraTuning>(readStoredTuning);
  // 默认折叠。它盖在所有界面元素之上（见下方传送门的注释），
  // 展开着进来会在手机视口上把揭晓卡片的按钮整个罩住。
  const [open, setOpen] = useState(false);
  const [flags, setFlags] = useState<Record<Tone, boolean>>({
    overlay: true,
    path: true,
    travel: true,
    look: true,
    plan: true,
  });
  const [snapshot, setSnapshot] = useState<CameraSnapshot | null>(null);
  const [metrics, setMetrics] = useState<LabMetrics | null>(null);
  // 初始值与舞台真实候选同步（防呆：面板显示与实际飞行永远一致，
  // 不假设默认；2026-12-29 截图 TOP VIEW·G2 即候选未切到新版）。
  const [pathId, setPathId] = useState<PathCandidateId>(() => stage.getPathCandidate());
  const [debugOn, setDebugOn] = useState(false);
  const [debugSnapshot, setDebugSnapshot] = useState<DebugSnapshot | null>(null);
  const [bezierShape, setBezierShapeState] = useState<BezierSpeedShape>(
    () => stage.getBezierShape(),
  );
  const [speedFeel, setSpeedFeelState] = useState<SpeedFeelSettings>(
    () => stage.getSpeedFeelSettings(),
  );
  const [entrySettings, setEntrySettingsState] = useState<EntrySequenceSettings>(
    () => stage.getEntrySettings(),
  );
  const [recession, setRecessionState] = useState<StarRecessionSettings>(
    () => stage.getRecessionSettings(),
  );
  const [debugReport, setDebugReport] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [json, setJson] = useState(() => serializeLabTuning(readStoredTuning()));
  const [report, setReport] = useState<{ ok: boolean; text: string } | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);

  /*
   * 旅程测试台的状态。
   *
   * 四个操作刻意分成四个按钮、四条代码路径，因为它们**互相不能误伤**：
   * - 清除旅程存档：只动 `memoria.journey.v1`（+ 回到全景机位），不动镜头参数；
   * - 恢复摄像机参数：只动 `memoria.camera-lab.tuning.v1`，不动旅程；
   * - 重建当前航段：只重飞上一次的航段，两个存档都不写；
   * - 重新生成随机路线：换种子（连带清进度），镜头参数原样保留。
   *
   * 早期版本把「恢复默认」和「重新开始」写在同一个按钮里，结果调参的人
   * 一点就把路线换了，录出来的两段素材根本不可比。
   */
  // 舞台重建（换路线重开）后与新舞台真实候选同步，面板不撒谎。
  const [prevStage, setPrevStage] = useState(stage);
  if (prevStage !== stage) {
    setPrevStage(stage);
    setPathId(stage.getPathCandidate());
    setBezierShapeState(stage.getBezierShape());
    setSpeedFeelState(stage.getSpeedFeelSettings());
    setEntrySettingsState(stage.getEntrySettings());
    setRecessionState(stage.getRecessionSettings());
  }

  const journey = useJourney();
  const [seedInput, setSeedInput] = useState('20260421');
  const [g13SeedInput, setG13SeedInput] = useState('20261229');
  const [g13Report, setG13Report] = useState<string | null>(null);
  const [fromId, setFromId] = useState('guardian');
  const [toId, setToId] = useState('wish');
  const [loopOn, setLoopOn] = useState(false);
  const nodes = journey.narrativeNodes;

  // 实时参数：下一次 `update()` 就用新值。几何参数不在这里生效（见 reloadRequiredKeys）。
  useEffect(() => {
    stage.setCameraTuning(tuning);
    try {
      localStorage.setItem(CAMERA_LAB_STORAGE_KEY, serializeLabTuning(tuning));
    } catch {
      // 私密模式 / 配额满：拿不到持久化不该让工作台挂掉。
    }
  }, [stage, tuning]);

  const pending = useMemo(() => reloadRequiredKeys(tuning), [tuning]);
  const changed = useMemo(() => changedKeys(tuning), [tuning]);

  // 采样：10Hz。调试叠加与读数共用同一个快照，所以图上与表上永远一致。
  //
  // **折叠时不采样**：面板闭合状态下还在以 10Hz 触发 React 渲染、还挂着一块
  // 铺满视口的透明画布，会让所有开发态页面（包括端到端里的每一次飞行）多付
  // 一份合成与渲染开销。实测影响足以把 20s 的揭晓等待顶到超时。
  // 展开瞬间立刻取一帧，不会看到空表。
  useEffect(() => {
    if (!open) {
      return;
    }

    let raf = 0;
    let last = 0;

    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick);
      if (now - last < 100) {
        return;
      }
      last = now;
      setSnapshot(stage.getCameraSnapshot());
      setMetrics(stage.getLabMetrics());
      setDebugSnapshot(stage.getCameraDebugSnapshot());
      setFps(stage.getFps());
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stage, open]);

  // 叠加层：**只在展开、且开关打开时**计算与绘制。
  useEffect(() => {
    const canvas = overlayRef.current;

    if (!open || !canvas) {
      return;
    }

    const { width, height } = stage.getViewport();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');

    if (!ctx) {
      return;
    }

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!flags.overlay || !snapshot) {
      return;
    }

    const overlay = buildCameraDebug(
      toDebugInput(snapshot),
      (point) => stage.projectWorldPoint(point),
      {
        // 镜头自己投影不出自己，主点就是它在屏幕上的位置。
        anchor: [width / 2, height / 2],
        // 26 个世界单位 ≈ 两倍前视距离：方向线要长出「前视目标」那一点，
        // 否则三条方向线会挤在画面中心的一小块里，视频里看不出谁朝哪。
        forwardLength: 26,
        showPath: flags.path,
        showTravel: flags.travel,
        showLook: flags.look,
      },
    );

    ctx.lineWidth = 1.5;
    ctx.font = '11px ui-monospace, monospace';

    for (const segment of overlay.segments) {
      ctx.strokeStyle = TONE_COLORS[segment.tone] ?? '#ffffff';
      ctx.beginPath();
      ctx.moveTo(segment.a[0], segment.a[1]);
      ctx.lineTo(segment.b[0], segment.b[1]);
      ctx.stroke();
    }

    for (const marker of overlay.markers) {
      ctx.fillStyle = TONE_COLORS[marker.tone] ?? '#ffffff';
      ctx.beginPath();
      ctx.arc(marker.at[0], marker.at[1], 3, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const label of overlay.labels) {
      ctx.fillStyle = TONE_COLORS[label.tone] ?? '#ffffff';
      ctx.fillText(label.text, label.at[0] + 6, label.at[1] - 6);
    }

    if (flags.plan) {
      drawPlanInset(ctx, width, height, stage.getPlanView(), pathId);
    }
  }, [flags, snapshot, stage, open, pathId]);

  const applyPath = useCallback(
    (id: PathCandidateId) => {
      setPathId(id);
      stage.setPathCandidate(id);
      // G19/G20/G21 入场与后退默认不同：切换后同步滑杆真实值。
      setEntrySettingsState(stage.getEntrySettings());
      setRecessionState(stage.getRecessionSettings());
    },
    [stage],
  );

  const applyValue = useCallback((key: string, value: number) => {
    setTuning((current) => withTuningNumber(current, key, value));
  }, []);

  const rows = snapshot ? buildCameraReadout(toDebugInput(snapshot)) : [];

  const handleImport = useCallback(() => {
    const result = parseLabTuning(json);

    if (result.applied.length === 0) {
      setReport({
        ok: false,
        text: result.rejected.map((item) => `${item.field}：${item.reason}`).join('；') || '没有任何字段被接受',
      });
      return;
    }

    setTuning(result.tuning);
    setJson(serializeLabTuning(result.tuning));
    setReport({
      ok: result.rejected.length === 0,
      text:
        result.rejected.length === 0
          ? `已应用 ${result.applied.length} 项`
          : `已应用 ${result.applied.length} 项，拒绝：${result.rejected
              .map((item) => `${item.field}（${item.reason}）`)
              .join('；')}`,
    });
  }, [json]);

  const lastTravel = stage.getLastTravel();

  /*
   * 挂到 `document.body` 上，不做舞台层的子节点。
   *
   * 原因是被端到端打出来的：舞台层 `.layer` 的 `z-index` 是 `--z-starfield`（0），
   * 它自己就是一个层叠上下文，页面内容层（`--z-content` 1）整个压在它上面。
   * 面板就算写 `z-index: 40` 也只在 `.layer` 内部排序，外部照样被内容层盖住——
   * 看得见、点不着，命中测试全被 `.content` 拿走。
   * 传送门是唯一能跳出那个层叠上下文的办法。
   */
  return createPortal(
    <>
      {/* 折叠时不挂这块铺满视口的透明画布：留着一个永远全透明的合成层
          会让下面的 WebGL 每帧多付一次混合，代价与「看不见」完全不成比例。 */}
      {open ? (
        <canvas
          ref={overlayRef}
          className={styles.overlay}
          aria-hidden="true"
          data-testid="camera-lab-overlay"
        />
      ) : null}
      <section
        className={styles.panel}
        aria-label="Camera Lab"
        data-testid="camera-lab-panel"
        data-open={open ? '1' : '0'}
      >
        <header className={styles.header}>
          <span className={styles.title} data-testid="camera-lab-current">
            CAMERA LAB · 当前 {pathId}{pathId === 'G7' ? '（正式默认）' : '（实验）'} · {CAMERA_BUILD_TAG}
          </span>
          <button
            type="button"
            className={styles.button}
            data-lab-action="collapse"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起' : '展开'}
          </button>
        </header>

        {open ? (
          <div className={styles.body}>
            <div className={styles.group} data-testid="camera-lab-path">
              <span className={styles.groupTitle}>镜头路径（G7 正式默认）</span>
              <div className={styles.buttons}>
                {PATH_CHOICES.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    className={styles.button}
                    data-lab-path={choice.id}
                    data-active={pathId === choice.id ? '1' : '0'}
                    onClick={() => applyPath(choice.id)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
              <p className={styles.note}>
                切换只影响**下一段**航段；除 G13–G21 外可见星轨、星辰坐标与访问顺序一个点都不改。G7 是正式默认，G21 为最新实验候选（简化流程：只能向前逐星走、无上一个/自由探索/直飞，终局拉起完整展示+hover 节点信息+进入登录，图案四方案探索未定版；切 G21 回到空星空入场），G20 为完成后直飞对照（点节点直飞、前/后一个普通沿线、图案美学择优），G19 为空星空入场对照，G18 为星旋入场对照（入场界面+星旋图案+终点真抵达+回程前视），G17 为贝塞尔变速对照，G16 为八字回程对照（无外圈，唯一主线=连接01–07的节点路线），G15 为无尖角图案对照，G14 为终局拉起对照（旧交替图案），G13 为随机图案对照（边飞边转、近距离短时不冲刺、终局拉远全景后沿线返回），G12 为新摄影机核心对照（单主线常显、返回走回程车道），G11 为少弯折轨道对照，G10 为轨道过山车对照，G9 为全程外圈·边飞边转，G8 为外圈变速对照，G2/G4/G5 为历史对照。
                主画布是真实场景里的摄像机视角，右下角是俯视轨迹（只作补充）。
              </p>
              <div className={styles.group} data-testid="camera-lab-g13">
                <span className={styles.groupTitle}>G13–G21 随机图案与终局拉起（当前 {pathId}）</span>
                <div className={styles.buttons}>
                  <input
                    className={styles.field}
                    data-lab-field="g13-seed"
                    value={g13SeedInput}
                    onChange={(event) => setG13SeedInput(event.target.value)}
                    aria-label="G13 图案种子"
                  />
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-action="g13-seed-apply"
                    onClick={() => {
                      const seed = Number(g13SeedInput);
                      if (!Number.isFinite(seed)) {
                        setG13Report('种子必须是数字。');
                        return;
                      }
                      stage.setG13Seed(Math.trunc(seed));
                      setG13Report(`已用种子 ${Math.trunc(seed)} 生成图案（切到 G13–G21 生效）。`);
                    }}
                  >
                    应用图案种子
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-action="g13-seed-random"
                    onClick={() => {
                      const seed = Math.floor(Math.random() * 90000000) + 10000000;
                      setG13SeedInput(String(seed));
                      stage.setG13Seed(seed);
                      setG13Report(`已随机种子 ${seed} 生成新图案。`);
                    }}
                  >
                    随机新图案
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-action="g13-finale"
                    onClick={() => {
                      const ok = stage.playFinale();
                      setG13Report(ok
                        ? '终局拉起中：看全部星轨张开；之后点任意星辰，先拉回视角再沿线返回。'
                        : '先切到 G13–G21 并停靠静止，再触发终局拉起。');
                    }}
                  >
                    终局拉起看全轨
                  </button>
                </div>
                <div className={styles.buttons} data-testid="g21-pattern-styles">
                  {G21_PATTERN_STYLES.map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      className={styles.button}
                      data-lab-pattern-style={style.id}
                      data-active={stage.getG21PatternStyle() === style.id ? '1' : '0'}
                      title={style.description}
                      onClick={() => {
                        stage.setG21PatternStyle(style.id as G21PatternStyle);
                        if (pathId === 'G21') {
                          journey.resetJourney();
                        }
                        setG13Report(
                          `G21 图案方案「${style.label}」：${style.description}`
                          + (pathId === 'G21' ? '已回空星空入场，点开始探索飞新图案。' : '切到 G21 生效。'),
                        );
                      }}
                    >
                      {style.label}
                    </button>
                  ))}
                </div>
                <p className={styles.note}>
                  G21 图案四方案探索（未定版，等用户思路再定）：圆相一笔 / 北斗勺形 /
                  锦鲤双弧 / 旋涡星系臂，Lab 切换后回空星空重飞对比，TOP VIEW 看形态。
                </p>
                <p className={styles.note}>
                  预览固定种子 20261229。访问满七星后自动拉起（G14–G21 垂直长轴抬高 42°，全轨张开；G15/G16 图案无尖角、G17 大角度 S 弯、G18 星旋图案，G16–G21 全景只见节点路线一根线；G18–G21 抵达最后一颗星后先停留 2.2s 再拉起）；G21 终局只 hover 看节点信息+进入登录（不飞行）；G20 全景停留时点星辰直接转过去直飞，前/后一个普通沿线；更旧候选先拉回停靠位再沿八字线走回。
                </p>
                {(() => {
                  const info = stage.getG13Info();
                  const aes = info.aesthetics;
                  return aes ? (
                    <p className={styles.note} data-testid="pattern-aesthetics">
                      图案评分：{aes.family} · {aes.score.toFixed(1)}/100
                      （G20 多候选择优 / G21 方案形态参考分）· 间距 {(aes.parts.spacing * 100).toFixed(0)}
                      / 节奏 {(aes.parts.rhythm * 100).toFixed(0)}
                      / 构图 {(aes.parts.composition * 100).toFixed(0)}
                      / 平衡 {(aes.parts.balance * 100).toFixed(0)}
                      / 净空 {(aes.parts.clearance * 100).toFixed(0)}
                      / 高低 {(aes.parts.elevation * 100).toFixed(0)}
                      · 长宽比 {aes.aspectRatio.toFixed(2)}。点「随机新图案」换一组择优。
                    </p>
                  ) : (
                    <p className={styles.note}>切到 G20/G21 看图案评分与方案形态。</p>
                  );
                })()}
                {g13Report ? <p className={styles.note}>{g13Report}</p> : null}
              </div>
              <div className={styles.group} data-testid="camera-lab-debug">
                <span className={styles.groupTitle}>开发者调试视图（G12–G21 常驻）</span>
                <div className={styles.buttons}>
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-debug-toggle="1"
                    data-active={debugOn ? '1' : '0'}
                    onClick={() => {
                      const next = !debugOn;
                      setDebugOn(next);
                      stage.setCameraDebugView(next);
                    }}
                  >
                    {debugOn ? '调试多线：开' : '调试多线：关'}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-debug-download="1"
                    onClick={() => {
                      const text = stage.getCameraDebugSnapshotJson();
                      if (!text) {
                        setDebugReport('先切到 G12–G21 再导出调试快照。');
                        return;
                      }
                      const blob = new Blob([text], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const anchor = document.createElement('a');
                      anchor.href = url;
                      anchor.download = 'memoria-camera-debug.json';
                      anchor.click();
                      URL.revokeObjectURL(url);
                      setDebugReport('已下载 JSON 调试快照。');
                    }}
                  >
                    下载 JSON 快照
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    data-lab-debug-copy="1"
                    onClick={() => {
                      const text = stage.getCameraDebugSnapshotJson();
                      if (!text) {
                        setDebugReport('先切到 G12–G21 再复制调试快照。');
                        return;
                      }
                      void navigator.clipboard?.writeText(text).then(
                        () => setDebugReport('已复制 JSON 调试快照。'),
                        () => setDebugReport('复制失败，请用下载 JSON 快照。'),
                      );
                    }}
                  >
                    复制 JSON 快照
                  </button>
                </div>
                <p className={styles.note}>
                  开启后主画布显示主线（香槟）/去程车道（粉）/回程车道（绿）/观察方向（青）/速度向量（黄）/停靠节点；正式画面仍只有一根主线。非 G12–G21 时不显示多线。
                </p>
                {debugReport ? <p className={styles.note}>{debugReport}</p> : null}
                {pathId !== 'G12' && pathId !== 'G13' && pathId !== 'G14' && pathId !== 'G15' && pathId !== 'G16' && pathId !== 'G17' && pathId !== 'G18' && pathId !== 'G19' && pathId !== 'G20' && pathId !== 'G21' ? (
                  <p className={styles.note}>当前不是 G12–G21：切到新核心候选后这里显示实时数据。</p>
                ) : debugSnapshot ? (
                  <div className={styles.readout} data-testid="camera-lab-debug-readout">
                    <span className={styles.rowLabel}>状态 / 车道</span>
                    <span className={styles.rowValue} data-lab-debug="phase">
                      {debugSnapshot.phase} · {debugSnapshot.lane ?? '—'} · 目标 {debugSnapshot.targetStationId ?? '—'}
                    </span>
                    <span className={styles.rowLabel}>速度 / 加速度 / jerk</span>
                    <span className={styles.rowValue} data-lab-debug="linear">
                      {debugSnapshot.speed.toFixed(2)} u/s · {debugSnapshot.accel.toFixed(2)} u/s² · {debugSnapshot.jerk.toFixed(1)} u/s³
                    </span>
                    <span className={styles.rowLabel}>角速度 / 角加速度 / 角 jerk</span>
                    <span className={styles.rowValue} data-lab-debug="angular">
                      {debugSnapshot.angularSpeedDeg.toFixed(1)}°/s · {debugSnapshot.angularAccelDeg.toFixed(1)}°/s² · {debugSnapshot.angularJerkDeg.toFixed(0)}°/s³
                    </span>
                    <span className={styles.rowLabel}>曲率 / 转弯半径</span>
                    <span className={styles.rowValue} data-lab-debug="curvature">
                      {debugSnapshot.curvature.toFixed(4)}/u · {debugSnapshot.turnRadius === null ? '—' : `${debugSnapshot.turnRadius.toFixed(1)}u`}
                    </span>
                    <span className={styles.rowLabel}>弧长位置 / 进度</span>
                    <span className={styles.rowValue} data-lab-debug="arc">
                      {debugSnapshot.arcPosition.toFixed(1)} / {debugSnapshot.routeLength.toFixed(1)}u · {(debugSnapshot.progress * 100).toFixed(1)}%
                    </span>
                    <span className={styles.rowLabel}>主线坐标 / 横向偏移</span>
                    <span className={styles.rowValue} data-lab-debug="mainline">
                      {debugSnapshot.mainArcPosition === null ? '—' : `${debugSnapshot.mainArcPosition.toFixed(1)}u`} · {debugSnapshot.lateralOffset === null ? '—' : `${debugSnapshot.lateralOffset.toFixed(2)}u`}
                    </span>
                  </div>
                ) : (
                  <p className={styles.note}>等待 G12 调试数据…</p>
                )}
              </div>
              <div className={styles.group} data-testid="camera-lab-g17">
                <span className={styles.groupTitle}>
                  G17–G21 贝塞尔变速与速度感（当前 {pathId}）
                </span>
                <div className={styles.buttons}>
                  {([
                    ['gentle', '柔和'],
                    ['shuttle', '穿梭（默认）'],
                    ['sharp', '凌厉'],
                  ] as const).map(([preset, label]) => (
                    <button
                      key={preset}
                      type="button"
                      className={styles.button}
                      data-lab-bezier-preset={preset}
                      onClick={() => {
                        const shape = { ...G17_BEZIER_PRESETS[preset] };
                        setBezierShapeState(shape);
                        stage.setBezierShape(shape);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {([
                  ['x1', '出发控制点 x1', 0.2, 0.7, 0.01],
                  ['x2', '抵达控制点 x2', 0.3, 0.8, 0.01],
                  ['gateFraction', '过站速度门比例', 0.25, 0.7, 0.01],
                  ['peakScale', '峰值速度缩放', 0.7, 1.3, 0.01],
                ] as const).map(([key, label, min, max, step]) => (
                  <div key={key} className={styles.row}>
                    <span className={styles.rowLabel}>{label}</span>
                    <input
                      type="range"
                      className={styles.slider}
                      data-lab-bezier={key}
                      min={min}
                      max={max}
                      step={step}
                      value={bezierShape[key]}
                      onChange={(event) => {
                        const shape = {
                          ...bezierShape,
                          [key]: Number(event.target.value),
                        };
                        setBezierShapeState(shape);
                        stage.setBezierShape(shape);
                      }}
                    />
                    <span className={styles.rowValue}>
                      {bezierShape[key].toFixed(2)}
                    </span>
                  </div>
                ))}
                <div className={styles.toggles}>
                  {([
                    ['fov', 'FOV 呼吸（≤+6°）'],
                    ['banking', 'banking 压弯（≤5.5°）'],
                    ['dust', '星尘流速（≤2.2 倍）'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className={styles.toggle}>
                      <input
                        type="checkbox"
                        data-lab-speedfeel={key}
                        checked={speedFeel[key]}
                        onChange={(event) => {
                          const settings = {
                            ...speedFeel,
                            [key]: event.target.checked,
                          };
                          setSpeedFeelState(settings);
                          stage.setSpeedFeelSettings(settings);
                        }}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                {debugSnapshot?.speedFeel ? (
                  <div className={styles.readout} data-testid="camera-lab-g17-readout">
                    <span className={styles.rowLabel}>FOV / 增宽</span>
                    <span className={styles.rowValue} data-lab-g17="fov">
                      {debugSnapshot.speedFeel.fovDeg.toFixed(1)}°（+
                      {debugSnapshot.speedFeel.fovDeltaDeg.toFixed(1)}°）
                    </span>
                    <span className={styles.rowLabel}>banking / 星尘</span>
                    <span className={styles.rowValue} data-lab-g17="banking">
                      {debugSnapshot.speedFeel.bankDeg.toFixed(1)}° ·{' '}
                      {debugSnapshot.speedFeel.dustFlow.toFixed(2)} 倍
                    </span>
                    <span className={styles.rowLabel}>贝塞尔峰值比</span>
                    <span className={styles.rowValue} data-lab-g17="peak-ratio">
                      {debugSnapshot.bezier
                        ? debugSnapshot.bezier.peakRatio.toFixed(2)
                        : '—（切到 G17/G18/G19 并飞一段）'}
                    </span>
                  </div>
                ) : null}
                {debugSnapshot?.speedCurve && debugSnapshot.speedCurve.length > 1 ? (
                  <svg
                    data-testid="camera-lab-speed-curve"
                    viewBox="0 0 260 84"
                    width="100%"
                    height="84"
                    role="img"
                    aria-label="速度-时间曲线：交付速度与贝塞尔目标"
                  >
                    <rect x="0" y="0" width="260" height="84" fill="rgba(6,10,22,0.86)" />
                    {(() => {
                      const curve = debugSnapshot.speedCurve;
                      const tMax = Math.max(0.1, curve[curve.length - 1]!.t);
                      const vMax = Math.max(
                        1,
                        ...curve.map((point) => Math.max(point.speed, point.targetSpeed)),
                      );
                      const toPoints = (pick: (point: (typeof curve)[number]) => number) =>
                        curve
                          .map(
                            (point) =>
                              `${((point.t / tMax) * 248 + 6).toFixed(1)},${(76 - (pick(point) / vMax) * 66).toFixed(1)}`,
                          )
                          .join(' ');
                      return (
                        <>
                          <polyline
                            points={toPoints((point) => point.targetSpeed)}
                            fill="none"
                            stroke="#ff8fd0"
                            strokeWidth="1.2"
                            strokeDasharray="4 3"
                          />
                          <polyline
                            points={toPoints((point) => point.speed)}
                            fill="none"
                            stroke="#ffcf70"
                            strokeWidth="1.8"
                          />
                          <text x="8" y="14" fill="#ffcf70" fontSize="9">
                            交付速度
                          </text>
                          <text x="62" y="14" fill="#ff8fd0" fontSize="9">
                            贝塞尔目标（虚线）
                          </text>
                          <text x="196" y="14" fill="rgba(180,200,255,0.85)" fontSize="9">
                            {`峰 ${vMax.toFixed(1)}u/s`}
                          </text>
                        </>
                      );
                    })()}
                  </svg>
                ) : (
                  <p className={styles.note}>
                    切到 G17–G21 飞一段后，这里显示速度-时间曲线（每两个节点一次完整贝塞尔变速）。
                  </p>
                )}
                <p className={styles.note}>
                  形状滑杆下一段生效；效果开关实时生效可对比。正式画面仍只有一根主线，调试多线在上方开关。
                </p>
              </div>
              <div className={styles.group} data-testid="camera-lab-g19">
                <span className={styles.groupTitle}>
                  G19/G20/G21 空星空入场与星空后退（当前 {pathId}）
                </span>
                <div className={styles.row}>
                  <span className={styles.rowLabel}>入场时长（秒）</span>
                  <input
                    type="range"
                    className={styles.slider}
                    data-lab-entry="duration"
                    min={6}
                    max={9}
                    step={0.1}
                    value={entrySettings.durationSeconds}
                    onChange={(event) => {
                      const settings = {
                        ...entrySettings,
                        durationSeconds: Number(event.target.value),
                      };
                      setEntrySettingsState(settings);
                      stage.setEntrySettings(settings);
                    }}
                  />
                  <span className={styles.rowValue}>
                    {entrySettings.durationSeconds.toFixed(1)}s
                  </span>
                </div>
                <div className={styles.toggles}>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      data-lab-recession="enabled"
                      checked={recession.enabled}
                      onChange={(event) => {
                        const settings = { ...recession, enabled: event.target.checked };
                        setRecessionState(settings);
                        stage.setRecessionSettings(settings);
                      }}
                    />
                    星空后退（四层视差+拖尾）
                  </label>
                </div>
                {([
                  ['intensity', '后退强度', 0, 1, 0.05],
                  ['streak', '拖尾强度', 0, 1, 0.05],
                ] as const).map(([key, label, min, max, step]) => (
                  <div key={key} className={styles.row}>
                    <span className={styles.rowLabel}>{label}</span>
                    <input
                      type="range"
                      className={styles.slider}
                      data-lab-recession={key}
                      min={min}
                      max={max}
                      step={step}
                      value={recession[key]}
                      onChange={(event) => {
                        const settings = {
                          ...recession,
                          [key]: Number(event.target.value),
                        };
                        setRecessionState(settings);
                        stage.setRecessionSettings(settings);
                      }}
                    />
                    <span className={styles.rowValue}>
                      {recession[key].toFixed(2)}
                    </span>
                  </div>
                ))}
                <p className={styles.note}>
                  切 G19/G20/G21 回到空星空（七星/主线隐藏）；点「开始探索」镜头前移、
                  首星渐入、主线逐段生长。G19 后退默认克制（强度 0.35）；
                  G20 入场明确向前（积分后退+首星迎面变大+FOV 微收窄，
                  后退默认 0.62）。入场时长改动在空星空时立即重置机位。
                </p>
              </div>
              {metrics ? (
                <>
                  <div className={styles.readout} data-testid="camera-lab-metrics">
                    <span className={styles.rowLabel}>当前路径</span>
                    <span className={styles.rowValue} data-lab-metric="path">
                      {metrics.pathId}
                    </span>
                    <span className={styles.rowLabel}>候选弧长</span>
                    <span className={styles.rowValue} data-lab-metric="arc">
                      {metrics.candidate
                        ? `${metrics.candidate.arcLength.toFixed(1)}u · 轨偏 ${metrics.candidate.maxRailDeviation.toFixed(1)}u`
                        : '—'}
                    </span>
                    <span className={styles.rowLabel}>计划 / 剩余</span>
                    <span className={styles.rowValue} data-lab-metric="time">
                      {metrics.planSeconds.toFixed(2)}s / {metrics.remainingSeconds.toFixed(2)}s
                    </span>
                    <span className={styles.rowLabel}>飞行峰值</span>
                    <span className={styles.rowValue} data-lab-metric="peak">
                      {/* 独立量测：相邻交付位姿 ÷ 真实步长，不读 `currentSpeed`。 */}
                      {metrics.maxSpeed.toFixed(1)} u/s ·{' '}
                      {((metrics.maxAngularRate * 180) / Math.PI).toFixed(0)}°/s
                    </span>
                    <span className={styles.rowLabel}>速度上限</span>
                    <span className={styles.rowValue}>{metrics.vMax === null ? '—' : `${metrics.vMax.toFixed(0)} u/s`}</span>
                    <span className={styles.rowLabel}>抵达状态</span>
                    <span className={styles.rowValue} data-lab-metric="arrival">
                      {metrics.arrivalStatus}
                    </span>
                    <span className={styles.rowLabel}>可行性</span>
                    <span className={styles.rowValue} data-lab-metric="feasibility">
                      {metrics.feasibility ?? '—'}
                    </span>
                    <span className={styles.rowLabel}>进度</span>
                    <span className={styles.rowValue} data-lab-metric="progress">
                      {(metrics.progress * 100).toFixed(1)}%
                    </span>
                  </div>
                  <span className={styles.rowLabel}>首帧</span>
                  <span className={styles.rowValue} data-lab-metric="first">
                    {metrics.firstFlight
                      ? `${metrics.firstFlight.speed.toFixed(2)} u/s（步长 ${(metrics.firstFlight.step * 1000).toFixed(0)}ms）`
                      : '—'}
                  </span>
                  <span className={styles.rowLabel}>计划指纹</span>
                  <span className={styles.rowValue} data-lab-metric="fingerprint">
                    {metrics.identity
                      ? `${metrics.identity.planFingerprint.toString(16)} · 映射 ${metrics.identity.mappingFingerprint
                          .toString(16)
                          .slice(0, 8)} · ${metrics.identity.lookFieldId}`
                      : '—'}
                  </span>
                  {metrics.landing && metrics.landing.distance > 0.05 ? (
                    <p className={styles.note} data-testid="camera-lab-landing">
                      重播落位 {metrics.landing.distance.toFixed(2)}u（授权传送，单独记录，不计入飞行峰值；
                      落位之后的每一帧都计入）。
                    </p>
                  ) : null}
                  {metrics.flightTeleports.length > 0 ? (
                    <p className={styles.note} data-testid="camera-lab-anomaly">
                      飞行中出现 {metrics.flightTeleports.length} 次异常位移：
                      {metrics.flightTeleports
                        .slice(0, 3)
                        .map((item) => ` ${item.distance.toFixed(2)}u/${(item.step * 1000).toFixed(0)}ms@${(item.progress * 100).toFixed(0)}%`)
                        .join('；')}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>

            <div className={styles.readout} data-testid="camera-lab-readout">
              {rows.map((row) => (
                <Fragment key={row.label}>
                  <span className={styles.rowLabel}>{row.label}</span>
                  <span className={styles.rowValue}>{row.value}</span>
                </Fragment>
              ))}
              <span className={styles.rowLabel}>FPS</span>
              <span className={styles.rowValue}>{fps.toFixed(1)}</span>
              {snapshot ? (
                <Fragment>
                  <span className={styles.rowLabel}>本段时长</span>
                  <span className={styles.rowValue}>
                    {snapshot.durationAdjustment.base.toFixed(2)} → {snapshot.durationAdjustment.actual.toFixed(2)}s
                  </span>
                  <span className={styles.rowLabel}>转向预算</span>
                  <span className={styles.rowValue}>
                    出发 {snapshot.durationAdjustment.introTurnDeg.toFixed(0)}° / 巡航{' '}
                    {snapshot.durationAdjustment.cruiseTurnDeg.toFixed(0)}° / 抵达{' '}
                    {snapshot.durationAdjustment.outroTurnDeg.toFixed(0)}°
                  </span>
                  <span className={styles.rowLabel}>末帧对齐</span>
                  <span className={styles.rowValue}>{snapshot.arrivalSnapDeg.toFixed(2)}°</span>
                </Fragment>
              ) : null}
            </div>

            <div className={styles.toggles}>
              {(Object.keys(flags) as Tone[]).map((key) => (
                <label key={key} className={styles.toggle}>
                  <input
                    type="checkbox"
                    data-lab-flag={key}
                    checked={flags[key]}
                    onChange={(event) =>
                      setFlags((current) => ({ ...current, [key]: event.target.checked }))
                    }
                  />
                  {key === 'overlay'
                    ? '调试叠加'
                    : key === 'path'
                      ? '路径标向'
                      : key === 'travel'
                        ? '前进方向'
                        : key === 'look'
                          ? '前视连线'
                          : '俯视轨迹'}
                </label>
              ))}
            </div>

            <div className={styles.group} data-testid="camera-lab-journey">
              <span className={styles.groupTitle}>旅程测试</span>

              <div className={styles.row}>
                <span className={styles.rowLabel}>路线</span>
                <span className={styles.rowValue} data-testid="camera-lab-order">
                  {journey.state.order.join(' → ')}
                </span>
              </div>
              <div className={styles.row}>
                <span className={styles.rowLabel}>进度 / 阶段</span>
                <span className={styles.rowValue} data-testid="camera-lab-phase">
                  {journey.progressLabel} · {journey.state.phase}
                  {journey.state.paused ? '（暂停）' : ''}
                </span>
              </div>

              <div className={styles.row}>
                <span className={styles.rowLabel}>种子</span>
                <input
                  className={styles.field}
                  data-lab-field="seed"
                  value={seedInput}
                  inputMode="numeric"
                  onChange={(event) => setSeedInput(event.target.value)}
                />
              </div>

              <div className={styles.buttons}>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="seed-apply"
                  onClick={() => {
                    const seed = Number(seedInput);
                    if (!Number.isFinite(seed)) {
                      setReport({ ok: false, text: '种子必须是数字' });
                      return;
                    }
                    // 先回全景：换路线会重建舞台，但**同一个种子**不会——
                    // 那种情况下镜头还停在原处，看起来像「按钮没反应」。
                    stage.showOverview();
                    journey.restartWithSeed(Math.trunc(seed));
                    setReport({ ok: true, text: `已用种子 ${Math.trunc(seed)} 重开旅程` });
                  }}
                >
                  固定种子重启
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="seed-random"
                  onClick={() => {
                    stage.showOverview();
                    journey.restart();
                    setReport({ ok: true, text: '已换成随机路线' });
                  }}
                >
                  随机路线
                </button>
              </div>

              <div className={styles.row}>
                <span className={styles.rowLabel}>起点</span>
                <select
                  className={styles.field}
                  data-lab-field="from"
                  value={fromId}
                  onChange={(event) => setFromId(event.target.value)}
                >
                  {nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.id} · {node.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.row}>
                <span className={styles.rowLabel}>终点</span>
                <select
                  className={styles.field}
                  data-lab-field="to"
                  value={toId}
                  onChange={(event) => setToId(event.target.value)}
                >
                  {nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.id} · {node.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.row}>
                <span className={styles.rowLabel}>轨道方向</span>
                <span className={styles.rowValue} data-testid="camera-lab-direction">
                  {(() => {
                    const direction = stage.getSegmentDirection(fromId, toId);
                    if (direction === null) return '—';
                    return direction === 'backward' ? '反向（u 减小）' : '正向（u 增大）';
                  })()}
                </span>
              </div>

              <div className={styles.buttons}>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="play"
                  disabled={fromId === toId}
                  onClick={() => {
                    if (!stage.playSegment(fromId, toId)) {
                      setReport({ ok: false, text: '这对端点构不成一段航段' });
                    }
                  }}
                >
                  播放（起点→终点）
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="play-reverse"
                  disabled={fromId === toId}
                  onClick={() => {
                    if (!stage.playSegment(toId, fromId)) {
                      setReport({ ok: false, text: '这对端点构不成一段航段' });
                    }
                  }}
                >
                  反向播放（终点→起点）
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="loop"
                  data-active={loopOn ? '1' : '0'}
                  disabled={fromId === toId}
                  onClick={() => {
                    const next = !loopOn;
                    setLoopOn(next);
                    if (next) {
                      stage.setLabLoop({ fromId, toId });
                      stage.playSegment(fromId, toId);
                    } else {
                      stage.setLabLoop(null);
                    }
                  }}
                >
                  {loopOn ? '停止循环' : '循环播放'}
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="stop"
                  onClick={() => {
                    setLoopOn(false);
                    stage.stopLabPlayback();
                  }}
                >
                  停止
                </button>
              </div>

              <div className={styles.buttons}>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="journey-reset"
                  onClick={() => {
                    // 只清旅程：种子不变、路线不变、镜头参数一个字不改。
                    journey.resetJourney();
                    stage.showOverview();
                    setLoopOn(false);
                    stage.setLabLoop(null);
                    setReport({ ok: true, text: '已清除旅程存档（路线与镜头参数保留）' });
                  }}
                >
                  清除旅程存档
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="rebuild-leg"
                  disabled={!lastTravel}
                  onClick={() => {
                    if (!stage.rebuildLastTravel()) {
                      setReport({ ok: false, text: '还没有可以重建的航段' });
                    }
                  }}
                >
                  重建当前航段
                </button>
              </div>
            </div>

            <div className={styles.buttons}>
              <button
                type="button"
                className={styles.button}
                data-lab-action="pause"
                onClick={() => (stage.isPaused() ? stage.resumeTravel() : stage.pauseTravel())}
              >
                {snapshot?.paused ? '继续' : '暂停'}
              </button>
              <button
                type="button"
                className={styles.button}
                data-lab-action="replay"
                disabled={!lastTravel}
                onClick={() => lastTravel && stage.replayTravel(lastTravel.fromId, lastTravel.toId)}
              >
                重播本段
              </button>
              <button
                type="button"
                className={styles.button}
                data-lab-action="reverse"
                disabled={!lastTravel}
                onClick={() => lastTravel && stage.replayTravel(lastTravel.toId, lastTravel.fromId)}
              >
                反向重播
              </button>
              <button
                type="button"
                className={styles.button}
                data-lab-action="reset"
                onClick={() => {
                  const defaults = resetLabTuning();
                  setTuning(defaults);
                  setJson(serializeLabTuning(defaults));
                  setReport({ ok: true, text: '已恢复摄像机参数（旅程与路线未动）' });
                }}
              >
                恢复摄像机参数
              </button>
            </div>

            {GROUPS.map((group) => (
              <div key={group.title} className={styles.group}>
                <span className={styles.groupTitle}>{group.title}</span>
                {group.keys.map((key) => {
                  const bound = CAMERA_TUNING_BOUNDS.find((item) => item.key === key);
                  if (!bound) return null;
                  const value = readTuningNumber(tuning, key);
                  return (
                    <div key={key} className={styles.row}>
                      <span className={styles.rowLabel}>
                        {bound.label}
                        {changed.includes(key) ? ' *' : ''}
                      </span>
                      <span className={styles.rowValue}>
                        {Number.isFinite(value) ? value.toFixed(bound.step < 0.1 ? 2 : 1) : '—'} {bound.unit}
                      </span>
                      <input
                        className={styles.slider}
                        type="range"
                        data-lab-key={key}
                        min={bound.min}
                        max={bound.max}
                        step={bound.step}
                        value={Number.isFinite(value) ? value : bound.min}
                        onChange={(event) => applyValue(key, Number(event.target.value))}
                      />
                    </div>
                  );
                })}
              </div>
            ))}

            {pending.length > 0 ? (
              <p className={styles.note} data-testid="camera-lab-pending">
                以下改动要重建轨道计划才生效（已存本地，刷新页面后生效）：
                {pending
                  .map((key) => CAMERA_TUNING_BOUNDS.find((item) => item.key === key)?.label ?? key)
                  .join('、')}
              </p>
            ) : null}

            <div className={styles.group}>
              <span className={styles.groupTitle}>参数 JSON</span>
              <textarea
                className={styles.textarea}
                data-testid="camera-lab-json"
                value={json}
                onChange={(event) => setJson(event.target.value)}
                spellCheck={false}
              />
              <div className={styles.buttons}>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="copy"
                  onClick={() => {
                    void navigator.clipboard?.writeText(json);
                    setReport({ ok: true, text: '已复制到剪贴板' });
                  }}
                >
                  复制
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="import"
                  onClick={handleImport}
                >
                  导入
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-lab-action="refresh-text"
                  onClick={() => setJson(serializeLabTuning(tuning))}
                >
                  刷新文本
                </button>
              </div>
              {report ? (
                <p
                  className={report.ok ? styles.report : styles.reportBad}
                  data-testid="camera-lab-report"
                  data-ok={report.ok ? '1' : '0'}
                >
                  {report.text}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>
    </>,
    document.body,
  );
}
