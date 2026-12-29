# CAMERA-LAB · 开发模式摄像机工作台

镜头朝向改成「看向路前方」之后，参数从 8 个变成 18 个，且相互耦合（前视距离会改变弦角、
弦角会改变需求角速度、需求角速度会改变航段时长）。**靠改代码 + 刷新来调这些数是不现实的**，
所以有一个只在开发模式挂载的调参面板。

本文写它的用法、它故意不做什么，以及哪些部分只有单测覆盖、没有人真的拖过。

---

## 1. 它在哪里、什么时候出现

| 构建 | `import.meta.env.DEV` | `VITE_EXPOSE_STAGE` | 面板 |
| --- | --- | --- | --- |
| `npm run dev` | `true` | 未设 | **有** |
| `npm run build`（生产） | `false` | 未设 | **无**（整块被摇掉） |
| 证据构建 | `false` | `1` | **有**（生产包里挂调试入口，只用于取证） |

```bash
# 证据构建：生产形态 + 调试面板，用来录「技术版」录像
VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
npx vite preview --host 127.0.0.1 --port 4174 --strictPort
```

门槛写在 `src/app/stage/JourneyStage.tsx`：

```ts
const labEnabled = import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1';
const CameraLabPanel = labEnabled ? lazy(() => import('@/features/journey/components/CameraLabPanel')) : null;
```

面板是一个**单独的动态 import**：没有任何人 import 它，打包器就把整块摇掉。
实测生产构建 156 个模块、`dist/` 里零 `camera-lab` 痕迹；证据构建多出
`CameraLabPanel-*.js 10.71 kB`，7 处 `camera-lab` 全部落在这个 chunk 里。
证据见 `docs/evidence/m01-camera-01/camera-lab-production-boundary.txt`。

面板挂到 `document.body`（`createPortal`），不是舞台层的子节点：舞台 `.layer` 自己是一个层叠上下文
（`z-index: 0`），页面内容层整个压在它上面，面板写在层内部无论多大 `z-index` 都会被盖住——
「看得见、点不着，命中测试全被内容层拿走」。

---

## 2. 面板上有什么

### 2.0 镜头路径选择（G7 正式默认）

面板顶部可切换摄影机路径候选：**G7 电影式独立路径是正式默认**
（初始值读 `DEFAULT_PATH_CANDIDATE_ID`，与正式路径同一组装口径），
**G9 全程外圈·边飞边转是当前实验候选**（航向积分外圈弧全程不抄近道 +
双谐波部分摆线转头剖面边飞边转 + 时长按角速度/角加速度/俯仰预算，
不凑统一时长；只在 Lab 可选，未经批准不替换默认），
**G8 外圈变速为上一版实验对照**（中点膨出 Catmull-Rom + 变速剖面），
G2 连续伴轨、G4 等弧长样条、G5 样条+前视弦保留为对照。
切换只影响下一段航段；可见星轨、星辰坐标与访问顺序不变。
读数中的「可行性 INFEASIBLE」是计划层纸面预算标签（历史 steepest 口径虚高），
判断交付是否达标看飞行峰值与抵达状态，见 `docs/engine/CAMERA-MOTION.md`。

### 2.1 读数（`data-testid="camera-lab-readout"`）

| 行 | 含义 |
| --- | --- |
| 阶段 | `Flying / Igniting / Settled / Paused` |
| 进度 | 本段 0–100% |
| 速度 | 瞬时速度（世界单位 / 秒） |
| 前视误差 | 视线与「它声称在看的目标」的夹角 |
| 航向误差 | 视线与本段**前进方向**（切向，反向取 `-切向`）的夹角 |
| 角速度 | 本帧转过的角度 ÷ 本帧引擎步长 |
| FPS | 页面刷新率 |
| 本段时长 | `base → actual`，例：`3.40 → 8.50 s` |
| 转向预算 | 出发 / 巡航 / 抵达三段各需要多少度 |
| 末帧对齐 | `arrivalSnapAngle`（必须远小于一帧的限速步长） |

