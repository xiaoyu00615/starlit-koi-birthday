import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import { useJourney } from '../state/useJourney';

import styles from './CompletionPanel.module.css';

/**
 * 旅程完成。
 * 不弹庆祝彩带，也不刷成绩——只把七颗星留在地图上，给一个继续往下走的入口。
 */
export function CompletionPanel() {
  const {
    arrivedCount, orderedNodes, restart, labCandidate,
    hoveredNodeId, setHoveredNodeId, state, g22Info,
  } = useJourney();
  const isG21 = labCandidate === 'G21' || labCandidate === 'G22';
  const isG22 = labCandidate === 'G22';
  const planetOf = (nodeId: string) => (isG22
    ? g22Info?.planets.find((p) => p.nodeId === nodeId)
    : undefined);
  // G21 终局：hover/点按哪个节点展示哪个节点信息；未 hover
  // 时默认展示最后一颗（旅程终点），信息区不空。
  // 节点条按叙事序号 01→07 排（旅程顺序是随机的，终局
  // 展示按序号读才顺）；默认信息为 07 永恒星。
  const narrativeNodes = [...orderedNodes].sort(
    (a, b) => a.routeMetadata.step - b.routeMetadata.step,
  );
  const infoNode = isG21
    ? orderedNodes.find((node) => node.id === hoveredNodeId)
      ?? narrativeNodes[narrativeNodes.length - 1]
    : undefined;
  const infoBlessing = infoNode ? state.blessings[infoNode.id] : undefined;

  return (
    <section
      className={isG21 ? `${styles.panel} ${styles.panelG21}` : styles.panel}
      aria-labelledby="journey-complete-title"
      data-testid="journey-complete"
    >
      <div className={styles.inner}>
        <p className={styles.eyebrow}>七颗星都已点亮</p>

        <h2 className={styles.title} id="journey-complete-title">
          旅程到这里，但星图还在。
        </h2>

        <p className={styles.body}>
          {isG21
            ? '七颗星已经连成完整的星图。把鼠标移到任意一颗星上（移动端点按），就能看到它的故事；准备好之后，进入登录，继续后面的内容。'
            : `你已经走过 ${arrivedCount} 颗星。它们不会熄灭——下次回到这里，它们仍按你走过的顺序亮着。真正的星域还在前面：那里可以收存照片、声音和故事。`}
        </p>

        {isG21 ? (
          <>
            <ul className={styles.chips} aria-label="七颗星（经过或点按查看信息）">
              {narrativeNodes.map((node) => (
                <li key={node.id}>
                  <button
                    type="button"
                    className={
                      infoNode?.id === node.id
                        ? `${styles.chip} ${styles.chipActive}`
                        : styles.chip
                    }
                    data-testid={`finale-node-${node.id}`}
                    aria-pressed={infoNode?.id === node.id}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onFocus={() => setHoveredNodeId(node.id)}
                    onClick={() => setHoveredNodeId(node.id)}
                  >
                    <span className={styles.starDot} aria-hidden="true" />
                    {String(node.routeMetadata.step).padStart(2, '0')} {planetOf(node.id)?.name ?? node.title}
                  </button>
                </li>
              ))}
            </ul>

            {infoNode ? (
              <div className={styles.nodeInfo} data-testid="finale-node-info" data-node-id={infoNode.id}>
                <p className={styles.nodeInfoMeta}>
                  {String(infoNode.routeMetadata.step).padStart(2, '0')}
                  {' · '}
                  {planetOf(infoNode.id)?.typeLabel ?? infoNode.routeMetadata.caption}
                  {' · '}
                  {planetOf(infoNode.id)?.epithet ?? infoNode.essence}
                </p>
                <h3 className={styles.nodeInfoTitle} data-planet-name={planetOf(infoNode.id)?.name}>
                  {planetOf(infoNode.id)?.name ?? infoNode.title}
                </h3>
                <p className={styles.body}>{planetOf(infoNode.id)?.intro ?? infoNode.description}</p>
                {infoBlessing ? (
                  <p className={styles.nodeInfoBlessing}>{infoBlessing}</p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <ul className={styles.stars} aria-label="本次点亮的星">
            {orderedNodes.map((node) => (
              <li key={node.id} className={styles.star}>
                <span className={styles.starDot} aria-hidden="true" />
                <span className={styles.starTitle}>{node.title}</span>
              </li>
            ))}
          </ul>
        )}

        {labCandidate === 'G20' ? (
          <p className={styles.body} data-testid="g20-direct-hint">
            点击任意一颗星，镜头会直接转过去飞到它身边；到节点后用「上一个 / 下一个」则沿星轨普通飞行，介绍会一直留着。
          </p>
        ) : null}

        <div className={styles.actions}>
          {isG21 ? (
            <Button to={paths.login} data-testid="enter-login">
              进入登录
            </Button>
          ) : (
            <Button to={paths.entry}>进入银河入口</Button>
          )}
          <button type="button" className={styles.again} onClick={restart}>
            {isG22 ? '换一条新线路再走' : isG21 ? '重新走一遍' : '换一条路线再走一次'}
          </button>
        </div>
      </div>
    </section>
  );
}
