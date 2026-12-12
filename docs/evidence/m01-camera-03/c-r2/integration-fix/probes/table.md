| ID | 改动 | 状态 | 新增失败 | 判据变化 | 还原 |
| --- | --- | --- | --- | --- | --- |
| IF-A | 负对照（IF01）：逐帧求值退回原始采样器（`update` 里的 `evaluatePathInto`） | KILLED | 6 | — | ok |
| IF-B | 负对照（IF01）：计划退回原始采样器（`planLegMotion` 的入参） | KILLED | 2 | — | ok |
| IF-C | 负对照（IF01）：路径计划账本退回原始采样器（`createPathPlan` 的入参） | KILLED | 1 | — | ok |
| IF-D | 负对照（IF04）：路径身份恒为 `rail`（G4/G5 与 G2 撞成同一份计划） | KILLED | 1 | — | ok |