**角速度这一行是修过的。** 早前它读 175°/s，而控制器全程贴着 95°/s 上限、从未越界。
原因是快照里现算「上次调用以来的转角 ÷ 单帧时长」，而面板重绘比渲染循环慢，
两帧的转角被摊到一帧上。现在角速度在渲染循环里算好，快照只读不写——
读数与上限必须对得上，否则面板会让人相信一个不存在的缺陷。

### 2.2 叠加层（4 个开关）

| 开关 | 画什么 | 颜色 |
| --- | --- | --- |
| 调试叠加 | 总开关（关掉就整块不画） | — |
| 路径标向 | 路径标架的前方向 | `#8d9bff` |
| 前进方向 | 本段实际前进方向（轨道切向） | `#ffcf70` |
| 前视连线 | 镜头 → 前视目标 | `#ff8fd0` |
| （实际朝向） | 镜头真的朝哪 | `#7ff0ff` |

四条线长度 **26 个世界单位**（约两倍前视距离）。这个数是被录像逼出来的：
早期 8 个单位时三条线挤在画面中心一小块，视频里看不出谁朝哪。

折叠时**不挂这块铺满视口的透明 canvas**：留着一个永远全透明的合成层会让下面的 WebGL
每帧多付一次混合，代价与「看不见」完全不成比例。

### 2.3 动作按钮

| 按钮 | `data-lab-action` | 作用 |
| --- | --- | --- |
| 展开 / 收起 | `collapse` | 折叠面板与叠加层 |
| 暂停 / 继续 | `pause` | 走 `stage.pauseTravel()` / `resumeTravel()`，与用户点 HUD 是同一个接口 |
| 重播本段 | `replay` | 重飞同一段 |
| 反向重播 | `reverse` | 从终点飞回起点，用来验反向符号 |
| 恢复默认 | `reset` | 回到 `CAMERA_TUNING` |
| 复制 | `copy` | 把当前参数序列化成 JSON 文本 |
| 导入 | `import` | 校验并应用文本框里的 JSON |
| 刷新文本 | `refresh-text` | 用当前参数重写文本框 |

### 2.4 18 个滑块（6 组）

| 组 | 字段 |
| --- | --- |
| 镜头 | `fov` |
| 速度 / 时长 | `cruiseSpeed`、`speedShaping`、`minDuration`、`maxDuration` |
| 前视 | `lookAhead.base`、`speedGain`、`min`、`max`、`maxChord` |
| 朝向 | `orientation.maxTurnRate`、`damping` |
| 伴轨 | `companion.midPullBack`、`midRise`、`midLateral`、`edge` |
| 抵达几何（刷新后生效） | `arrivalDistance`、`arrivalRise` |

---

## 3. 三条硬规矩

### 3.1 拖滑块不允许让镜头瞬移

`CameraMotion.setTuning()` 只改**后续帧的取值**，已经算好的终点朝向与融合窗口不重算。
否则拖动 `cruiseSpeed` 的一瞬间，进度会跳、镜头会瞬移，看起来像控制器坏了——
而实际上只是「参数变了，时间轴上已经走过的那一段没跟着变」。

### 3.2 `live` 与 `segment` 分得清

`CAMERA_TUNING_BOUNDS` 每个字段带 `rebuild: 'live' | 'segment'`：

- `live`：逐帧读取，当帧生效（现行只有 `fov`）；
- `segment`：其余 17 项全部是这一类，参与计划/轨段几何，**只影响下一段**航段（前视、朝向、伴轨在 CAMERA-03-B 起由 live 改为 segment）。

面板把 `segment` 类的改动列成「刷新后生效」，并写进本地存储，下次创建舞台时生效——
**不会假装已经生效**。`reloadRequiredKeys()` 就是这份清单的唯一来源。

这条语义只有单测覆盖（`CameraLab.test.ts` 的变更清单用例），没有在浏览器里真的拖完再比时间线。
判据本身是纯函数，但「拖起来会不会瞬移」属于观感，如实记在
`docs/evidence/m01-camera-01/camera-lab-runtime.md` §4。

### 3.3 导入是唯一可能把生产参数改坏的入口

