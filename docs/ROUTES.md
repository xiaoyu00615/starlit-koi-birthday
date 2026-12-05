# ROUTES · 路由与页面职责

## 路由表

| 路径 | 页面 | 源文件 | 阶段 | 职责 |
| --- | --- | --- | --- | --- |
| `/` | 星光首页 | `pages/StarIntro/StarIntroPage.tsx` | M00（M01 增强） | 品牌第一印象，全视口，不滚动 |
| `/journey` | 星轨穿梭 | `pages/StarJourney/StarJourneyPage.tsx` | M00（M01 引擎） | 进入星域前的过渡与情绪铺垫 |
| `/entry` | 银河入口 | `pages/GalaxyEntry/GalaxyEntryPage.tsx` | M00 | 三条身份分流：登录 / 注册 / 游客 |
| `/login` | 登录 | `pages/Login/LoginPage.tsx` | M04 | 已有账号回到星域，本轮只做能力预告 |
| `/register` | 注册 | `pages/Register/RegisterPage.tsx` | M04 | 创建星域并进入首次引导 |
| `/app` | 个人星域大厅 | `pages/Dashboard/DashboardPage.tsx` | M06 | 记忆星群 / 礼物星带 / 权限星环 |
| `/explore` | 游客探索 | `pages/Explore/ExplorePage.tsx` | M07 | 免登录浏览公开星域 |
| `/gift/:cardCode` | NFC 礼物 | `pages/Gift/GiftPage.tsx` | M08 | 解析卡码并展开礼物 |
| `*` | 404 | `pages/NotFound/NotFoundPage.tsx` | M00 | 未命中路由的兜底页 |

路由声明集中在 `src/app/router/routes.tsx`；路径常量集中在 `src/app/router/paths.ts`。

## 路由行为约定

1. **独立管理**：新增页面只改 `paths.ts` 与 `routes.tsx`，不触碰既有页面。
2. **直接访问**：所有路由都是真实 URL，不存在「只能从首页点进去」的页面。
3. **刷新不丢失**：Vercel 侧通过 `vercel.json` 的 rewrite 把非静态资源请求回落到 `index.html`；本地 `vite dev` / `vite preview` 原生支持 history fallback。
4. **前进后退**：使用 `BrowserRouter`（`createBrowserRouter`），history 由浏览器管理。
5. **单一 h1**：每页恰好一个 `<h1>`，由 `PageIntro` 渲染，页面内其余标题从 `<h2>` 起。
6. **不做假守卫**：`/app` 当前不需要登录即可访问，因为不存在真实认证。M04 引入会话后再加 `app/guards/`，并且必须同时给出未登录态的落点。

## 页面细节

### `/` 星光首页

- 全视口居中，`PageFrame align="center"`，无长页面滚动。
- 结构：eyebrow（MEMORIA · 星域记忆）→ h1（把星光 / 留给值得的人）→ lede → 阶段标记 → 两个 CTA（银河入口 / 先看星轨）。
- 装饰：标题后方暖金辉光（`.aura`）与一圈极淡轨道（`.ring`），纯 CSS，不阻塞指针。
- 出口：`/entry`（主）、`/journey`（次）。

### `/journey` 星轨穿梭

- 桌面两栏：左文案、右 `OrbitPreview`（三条交叠轨道 + 一颗运行星）；≤900px 转为单栏且示意图置顶。
- 下方三条注释说明 M01 要交付的能力：惯性漂移 / 视差星图 / 场景转场。
- 出口：`/entry`、`/`。

### `/entry` 银河入口

- 三张 `EntryCard`：登录（M04）、注册（M04）、游客探索（**现在可用**，加亮）。
- 只有游客卡使用 `raised` 面板，视觉上区分「可走的路」与「未开的路」。
- 出口：`/login`、`/register`、`/explore`。

### `/login` `/register`

- 左文案右 `AuthPreviewPanel`，≤900px 单栏。
- **不含任何表单元素**，不接收、不存储凭据；面板文案明确写清 M04 才接入。
- 出口：`/entry`、`/explore`。

### `/app` 个人星域大厅

- 三块空态面板：记忆星群（M06）、礼物星带（M08）、权限星环（M05）。
- 底部提示当前无真实账号体系，任何访问都不写入数据。
- 出口：`/entry`。

### `/explore` 游客探索

- 三张 `ConstellationCard`，均标注 `Sample · 示例`，不来自真实用户。
- 出口：`/entry`。

### `/gift/:cardCode` NFC 礼物

- 通过 `useGiftCard()` 读取参数并调用 `parseCardCode()`（`features/gift/cardCode.ts`）。
- 合法：展示规范化后的大写卡码与分段，说明 M08 解锁内容。
- 非法：`role="alert"` 面板，按 `empty` / `format` 给出不同文案，并给出示例码。
- 解析规则：去首尾空格 → 大写 → 3–6 位一段、最多 4 段、`-` 连接、仅 `A-Z0-9`。

### `*` 404

- 大号 404 水印 + h1「这颗星尚未被点亮」。
- 出口：`/`（主）、`/entry`（次）。

## 页脚与标题

- 页脚由 `RootLayout` 统一渲染，显示当前路由的 `stage · navLabel`，以及「所有能力按阶段开放」。
- `document.title` = `${handle.title} · MEMORIA`，首页为 `MEMORIA · 把星光留给值得的人`。
