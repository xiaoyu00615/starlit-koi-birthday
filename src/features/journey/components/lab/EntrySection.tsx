import type { EntrySequenceSettings } from '../../../../engine/camera-core/entrySequence';
import type { StarRecessionSettings } from '../../../../engine/camera-core/starRecession';
import type { PathCandidateId } from '../../../../engine/camera/CameraPathCandidates';
import type { StarfieldStage } from '../../../../engine/starfield/StarfieldStage';
import styles from '../CameraLabPanel.module.css';

/** Lab 空星空入场与星空后退区域（G22 模块化拆分自 CameraLabPanel）。 */
export function EntrySection({
  stage, pathId, entrySettings, setEntrySettingsState,
  recession, setRecessionState,
}: {
  stage: StarfieldStage;
  pathId: PathCandidateId;
  entrySettings: EntrySequenceSettings;
  setEntrySettingsState: (settings: EntrySequenceSettings) => void;
  recession: StarRecessionSettings;
  setRecessionState: (settings: StarRecessionSettings) => void;
}) {
  return (
    <div className={styles.group} data-testid="camera-lab-g19">
      <span className={styles.groupTitle}>
        G19–G22 空星空入场与星空后退（当前 {pathId}）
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
        切 G19–G22 回到空星空（七星/主线隐藏）；点「开始探索」镜头前移、
        首星渐入、主线逐段生长。G19 后退默认克制（强度 0.35）；
        G20 入场明确向前（积分后退+首星迎面变大+FOV 微收窄，
        后退默认 0.62）。入场时长改动在空星空时立即重置机位。
      </p>
    </div>
  );
}
