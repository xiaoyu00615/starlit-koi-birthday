| ID | 改动 | 状态 | 新增失败 | 判据变化 | 还原 |
| --- | --- | --- | --- | --- | --- |
| M-01 | 丢掉时间—位置映射（执行层退化为等速缓动） | KILLED | 4 | #14:fail 41→36；#14:pass 1→6；#3:fail 26→20；#3:pass 16→22；#4:fail 22→16；#4:pass 20→26；#5:fail 23→17；#5:pass 19→25；#8:fail 8→5；#8:pass 34→37 | ok |
| M-01b | 【补充】只把 speedShaping 打开（不改 src），看矩阵能否看见曲率自适应 | CONFIG_EXPERIMENT | — | — | — |
| M-01c | 【归因】shaping 打开 + 丢掉 speedProfile（两处补丁，仅用于定性） | CONFIG_EXPERIMENT | — | — | — |
| M-02 | N_h 退回水平垂线 | NOT_APPLICABLE | — | — | — |
| M-03 | 包络 σ ≡ 1（端点/中段收拢全部失效） | KILLED | 2 | — | ok |
| M-04 | ceiling 退回死代码写法 | KILLED | 2 | #5:fail 23→24；#5:pass 19→18；#8:fail 8→6；#8:pass 34→36 | ok |
| M-05 | arrivalSnap 强制写 0（伪造该指标） | KILLED | 2 | — | ok |
| M-06 | 入场段套伴轨偏移 | NOT_APPLICABLE | — | — | — |
| M-07 | endOffset 用烘焙几何（终点偏移不对齐段尾轨道点） | KILLED | 0 | #14:fail 41→39；#14:pass 1→3 | ok |
| M-08 | isAtNodeArrival 只试正向 | KILLED | 1 | — | ok |
| M-09 | requiredRateAt 用**几何基础时长**替代实际计划时长（A04 修掉的两个错位之一） | KILLED | 4 | — | ok |
| M-09b | 航段局部时间不重置（等价于用多段全局累计时间） | KILLED | 1 | — | ok |
| M-10 | peakSpeedOf 不加 deviation | NO_OP | — | — | — |
| M-11 | 采样用 performance.now()（破坏可复现性） | KILLED | 1 | — | ok |
| M-12 | 证据不写 gitSha | NOT_APPLICABLE | — | — | — |
| M-13 | canary 用 ...process.env（凭据隔离失效） | DEFERRED_TO_GREEN | — | — | — |
| M-14 | splitLegAtNodes 忽略 via（中途停靠点不切段） | KILLED | 1 | — | ok |
| M-15 | 出发残余直接比 0（不减稳态） | NO_OP | — | — | — |
| M-16 | MIN_CHORD_ARC 调回 0.6 当下界 | POLICY_PENDING | — | — | — |
| M-17 | snapCorrectionDeg 只读 aligned（早退帧量不到残差） | EQUIVALENT_MUTANT | — | — | — |
| M-18 | 角速度阈值写回 95（去掉 /π 的精确式） | KILLED | 1 | #6:fail 0→36；#6:pass 42→6 | ok |
| M-19 | introExcessDeg 顶替 introResidualDeg 当判据 | KILLED | 2 | #10:pass 42→0；#11:record 42→0；#12:pending 42→0；#13:deferred 42→0；#14:fail 41→0；#14:pass 1→0；#15:pass 42→0；#1:pass 42→0；#2:pass 42→0；#3:fail 26→0；#3:pass 16→0；#4:fail 22→0；#4:pass 20→0；#5:fail 23→0；#5:pass 19→0；#6:pass 42→0；#7:pass 42→0；#8:fail 8→0；#8:pass 34→0；#9:record 42→0 | ok |
| M-20 | 8 秒时长上限抬高到 100（上限形同虚设） | KILLED | 2 | #5:fail 23→24；#5:pass 19→18；#8:fail 8→6；#8:pass 34→36 | ok |
| M-24 | 【B02 回归】飞行中改参数重新污染当前计划（update 读 desired 而不是快照） | KILLED | 1 | — | ok |
| M-25 | 【B03 回归】内部节点不再锚定（恢复 G0：偏移恒贴瞬时切向） | KILLED | 5 | — | ok |
| M-22 | positionProgress 忽略 profile（时间映射存在但从不参与求值） | KILLED | 4 | — | ok |
| M-23 | 【负对照】账本谎报「本段启用了时间映射」 | KILLED | 2 | — | ok |
| M-21 | 【负对照】伪造权威姿态量测字段：本帧没跑 ⑥ 也报「跑了」 | KILLED | 1 | — | ok |
| C-01 | 【C02 必测】遗漏 deviation（P = R + O，接轨补偿从不施加） | KILLED | 2 | — | ok |
| C-02 | 【C02 必测】用「一个最坏区间」代替空间的逐点积分 | KILLED | 10 | — | ok |
| C-03 | 【C02 必测】删除最终可行性确认（永远报 ESTIMATED） | KILLED | 2 | — | ok |
| C-04 | 【C00-2 必测】用错误的配置版本（窗口按「当前请求」而不是「本段冻结快照」算） | KILLED | 3 | — | ok |
| C-05 | 【C04 必测】恢复末端前视退化（段尾不混向构图点） | KILLED | 2 | — | ok |
| C-06 | 【C04 必测】恢复预算外强制补转（抵达融合在 raw=1 才结束） | SURVIVED | 0 | — | ok |
| C-07 | 【C04 必测 / R1-08 重定位】浏览器位姿分析器过滤抵达帧 | KILLED | 6 | — | ok |
| C-08 | 【C05 必测】破坏不规则步长（把引擎步长写成常数 1/60） | KILLED | 1 | — | ok |
| R1-NC1 | 负对照①：用轨道弧长代替镜头弧长做需求积分（量纲混用复发） | KILLED | 2 | — | ok |
| R1-NC2 | 负对照②：把积分时长强行压回基础时长（未重新验证就压缩） | KILLED | 4 | — | ok |
| R1-NC3 | 负对照③：规划器未接入执行器（映射算了但不用） | KILLED | 1 | — | ok |
| R1-NC4 | 负对照④：忽略未收敛的采样（收敛标志恒真） | KILLED | 1 | — | ok |
| R1-NC5 | 负对照⑤：删除最终可行性判定（计划一律自报 VERIFIED_FEASIBLE） | KILLED | 1 | — | ok |
| R1-NC6 | 负对照⑥：无条件末帧复制（恢复 R1 之前那次一帧硬转） | KILLED | 2 | — | ok |
| R1-NC7 | 负对照⑦：相同标签对应相同候选算法（V0 退回 V2） | KILLED | 2 | — | ok |
| F39 | 负对照（E01）：把每步都算作同一份时间（映射口径退回「等 q 分配」） | KILLED | 2 | — | ok |
| F40 | 负对照（E02）：相对速度判据退回 `v·(dθ/ds)/ω`（与角速度判据同结论） | KILLED | 2 | — | ok |
| F41 | 负对照（E03）：抵达守卫改回量 ⑤ 之后的姿态（一帧预算花两次） | KILLED | 1 | — | ok |
| F42 | 负对照（E04）：几何层直接自称 `VERIFIED_FEASIBLE`（回到 R1 的口径） | KILLED | 1 | — | ok |
