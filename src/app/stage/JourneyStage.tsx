import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

import type { StarNodeSpec } from '@/engine/nodes/StarNodeConfig';
import { pickNodeAt } from '@/engine/nodes/StarNodeInteraction';
import { StarfieldStage, type StageStatus } from '@/engine/starfield/StarfieldStage';

import { isStarNodeId } from '@/features/journey/data/node-ids';
import { getStarNode } from '@/features/journey/data/nodes';
import { useJourney } from '@/features/journey/state/useJourney';

import styles from './JourneyStage.module.css';

type JourneyStageProps = {
  /** 由装配层读取后下传：引擎不依赖 App Provider。 */
  reducedMotion: boolean;
};

/** 无引擎时的抵达节拍（毫秒）。比正常飞行短，不让用户干等。 */
const FALLBACK_ARRIVAL_MS = 1200;

/**
 * 三维舞台的 React 宿主。
 *
 * 它挂在 RootLayout 上（不是某个页面里），所以从 `/` 跳到 `/journey`
 * 时同一个场景、同一台摄像机会被复用——这是「穿梭不重置」的前提。
 *
 * 分工：
 *   旅程状态（features/journey/state）决定「去哪、要不要暂停」；
 *   舞台（engine）决定「怎么飞」；
 *   本组件只做接线，不持有动画逻辑。
 */
