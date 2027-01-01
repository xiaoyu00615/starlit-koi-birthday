import type { PathCandidateId } from '../../../../engine/camera/CameraPathCandidates';
import type { StarfieldStage } from '../../../../engine/starfield/StarfieldStage';
import styles from '../CameraLabPanel.module.css';

/**
 * G22 Lab 区域（模块化子组件）：当前随机线路的种子/家族/指纹/
 * 几何差异、行星组合名单，以及「换一条」按钮（保证与当前不同）。
 */
export function G22RouteSection({
  stage,
  pathId,
  onReport,
  resetJourney,
}: {
  stage: StarfieldStage;
  pathId: PathCandidateId;
  onReport: (text: string) => void;
  resetJourney: () => void;
}) {
  const info = pathId === 'G22' ? stage.getG22Info() : null;
  return (
    <div data-testid="g22-route-section">
      <div className={styles.buttons}>
        <button
          type="button"
          className={styles.button}
          data-lab-action="g22-regenerate"
          onClick={() => {
            const next = stage.regenerateG22Route();
            if (next) {
              resetJourney();
              onReport(
                `已换一条：${next.familyLabel} · 种子 ${next.seed} · 指纹 ${next.fingerprint}`
                + '，已回空星空入场。',
              );
            } else {
              onReport('先切到 G22 再换一条。');
            }
          }}
        >
          换一条随机线路
        </button>
      </div>
      {info ? (
        <p className={styles.note} data-testid="g22-route-info">
          G22 当前线路：{info.familyLabel}（{info.family}）· 种子 {info.seed}
          {' '}· 指纹 {info.fingerprint}
          {' '}· 与最近历史几何差异 {Number.isFinite(info.minHistoryDistance)
            ? `${info.minHistoryDistance.toFixed(1)}u`
            : '首条'}
          {' '}· 行星：{info.planets.map((p) => `${p.name}（${p.typeLabel}）`).join('、')}
        </p>
      ) : (
        <p className={styles.note}>
          G22：每次打开/重开随机生成不重复线路（9 家族+参数随机，
          避开最近 5 条），七节点从 18 个行星档案抽 7 个不重复。
          切到 G22 查看当前种子/家族/指纹。
        </p>
      )}
    </div>
  );
}
