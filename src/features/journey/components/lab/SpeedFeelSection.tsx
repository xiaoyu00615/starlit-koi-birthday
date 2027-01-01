import { G17_BEZIER_PRESETS, type BezierSpeedShape } from '../../../../engine/camera-core/bezier';
import type { DebugSnapshot } from '../../../../engine/camera-core/debug';
import type { SpeedFeelSettings } from '../../../../engine/camera-core/speedFeel';
import type { PathCandidateId } from '../../../../engine/camera/CameraPathCandidates';
import type { StarfieldStage } from '../../../../engine/starfield/StarfieldStage';
import styles from '../CameraLabPanel.module.css';

/** Lab 贝塞尔变速与速度感区域（G22 模块化拆分自 CameraLabPanel）。 */
export function SpeedFeelSection({
  stage, pathId, bezierShape, setBezierShapeState,
  speedFeel, setSpeedFeelState, debugSnapshot,
}: {
  stage: StarfieldStage;
  pathId: PathCandidateId;
  bezierShape: BezierSpeedShape;
  setBezierShapeState: (shape: BezierSpeedShape) => void;
  speedFeel: SpeedFeelSettings;
  setSpeedFeelState: (settings: SpeedFeelSettings) => void;
  debugSnapshot: DebugSnapshot | null;
}) {
  return (
    <div className={styles.group} data-testid="camera-lab-g17">
      <span className={styles.groupTitle}>
        G17–G22 贝塞尔变速与速度感（当前 {pathId}）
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
          切到 G17–G22 飞一段后，这里显示速度-时间曲线（每两个节点一次完整贝塞尔变速）。
        </p>
      )}
      <p className={styles.note}>
        形状滑杆下一段生效；效果开关实时生效可对比。正式画面仍只有一根主线，调试多线在上方开关。
      </p>
    </div>
  );
}
