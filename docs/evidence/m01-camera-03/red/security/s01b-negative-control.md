# S01-B 安全负对照

- 检查项：27，通过 26，失败 1
- 旧 canary 是否运行：**否**（产物与脚本哈希跑前/跑后一致）
- 凭据轮换：USER_ACTION_UNCONFIRMED

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| 拒绝上传：浏览器通过（没有上传失败现场的理由） | 通过 | allow=false exit=0 |
| 拒绝理由非空：浏览器通过（没有上传失败现场的理由） | 通过 | 浏览器测试通过：不产生也不上传失败报告 |
| 拒绝上传：清洗未完成 | 通过 | allow=false exit=0 |
| 拒绝理由非空：清洗未完成 | 通过 | 清洗步骤结果为 failure：未完成安全序列化，禁止上传 |
| 拒绝上传：清洗被跳过 | 通过 | allow=false exit=0 |
| 拒绝理由非空：清洗被跳过 | 通过 | 清洗步骤结果为 skipped：未完成安全序列化，禁止上传 |
| 拒绝上传：安全扫描失败（失败开放的原始形态） | 通过 | allow=false exit=0 |
| 拒绝理由非空：安全扫描失败（失败开放的原始形态） | 通过 | 产物安全扫描结果为 failure：扫描未通过或被跳过，禁止上传 |
| 拒绝上传：安全扫描被跳过 | 通过 | allow=false exit=0 |
| 拒绝理由非空：安全扫描被跳过 | 通过 | 产物安全扫描结果为 skipped：扫描未通过或被跳过，禁止上传 |
| 拒绝上传：四项齐备但暂存目录为空 | 通过 | allow=false exit=0 |
| 拒绝理由非空：四项齐备但暂存目录为空 | 通过 | 暂存目录内没有已审产物：不产生空 artifact |
| 拒绝上传：四项齐备但清单缺失 | 通过 | allow=false exit=0 |
| 拒绝理由非空：四项齐备但清单缺失 | 通过 | 暂存目录内没有已审产物：不产生空 artifact |
| 拒绝上传：信号缺失（全部空） | 通过 | allow=false exit=0 |
| 拒绝理由非空：信号缺失（全部空） | 通过 | 浏览器测试结果为 (空)，不等于 failure：不上传 |
| 正对照：四项齐备 + staged=3 放行 | 通过 | allow=true exit=0 |
| 扫描器能检出合成凭据（结构扫描） | 通过 | 命中 5 处：env-block:bulk,credential-field,bearer,auth-header,credential-env-pair |
| 扫描器能检出合成凭据（文本扫描） | 通过 | 命中 5 处：credential-env-pair,bearer,auth-header,env-block:bulk |
| 清洗剥掉整块 config.env（env-block:bulk 归零） | 通过 | 清洗前 1 → 清洗后 0；removedPaths=1 |
| 清洗器不做内容脱敏（凭据留在文案里，属既有设计） | 通过 | 复扫仍命中 2 处：auth-header,credential-env-pair；redactions 统计=0 |
| fail-closed 闭环：复扫命中 ⇒ 门禁拒绝上传 | 通过 | allow=false exit=0；产物安全扫描结果为 failure：扫描未通过或被跳过，禁止上传 |
| 对照：内容干净 ⇒ 复扫零命中且门禁放行 | 通过 | 命中 0；allow=true |
| 暂存产物已落盘 | 通过 | C:\Users\ADMINI~1\AppData\Local\Temp\m01c3-s01b-oX2SEg\stage\report.sanitized.json (775 字节) |
| 暂存目录清理后不存在 | 通过 | C:\Users\ADMINI~1\AppData\Local\Temp\m01c3-s01b-oX2SEg\stage |
| `.canary-tmp` 已被 .gitignore 覆盖 | **失败** | (空：未被忽略，S-04 未实施) |
| 未运行旧 canary（产物与脚本哈希不变） | 通过 | {"canaryJson":"1f5dace3ede13642d606969c00c28e8080d189164c677b4539cc171f7183ef01","canaryTmpExists":false,"canaryScriptSha":"63ef9524928664298cbf777b0e4c450732816a625282b7e8aceadcfeae02edfc"} |

> `.canary-tmp` 未被忽略 ⇒ 旧 canary 若清理失败，残留会被 `git add -A` 带进提交（S01 的复现路径）。这是 S01-B 的待办，不是本轮可关闭项。
