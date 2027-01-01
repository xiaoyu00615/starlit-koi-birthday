import {
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import type { StarNodeSpec } from '@/engine/nodes/StarNodeConfig';
import { pickNodeAt } from '@/engine/nodes/StarNodeInteraction';
import { StarfieldStage, type StageStatus } from '@/engine/starfield/StarfieldStage';

import { isStarNodeId } from '@/features/journey/data/node-ids';
import { getStarNode } from '@/features/journey/data/nodes';
import { FALLBACK_ARRIVAL_MS, FallbackArrivalClock } from '@/features/journey/state/fallback-arrival';
import {
  exposeFallbackTimeline,
  monotonicNow,
  recordFallbackMark,
} from '@/features/journey/state/fallback-timeline';
import { useJourney } from '@/features/journey/state/useJourney';
import { useJourneyUiReady } from '@/features/journey/state/useJourneyUiReady';

import styles from './JourneyStage.module.css';

/**
 * 开发模式摄像机工作台（Camera Lab）的加载门。
 *
 * 生产构建里 `import.meta.env.DEV` 是 `false`、`VITE_EXPOSE_STAGE` 未设置，
 * 整个三元分支会被摇掉，下面的 `import()` 也一并消失——正常生产包既不会挂载
 * 面板，也不会把 Camera Lab 的代码打进 dist（D4 生产边界）。
 * `VITE_EXPOSE_STAGE=1` 只用于「拿生产包采集运动证据」的构建。
 */
const labEnabled = import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1';

const CameraLabPanel = labEnabled
  ? lazy(async () => {
      const mod = await import('@/features/journey/components/CameraLabPanel');
      return { default: mod.CameraLabPanel };
    })
  : null;

type JourneyStageProps = {
  /** 由装配层读取后下传：引擎不依赖 App Provider。 */
  reducedMotion: boolean;
};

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

  const { state, arrive, focusNode, resetJourney, setLabCandidate, complete, travelIntentRef, overviewRequest, setHoveredNodeId, setG22Info } = useJourney();
  const [status, setStatus] = useState<StageStatus>('ready');
  const [attempt, setAttempt] = useState(0);
  // Camera Lab 只在开发 / 证据构建里挂载（门在模块作用域，见文件顶部 `labEnabled`）。
  // `labStage` 只在同一个门后面被赋值，生产构建里永远是 null。
  const [labStage, setLabStage] = useState<StarfieldStage | null>(null);
  // Camera Lab 选择跨舞台重建保留（2026-12-29 真机故障：换路线
  // 重开 → orderKey 变化重建舞台 → 候选静默回 G7 默认，面板却还
  // 显示旧候选，于是尖角回来、终局不拉远、相机行为全变）。
  const labSelectionRef = useRef<{
    candidate: ReturnType<StarfieldStage['getPathCandidate']>;
    seed: number;
    debug: boolean;
  } | null>(null);

  // 最新状态镜像：只在 effect 里写，供「重建舞台」与事件回调读取。
  // 直接写 state 依赖会让每次状态变化都重建场景，那条路径必须避免。
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // G18/G19 入场门：记录上一个候选，只在「真的切到 G18/G19」时重置
  // 旅程回入场；舞台重建恢复 G18（上一个也是 G18）不重置，
  // 中途进度不丢。resetJourney 经 ref 调用，避免 effect 依赖抖动。
  const lastCandidateRef = useRef<string>('G7');
  const resetJourneyRef = useRef(resetJourney);
  const setG22InfoRef = useRef(setG22Info);
  useEffect(() => { setG22InfoRef.current = setG22Info; }, [setG22Info]);
  // G22 重开换线：记录重开前的 orderKey 与阶段，区分
  // 「order 变化重建舞台已换线」与「order 不变需手动换线」。
  const prevPhaseRef = useRef(state.phase);
  const prevOrderKeyRef = useRef('');
  const setLabCandidateRef = useRef(setLabCandidate);
  const completeRef = useRef(complete);
  useEffect(() => {
    resetJourneyRef.current = resetJourney;
    setLabCandidateRef.current = setLabCandidate;
    completeRef.current = complete;
  }, [resetJourney, setLabCandidate, complete]);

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
      onFinaleStateChange: (finaleState) => {
        // G20/G21：终局完全拉起来停稳（overview）后才展示
        // 完成选项——抵达最后一颗时不早弹。拉起中介绍常显。
        if (finaleState === 'overview'
          && (lastCandidateRef.current === 'G20' || lastCandidateRef.current === 'G21' || lastCandidateRef.current === 'G22')) {
          const current = stateRef.current;
          if (current.visited.length >= 7
            && (current.phase === 'arrived' || current.phase === 'completed')) {
            completeRef.current();
          }
        }
      },
      onCandidateChange: (candidate) => {
        const previous = lastCandidateRef.current;
        lastCandidateRef.current = candidate;
        setLabCandidateRef.current(candidate);
        // 切到 G18/G19 = 回到入场：清进度回 idle，页面呈现入场
        // （G19 为空星空，七星/主线隐藏，点击开始才渐入）。
        // 界面，点击开始才飞第一颗星（修复「入场界面没有、
        // 直接飞到第二颗星」：旧流程入场在切候选前已被自动
        // begin 消费、第一颗已 visited，继续探索自然去第二颗）。
        if ((candidate === 'G18' && previous !== 'G18')
          || (candidate === 'G19' && previous !== 'G19')
          || (candidate === 'G20' && previous !== 'G20')
          || (candidate === 'G21' && previous !== 'G21')
          || (candidate === 'G22' && previous !== 'G22')) {
          resetJourneyRef.current();
        }
      },
      onG22RouteChange: (info) => {
        setG22InfoRef.current(info);
      },
    });

    if (!stage) {
      setStatus('unsupported');
      return;
    }

    stageRef.current = stage;
    stage.start();

    // 重建后恢复 Lab 选择（候选/图案种子/调试视图），再走下面的
    // snap/travel 接线，保证重开后飞的还是用户选的那一版。
    const preserved = labSelectionRef.current;
    if (preserved && preserved.candidate !== stage.getPathCandidate()) {
      stage.setG13Seed(preserved.seed);
      stage.setPathCandidate(preserved.candidate);
    }
    if (preserved?.debug) {
      stage.setCameraDebugView(true);
    }

    // 仅开发 / 测试环境暴露舞台，用于端到端点击星点、位姿采样与构图调试。
    // 生产构建里两个条件都为假，这段会被摇掉。
    // VITE_EXPOSE_STAGE=1 只用于「用生产包采集运动证据」，默认不设置，
    // 因此正常的生产构建不会带上这个调试入口。
    if (import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1') {
      (window as unknown as { __MEMORIA_STAGE__?: StarfieldStage }).__MEMORIA_STAGE__ = stage;
      setLabStage(stage);
    }

    const current = stateRef.current;

    if (current.focusId && (current.phase === 'arrived' || current.phase === 'completed')) {
      stage.snapTo(current.focusId);
    } else if (current.phase === 'traveling' && current.focusId) {
      stage.travelTo(current.focusId, travelIntentRef.current ?? undefined);
      if (current.paused) {
        stage.pauseTravel();
      }
    }

    stage.setVisited(current.visited);

    const handleResize = () => stage.resize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      labSelectionRef.current = {
        candidate: stage.getPathCandidate(),
        seed: stage.getG13Info().seed,
        debug: stage.isCameraDebugViewEnabled(),
      };
      stage.dispose();
      stageRef.current = null;
      hoverRef.current = null;
    };
    // orderKey 已完整代表访问顺序；state 的其余变化不应重建场景。
  }, [orderKey, reducedMotion, attempt, arrive, travelIntentRef]);

  useEffect(() => {
    const stage = stageRef.current;

    if (!stage) {
      return;
    }

    if (state.phase === 'traveling' && state.focusId) {
      stage.travelTo(state.focusId, travelIntentRef.current ?? undefined);
      return;
    }

    // 完成时镜头留在最后一颗星上（完成面板压在星图上），不回全景。
    if (state.phase === 'idle' || state.phase === 'skipped') {
      stage.showOverview();
    }
  }, [state.phase, state.focusId, travelIntentRef]);

  // G22 重开（终局「重新走一遍」/重置）换一条新线路+行星组合：
  // order 变化时舞台重建已自动抽新线，不重复抽；order 不变时
  // 在此手动 regenerate，保证每次重开都与上次不同。
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    const prevOrderKey = prevOrderKeyRef.current;
    prevPhaseRef.current = state.phase;
    prevOrderKeyRef.current = orderKey;
    if (
      state.phase === 'idle'
      && (prevPhase === 'completed' || prevPhase === 'arrived')
      && lastCandidateRef.current === 'G22'
      && prevOrderKey === orderKey
    ) {
      stageRef.current?.regenerateG22Route();
    }
  }, [state.phase, orderKey]);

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

  // G20 节点介绍「看全景」：手动触发终局拉起，停稳后由
  // onFinaleStateChange 展示完成/重来选项。
  const lastOverviewRequestRef = useRef(0);
  useEffect(() => {
    if (overviewRequest === lastOverviewRequestRef.current) return;
    lastOverviewRequestRef.current = overviewRequest;
    stageRef.current?.playFinale();
  }, [overviewRequest]);

  /**
   * 没有可用引擎时的兜底节拍。
   *
   * 正常情况下「抵达」由引擎在点亮动画过半时回调；但 WebGL 不可用或上下文丢失时
   * 舞台为 null，那条回调永远不会来——旅程会永远停在「正在穿越」。
   * 降级文案写着「旅程仍然可以继续」，所以这里必须自己把进度推过去。
   *
   * 什么时候开始走（M01-R1.3 / P1-A）：**只在旅程 UI 就绪之后**。
   * 首页点「开始探索」会先把状态切到 `traveling`，再等 460ms 淡出才导航，
   * 那 460ms 里暂停按钮根本不存在；早期让倒计时从状态变化起算，等于在
   * 用户看不见的时候烧掉一半预算（实测首跳只剩 699ms，慢机上按钮还没出现
   * 就已经抵达）。现在这条时钟只认 `useJourneyUiReady()`。
   */
  // 用 state 承载这个「一次创建、终身复用」的实例：render 期读 ref 会被
  // react-hooks/refs 判为非法，而这里确实需要拿到同一个对象去接依赖数组。
  const [fallbackClock] = useState(() => new FallbackArrivalClock(FALLBACK_ARRIVAL_MS));

  const uiReady = useJourneyUiReady();

  // 记账接口挂到 window：验收要读的八个时刻都在这里（仅开发 / 证据构建）。
  useEffect(() => {
    if (import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1') {
      exposeFallbackTimeline(window);
    }
  }, []);

  // 换目标：预算补满，等新的就绪 / 恢复信号。
  useEffect(() => {
    fallbackClock.retarget();
  }, [fallbackClock, state.focusId]);

  // 离开飞行态（抵达 / 跳过 / 重新开始）也回到满额，下一跳不继承上一跳的花销。
  useEffect(() => {
    if (state.phase !== 'traveling') {
      fallbackClock.retarget();
    }
  }, [fallbackClock, state.phase]);

  useEffect(() => {
    // 三条「不许走表」的理由，一律先冻结再说：
    //   1) 引擎可用——抵达由引擎回调，兜底时钟完全不参与；
    //   2) 不在飞行——已经抵达 / 跳过 / 还没开始；
    //   3) UI 未就绪——暂停按钮还没挂载，用户此刻什么都点不到。
    if (status === 'ready' || state.phase !== 'traveling' || !state.focusId || !uiReady) {
      if (fallbackClock.isRunning) {
        recordFallbackMark('clock-freeze');
      }
      fallbackClock.pause(monotonicNow());
      return;
    }

    // 暂停：冻结余量，恢复后从余量继续（不重新计时）。
    if (state.paused) {
      if (fallbackClock.isRunning) {
        recordFallbackMark('clock-freeze');
      }
      fallbackClock.pause(monotonicNow());
      return;
    }

    const nodeId = state.focusId;
    const now = monotonicNow();
    // 第一次启动与「暂停后再启动」是两件事：前者绑 UI 就绪，后者绑恢复点击。
    const restarting = fallbackClock.isRunning || fallbackClock.remainingMs < FALLBACK_ARRIVAL_MS;
    fallbackClock.resume(now);
    recordFallbackMark(restarting ? 'clock-resume' : 'clock-start', fallbackClock.remainingMs);

    const remaining = fallbackClock.remainingAt(now);
    const timer = window.setTimeout(() => {
      // 到期是一个时刻，「揭晓渲染」是另一个时刻——两者之差就是 React 提交 + DOM 更新。
      recordFallbackMark('due');
      arrive(nodeId);
    }, remaining);

    return () => {
      window.clearTimeout(timer);
      // 任何依赖变化都先把已消耗的时间记进余量，下一次从余量继续。
      if (fallbackClock.isRunning) {
        recordFallbackMark('clock-freeze');
      }
      fallbackClock.pause(monotonicNow());
    };
  }, [status, state.phase, state.focusId, state.paused, uiReady, arrive, fallbackClock]);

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
      // G21：hover 哪个节点就展示哪个节点信息（终局面板读
      // context）；只展示、不飞行。离开星点不清除，信息常留
      // 到 hover 下一颗为止（移动端点按同理，见 handleClick）。
      if (hit && isStarNodeId(hit)) {
        setHoveredNodeId(hit);
      }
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

    // G21 简化流程：点星不飞行（无自由探索/直飞/回程），
    // 点按只展示该节点信息（移动端无 hover 的等价操作）。
    if (lastCandidateRef.current === 'G21' || lastCandidateRef.current === 'G22') {
      if (isStarNodeId(hit)) {
        hoverRef.current = hit;
        stage.setHovered(hit);
        setHoveredNodeId(hit);
      }
      return;
    }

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

      {CameraLabPanel && labStage ? (
        <Suspense fallback={null}>
          <CameraLabPanel stage={labStage} />
        </Suspense>
      ) : null}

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
