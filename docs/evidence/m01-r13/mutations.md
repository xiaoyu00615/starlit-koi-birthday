# M01-R1.3 变异探针记录

每个探针都是**先施加变异、跑测试、记录真实输出、再还原**。还原后 `grep -rn MUTANT src/ tests/` 为空。
原始日志在同目录：`mutation-A1-unit.txt`、`mutation-A2-e2e.json`、`mutation-B-unit.txt`、`mutation-B-e2e.json`、`mutation-B2-unit.txt`。
（`.log` 被仓库根 `.gitignore` 的 `*.log` 规则忽略，因此统一存成 `.txt`。）

> 两个 `*-e2e.json` 是 Playwright JSON reporter 的原始输出，但它会把 `webServer.env`（即整份进程环境变量）
> 一并写进报告，其中含本机真实的 API Key。入库前已删除 `config.webServer.env` 这一个分支，
> 统计（`stats`）与失败信息（`errors[].message` 等）完整保留——`741.2` / `1050` 这两个断言读数仍在文件里。

| 探针 | 变异 | 单测 | E2E | 判定 |
| --- | --- | --- | --- | --- |
| A1 | `FallbackArrivalClock.arm()` 改成空操作（时钟永不启动） | **红**：8 failed / 3 passed | **仍绿**（1 passed） | 只咬住单测，**不构成对 e2e 的有效探针** |
| A2 | `JourneyStage` 去掉 `|| !uiReady`（复现原缺陷：状态一进 traveling 就开始计时） | 不涉及 | **红**：`resumeToReveal + consumedBeforePause = 741.2ms`（阈值 1050） | 有效 |
| B | `createEntryLeg` 起点改回 `plan.entry.from`（忽略摄像机真实位置） | **红**：3 failed | **红**：两条用例均失败，`distance(entryFrom, 暂停位置) = 3.2508`（阈值 1） | 有效 |
| B2 | `createEntryLeg` 终点改回 `plan.entry.to`（固定目标） | **红**：5 failed，端点距离 `16.703`（期望 0） | 未跑（单测已足判） | 有效 |

## A1 为什么对 e2e 无效（如实记录）

`JourneyStage` 并不查询时钟的「是否在走」，而是自己按剩余量起定时器：

```ts
fallbackClock.resume(now);
const timer = window.setTimeout(() => arrive(nodeId), fallbackClock.remainingAt(now));
```

`arm()` 变空操作后 `remainingAt(now)` 仍返回满额 1200ms，定时器照样 1200ms 后触发，所以 e2e 观察不到差异。
**这是一个真实的覆盖缺口**：单测钉住了「时钟的语义」，e2e 钉住的是「UI 就绪前不消耗预算」，
而「计时起点真的接到就绪信号上」只有 A2 能咬住。因此本轮以 A2 作为 P1-A 的有效探针，A1 保留为诚实记录。

## A2 的实际失败输出

```
Error: expect(received).toBeGreaterThan(expected)
Expected: > 1050
Received:   741.2000000476837
  > 1013 |     expect(resumeToReveal + consumedBeforePause).toBeGreaterThan(1_050);
```

741ms 与修复前真实浏览器测得的 699 / 725 / 725ms 同量级（预算 1200ms，被首页 460ms 淡出吃掉大部分）。

## B 的实际失败输出

```
Error: expect(received).toBeLessThan(expected)
Expected: < 1
Received:   3.2507650044729295
  > 1060 |     expect(distance(retargeted.entryFrom!, pausePosition)).toBeLessThan(1);
```

即「改道后引导线仍从全景机位画起」，镜头会先回到起点附近再飞——与 P1-B 报告的缺陷一致。

## B2 的实际失败输出

```
Tests  5 failed | 6 passed (11)
AssertionError: expected 16.702996247874957 to be +0 // Object.is equality
AssertionError: expected 16.702996247874957 to be less than 1e-12
```

16.70 就是「相遇星停靠位」与「启程星停靠位」之间的距离，即末帧需要瞬移的量。
