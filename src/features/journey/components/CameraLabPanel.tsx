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
import type { CameraSnapshot, StarfieldStage } from '../../../engine/starfield/StarfieldStage';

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

type Tone = 'overlay' | 'path' | 'travel' | 'look';

const GROUPS: { title: string; keys: string[] }[] = [
  { title: '镜头', keys: ['fov'] },
  { title: '速度 / 时长', keys: ['cruiseSpeed', 'minDuration', 'maxDuration'] },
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
  });
  const [snapshot, setSnapshot] = useState<CameraSnapshot | null>(null);
  const [fps, setFps] = useState(0);
  const [json, setJson] = useState(() => serializeLabTuning(readStoredTuning()));
  const [report, setReport] = useState<{ ok: boolean; text: string } | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);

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
  }, [flags, snapshot, stage, open]);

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
          <span className={styles.title}>CAMERA LAB</span>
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
            <div className={styles.readout} data-testid="camera-lab-readout">
              {rows.map((row) => (
                <Fragment key={row.label}>
                  <span className={styles.rowLabel}>{row.label}</span>
                  <span className={styles.rowValue}>{row.value}</span>
                </Fragment>
              ))}
              <span className={styles.rowLabel}>FPS</span>
              <span className={styles.rowValue}>{fps}</span>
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
                  {key === 'overlay' ? '调试叠加' : key === 'path' ? '路径标向' : key === 'travel' ? '前进方向' : '前视连线'}
                </label>
              ))}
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
                  setReport({ ok: true, text: '已恢复默认参数' });
                }}
              >
                恢复默认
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