export function JourneyStage({ reducedMotion }: JourneyStageProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<StarfieldStage | null>(null);
  const hoverRef = useRef<string | null>(null);

  const { state, arrive, focusNode } = useJourney();
  const [status, setStatus] = useState<StageStatus>('ready');
  const [attempt, setAttempt] = useState(0);

  // 最新状态镜像：只在 effect 里写，供「重建舞台」与事件回调读取。
  // 直接写 state 依赖会让每次状态变化都重建场景，那条路径必须避免。
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const orderKey = state.order.join('|');

  useEffect(() => {
    const host = hostRef.current;

    if (!host) {
      return;
    }

    // 访问顺序决定星轨形状，因此顺序变化（重新开始 / 新种子）才重建场景。
    const specs: StarNodeSpec[] = orderKey
      .split('|')
      .filter(isStarNodeId)
      .map((id) => {
        const node = getStarNode(id);
        return {
          id: node.id,
          position: node.position,
          tint: node.visualStyle.tint,
          haloRadius: node.visualStyle.haloRadius,
        };
      });

    const stage = StarfieldStage.create({
      host,
      nodes: specs,
      reducedMotion,
      onArrive: (id) => {
        if (isStarNodeId(id)) {
          arrive(id);
        }
      },
      onStatusChange: setStatus,
    });

    if (!stage) {
      setStatus('unsupported');
      return;
    }

    stageRef.current = stage;
    stage.start();

    // 仅开发 / 测试环境暴露舞台，用于端到端点击星点、位姿采样与构图调试。
    // 生产构建里两个条件都为假，这段会被摇掉。
    // VITE_EXPOSE_STAGE=1 只用于「用生产包采集运动证据」，默认不设置，
    // 因此正常的生产构建不会带上这个调试入口。
    if (import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1') {
      (window as unknown as { __MEMORIA_STAGE__?: StarfieldStage }).__MEMORIA_STAGE__ = stage;
    }

    const current = stateRef.current;

    if (current.focusId && (current.phase === 'arrived' || current.phase === 'completed')) {
      stage.snapTo(current.focusId);
    } else if (current.phase === 'traveling' && current.focusId) {
      stage.travelTo(current.focusId);
      if (current.paused) {
        stage.pauseTravel();
      }
    }

    stage.setVisited(current.visited);

    const handleResize = () => stage.resize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      stage.dispose();
      stageRef.current = null;
      hoverRef.current = null;
    };
    // orderKey 已完整代表访问顺序；state 的其余变化不应重建场景。
  }, [orderKey, reducedMotion, attempt, arrive]);

  useEffect(() => {
    const stage = stageRef.current;

    if (!stage) {
      return;
    }

    if (state.phase === 'traveling' && state.focusId) {
      stage.travelTo(state.focusId);
      return;
    }

    // 完成时镜头留在最后一颗星上（完成面板压在星图上），不回全景。
    if (state.phase === 'idle' || state.phase === 'skipped') {
      stage.showOverview();
    }
  }, [state.phase, state.focusId]);

  /**
   * 暂停 / 恢复只调用引擎的冻结接口：
   * 不销毁场景、不重建曲线、不回起点，位姿与剩余飞行时间都保留在引擎里。
   */
  useEffect(() => {
    const stage = stageRef.current;

    if (!stage) {
      return;
    }

    if (state.paused) {
      stage.pauseTravel();
    } else {
      stage.resumeTravel();
    }
  }, [state.paused]);

  useEffect(() => {
    stageRef.current?.setVisited(state.visited);
  }, [state.visited]);

  /**
   * 没有可用引擎时的兜底节拍。
   *
   * 正常情况下「抵达」由引擎在点亮动画过半时回调；但 WebGL 不可用或上下文丢失时
   * 舞台为 null，那条回调永远不会来——旅程会永远停在「正在穿越」。
   * 降级文案写着「旅程仍然可以继续」，所以这里必须自己把进度推过去。
   *
   * 暂停时冻结剩余时间，恢复后从剩余量继续（没有引擎也要有可暂停的时钟）。
   */
  const remainingRef = useRef(FALLBACK_ARRIVAL_MS);

  useEffect(() => {
    remainingRef.current = FALLBACK_ARRIVAL_MS;
  }, [state.focusId]);

  useEffect(() => {
    if (status === 'ready') {
      return;
    }

    if (state.phase !== 'traveling' || !state.focusId || state.paused) {
      return;
    }

    const nodeId = state.focusId;
    const budget = remainingRef.current;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => arrive(nodeId), budget);

    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, budget - (Date.now() - startedAt));
    };
  }, [status, state.phase, state.focusId, state.paused, arrive]);

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;

    if (!stage) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const width = Math.max(rect.width, 1);
    const height = Math.max(rect.height, 1);

    stage.setPointer((x / width) * 2 - 1, -((y / height) * 2 - 1));

    const hit = pickNodeAt(stage.getScreenNodes(), x, y);

    if (hit !== hoverRef.current) {
      hoverRef.current = hit;
      stage.setHovered(hit);
      event.currentTarget.style.cursor = hit ? 'pointer' : '';
    }
  };

  const handlePointerLeave = () => {
    hoverRef.current = null;
    stageRef.current?.setHovered(null);
  };

  /**
   * 点击命中：
   * 用**这次点击的真实坐标**重新做命中测试，而不是读 `hoverRef`。
   * 手机上直接轻触不会有 pointermove，读 hover 会永远点不中任何星。
   */
  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const stage = stageRef.current;

    if (!stage) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const hit = pickNodeAt(
      stage.getScreenNodes(),
      event.clientX - rect.left,
      event.clientY - rect.top,
    );

    const current = stateRef.current;
    const interactive =
      current.phase === 'arrived' ||
      current.phase === 'completed' ||
      (current.phase === 'traveling' && current.paused);

    if (!interactive || !isStarNodeId(hit)) {
      return;
    }

    focusNode(hit);
  };

  return (
    <div className={styles.layer}>
      <div
        ref={hostRef}
        className={styles.host}
        data-testid="starfield-host"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onClick={handleClick}
      />

      {status !== 'ready' ? (
        <div className={styles.fallback} role="status" data-stage-status={status}>
          <p className={styles.fallbackText}>
            {status === 'unsupported'
              ? '当前环境未启用 WebGL，已切换为简化星空。旅程仍然可以继续。'
              : '星域渲染已暂停，这里先保留静态星空。'}
          </p>
          {status === 'context-lost' ? (
            <button
              type="button"
              className={styles.retry}
              onClick={() => setAttempt((value) => value + 1)}
            >
              重新点亮星域
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