所以 `parseLabTuning()` 做成**纯函数 + 无 IO**，可以脱离浏览器逐条断言：

1. **未知字段一律拒绝**（拼错的键名不能被静默忽略，否则用户以为改生效了）；
2. **只接受有限数**（`NaN` / `Infinity` / 字符串 / `null` 全部拒绝并说明原因）；
3. **区间由 `CAMERA_TUNING_BOUNDS` 决定**，不在校验里另写一套上下界——
   滑块能拖到哪、导入允许到哪，必须是同一个数。

拒绝原因直接显示在面板上（例：`lookAhead.base：超出范围 1～24 u`）。
四种拒绝路径（越界 / 未知字段 / 顶层非对象 / JSON 语法错）由 `CameraLab.test.ts` 覆盖；
面板上的呈现没有截图取证。

**不做「一份 JSON 直接覆盖 tuning」**：`CameraTuning` 里除了 17 个可调项，还有视线偏移、
近远裁剪面这类不该被调的字段。整份替换等于把面板变成一个可以改任何东西的后门。

---

## 4. 存储

| 项 | 值 |
| --- | --- |
| 键 | `memoria.camera-lab.tuning.v1` |
| 写入时机 | 参数变化的副作用（滑块 / 导入 / 恢复默认），每次都整份写回 |
| 读取时机 | 面板挂载时读入 JSON 文本框 |
| 读取校验 | 走同一个 `parseLabTuning()`；有任何字段被拒就整份退回默认值 |
| 写失败 | `try/catch` 静默忽略（私密模式 / 配额满不该让工作台挂掉） |

**不进用户旅程存档**。调参是开发行为，不能污染用户看到的进度与路线。

---

## 5. 典型用法

### 5.1 调「急弯上镜头跟不住」

1. 展开面板，打开「调试叠加 + 前进方向 + 前视连线」；
2. 飞一段反向航段（`反向重播`），看录像式的滞后出现在哪一帧；
3. 若「前视误差」在弯道上冲到 30° 以上，先看弦角：把 `lookAhead.maxChord` 从 0.384
   往小拖（22° → 15°），前视距离会自动收短，滞后会变小但预判变弱；
4. 若「转向预算」里的巡航度数远大于实际能转的（`本段时长` 右端红了 / 到了 `capped`），
   那是几何问题不是参数问题——见 `docs/engine/CAMERA-ORIENTATION.md` §6.1。

### 5.2 复现一份参数

`复制` → 粘到 issue / commit message；别人 `导入` 就能得到同一套数。
导出的字段顺序按 `CAMERA_TUNING_BOUNDS`，所以导出物本身也是一份对照表。

### 5.3 录技术版录像

面板在录像里逐帧刷新，是最省事的「技术版」——不需要另画一套叠加。
`tests/e2e/camera-footage.spec.ts` 用它在每个镜头里做三步：

```ts
await expect(panel).toBeVisible();
await page.locator('[data-lab-action="collapse"]').click();
await expect(panel).toHaveAttribute('data-open', '1');
await expect(page.getByTestId('camera-lab-readout')).toBeVisible();
```

第三步是关键：只断言面板存在，可能只是挂了一个折叠壳。

面板上的三个测试锚点：`camera-lab-panel`（带 `data-open`）、`camera-lab-readout`、
`camera-lab-report`（带 `data-ok`）；JSON 文本框是 `camera-lab-json`，叠加画布是 `camera-lab-overlay`。

---

## 6. 已知限制

- **只有 Chromium 桌面验证过**：面板用了 canvas 叠加 + `createPortal`，移动端视口没有专门验。
- **折叠时停止采样**：面板闭合后不再以 10Hz 拉快照、也不挂那块全屏透明画布，
  否则每次飞行都要多付一份合成与渲染开销（实测足以把 20s 的揭晓等待顶到超时）。
  代价是折叠后读数是最后一次的快照，不反映当前帧。
- **`rebuild: 'segment'` 的「刷新后生效」没有真机拖验证**，见 §3.2。
- **导入拒绝原因的呈现没有截图取证**，只有单测覆盖文本。
