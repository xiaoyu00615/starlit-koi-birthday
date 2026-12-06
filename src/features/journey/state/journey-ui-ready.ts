/**
 * 「旅程 UI 就绪」信号。
 *
 * 定义：**暂停按钮真的挂载在 DOM 里、没有被禁用**。不是「路由变了」、
 * 也不是「状态进入 traveling」——那两个都会早于用户能看见、能点击的时刻。
 *
 * 谁标记：`JourneyHud` 在暂停按钮挂载 / 卸载时标记。这样协议只有一条：
 * 「能按暂停」等价于「UI 就绪」，降级模式的兜底节拍只在这个信号之后才走。
 *
 * 为什么用模块级单例而不是 React context：`JourneyStage` 挂在 RootLayout 上，
 * `JourneyHud` 在 `<Outlet/>` 里的页面中，两者是兄弟；而且引擎侧需要一个
 * 不经过 props 传递的读取点。订阅用 `useSyncExternalStore`，读写都在 React
 * 提交之后发生，不涉及渲染期副作用。
 */

type Listener = () => void;

const listeners = new Set<Listener>();
let ready = false;

export function isJourneyUiReady(): boolean {
  return ready;
}

export function markJourneyUiReady(): void {
  if (ready) {
    return;
  }
  ready = true;
  for (const listener of listeners) {
    listener();
  }
}

export function markJourneyUiUnready(): void {
  if (!ready) {
    return;
  }
  ready = false;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeJourneyUiReady(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅测试使用：复位信号，避免用例之间互相污染。 */
export function resetJourneyUiReady(): void {
  ready = false;
  listeners.clear();
}
