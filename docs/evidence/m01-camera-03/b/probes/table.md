| ID | 改动 | 状态 | 新增失败 | 判据变化 | 还原 |
| --- | --- | --- | --- | --- | --- |
| M-01 | 丢掉 speedProfile（时间—位置映射退化为等速） | KILLED | 4 | — | ok |
| M-01b | 【补充】只把 speedShaping 打开（不改 src），看矩阵能否看见曲率自适应 | CONFIG_EXPERIMENT | — | — | — |
| M-01c | 【归因】shaping 打开 + 丢掉 speedProfile（两处补丁，仅用于定性） | CONFIG_EXPERIMENT | — | — | — |
| M-02 | N_h 退回水平垂线 | NOT_APPLICABLE | — | — | — |
| M-03 | 包络 σ ≡ 1（端点/中段收拢全部失效） | KILLED | 1 | — | ok |
| M-04 | ceiling 退回死代码写法 | KILLED | 2 | #8:fail 6→4；#8:pass 36→38 | ok |
| M-05 | arrivalSnap 强制写 0（伪造该指标） | KILLED | 1 | — | ok |
| M-06 | 入场段套伴轨偏移 | NOT_APPLICABLE | — | — | — |
| M-07 | endOffset 用烘焙几何（终点偏移不对齐段尾轨道点） | KILLED | 0 | #14:fail 42→39；#14:pass 0→3 | ok |
| M-08 | isAtNodeArrival 只试正向 | KILLED | 1 | — | ok |
| M-09 | requiredRateAt 用**几何基础时长**替代实际计划时长（A04 修掉的两个错位之一） | KILLED | 4 | — | ok |
| M-09b | 航段局部时间不重置（等价于用多段全局累计时间） | KILLED | 1 | — | ok |
| M-10 | peakSpeedOf 不加 deviation | NO_OP | — | — | — |
| M-11 | 采样用 performance.now()（破坏可复现性） | KILLED | 13 | — | ok |
| M-12 | 证据不写 gitSha | NOT_APPLICABLE | — | — | — |
| M-13 | canary 用 ...process.env（凭据隔离失效） | DEFERRED_TO_GREEN | — | — | — |
| M-14 | splitLegAtNodes 忽略 via（中途停靠点不切段） | KILLED | 1 | — | ok |
| M-15 | 出发残余直接比 0（不减稳态） | NO_OP | — | — | — |
| M-16 | MIN_CHORD_ARC 调回 0.6 当下界 | POLICY_PENDING | — | — | — |
| M-17 | snapCorrectionDeg 只读 aligned（早退帧量不到残差） | KILLED | 1 | — | ok |
| M-18 | 角速度阈值写回 95（去掉 /π 的精确式） | KILLED | 0 | #6:fail 0→32；#6:pass 42→10 | ok |
| M-19 | introExcessDeg 顶替 introResidualDeg 当判据 | KILLED | 1 | #10:pass 42→0；#11:record 42→0；#12:pending 42→0；#13:deferred 42→0；#14:fail 42→0；#15:fail 42→0；#1:pass 42→0；#2:pass 42→0；#3:fail 24→0；#3:pass 18→0；#4:fail 22→0；#4:pass 20→0；#5:fail 24→0；#5:pass 18→0；#6:pass 42→0；#7:fail 42→0；#8:fail 6→0；#8:pass 36→0；#9:record 42→0 | ok |
| M-20 | 8 秒时长上限抬高到 100（上限形同虚设） | KILLED | 2 | #8:fail 6→4；#8:pass 36→38 | ok |
| M-24 | 【B02 回归】飞行中改参数重新污染当前计划（update 读 desired 而不是快照） | KILLED | 1 | — | ok |
| M-25 | 【B03 回归】内部节点不再锚定（恢复 G0：偏移恒贴瞬时切向） | KILLED | 65 | — | ok |
| M-22 | positionProgress 忽略 profile（时间映射存在但从不参与求值） | KILLED | 4 | — | ok |
| M-23 | 【负对照】账本谎报「本段启用了时间映射」 | KILLED | 2 | — | ok |
| M-21 | 【负对照】伪造权威姿态量测字段：本帧没跑 ⑥ 也报「跑了」 | KILLED | 1 | — | ok |
