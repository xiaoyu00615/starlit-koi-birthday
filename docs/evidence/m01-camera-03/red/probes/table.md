| ID | 改动 | 状态 | 新增失败 | 判据变化 | 还原 |
| --- | --- | --- | --- | --- | --- |
| M-01 | 丢掉 speedProfile（时间—位置映射退化为等速） | NO_BITE | 0 | — | ok |
| M-01b | 【补充】只把 speedShaping 打开（不改 src），看矩阵能否看见曲率自适应 | BIT | 0 | #14:fail 42→41；#14:pass 0→1；#4:fail 22→17；#4:pass 20→25；#5:fail 24→22；#5:pass 18→20；#8:fail 6→5；#8:pass 36→37 | ok |
| M-01c | 【归因】shaping 打开 + 丢掉 speedProfile（两处补丁，仅用于定性） | NO_BITE | 0 | — | ok |
| M-02 | N_h 退回水平垂线 | NOT_APPLICABLE | — | — | — |
| M-03 | 包络 σ ≡ 1（端点/中段收拢全部失效） | BIT | 1 | — | ok |
| M-04 | ceiling 退回死代码写法 | BIT | 0 | #8:fail 6→4；#8:pass 36→38 | ok |
| M-05 | arrivalSnap 强制写 0（伪造该指标） | NO_BITE | 0 | — | ok |
| M-06 | 入场段套伴轨偏移 | NOT_APPLICABLE | — | — | — |
| M-07 | endOffset 用烘焙几何（终点偏移不对齐段尾轨道点） | BIT | 0 | #14:fail 42→39；#14:pass 0→3 | ok |
| M-08 | isAtNodeArrival 只试正向 | NO_BITE | 0 | — | ok |
| M-09 | requiredRateAt 用全局 t（时间基准错位） | NO_BITE | 0 | — | ok |
| M-10 | peakSpeedOf 不加 deviation | ALREADY_PRESENT | — | — | — |
| M-11 | 采样用 performance.now()（破坏可复现性） | BIT | 43 | — | ok |
| M-12 | 证据不写 gitSha | NOT_APPLICABLE | — | — | — |
| M-13 | canary 用 ...process.env（凭据隔离失效） | NOT_APPLICABLE | — | — | — |
| M-14 | splitLegAtNodes 忽略 via（中途停靠点不切段） | NO_BITE | 0 | — | ok |
| M-15 | 出发残余直接比 0（不减稳态） | ALREADY_PRESENT | — | — | — |
| M-16 | MIN_CHORD_ARC 调回 0.6 当下界 | POLICY_PENDING | — | — | — |
| M-17 | snapCorrectionDeg 只读 aligned（早退帧量不到残差） | BIT | 1 | — | ok |
| M-18 | 角速度阈值写回 95（去掉 /π 的精确式） | BIT | 0 | #6:fail 0→32；#6:pass 42→10 | ok |
| M-19 | introExcessDeg 顶替 introResidualDeg 当判据 | BIT | 0 | #8:fail 6→3；#8:pass 36→39 | ok |
