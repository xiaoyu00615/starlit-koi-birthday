# DEPLOYMENT · 部署

## 现状

| 环境 | 状态 | 说明 |
| --- | --- | --- |
| GitHub `main` | 未改动 | 仍是旧生日卡，GitHub Pages 照常对外 |
| `archive/starlit-koi-birthday-v1` | 已推送 | 重建前基线，只读参考 |
| `feat/memoria-rebuild` | 开发分支 | M00 代码所在分支 |
| Vercel | 仅配置就绪 | 未创建项目、未切换任何生产域名 |

**本阶段不切换线上地址。** 任何生产切换都必须由项目负责人明确确认。

## GitHub 侧

分支策略：

```text
main                              # 旧站，保持不动
├── archive/starlit-koi-birthday-v1   # 基线快照（e7193fc）
└── feat/memoria-rebuild              # M00 起的新工程
```

约束：

- 不 force push，不 reset 覆盖历史，不删除远程旧分支。
- 不修改 GitHub Pages 的发布源与自定义域名配置。
- 合入 `main` 需要单独评审；M00 不合并。

## Vercel 配置

仓库根目录 `vercel.json` 已写好，对应关系：

| 项 | 值 | 位置 |
| --- | --- | --- |
| Install Command | `npm ci` | `vercel.json` |
| Build Command | `npm run build` | `vercel.json` |
| Output Directory | `dist` | `vercel.json` |
| SPA 回落 | 全部请求 rewrite 到 `/index.html` | `vercel.json` |
| 安全响应头 | `X-Content-Type-Options`、`Referrer-Policy` | `vercel.json` |

Vercel 先命中文件系统再执行 `rewrites`，因此 `dist/assets/*` 等静态文件不会被 HTML 兜底；`rewrite` 只对真实不存在的路径生效，这正是 SPA 深层路由刷新所需的语义。

## 部署步骤（需要人工执行的部分）

### 方案 A · Dashboard 导入

1. Vercel → Add New → Project → 选择 `xiaoyu00615/starlit-koi-birthday`。
2. **Production Branch 设为 `feat/memoria-rebuild`**（暂不指向 `main`，`main` 仍是旧站）。
3. Framework Preset 选 Vite；确认 Install / Build / Output 三项与上表一致（`vercel.json` 会自动覆盖）。
4. 首次部署得到 Preview / 临时域名，**不要**绑定 `memoria` 正式域名。
5. 验证：直接打开 `/gift/STAR-0421`、`/some/missing` 刷新页面，确认不是 404 白屏。

### 方案 B · CLI

```bash
npm i -g vercel        # 或使用 npx vercel
vercel link            # 关联项目
vercel                 # Preview 部署
vercel --prod          # 仅在你确认要切生产时执行
```

CLI 需要本机已登录 Vercel 账号；本执行环境未做登录，故本轮未产生任何 Preview 部署。

## 环境变量

M00 不需要任何环境变量。M04 接入 Supabase 后会需要：

```text
VITE_SUPABASE_URL
VITE_SUPABASE_ANON_KEY
```

约定：只把 **anon key** 暴露到前端；`service_role` 只能存在于服务端函数中。两个值都通过 Vercel 项目设置注入，不写入仓库、不写入 `.env.example` 的真实值。

## 回滚

1. Vercel 侧：Deployments → 选择上一个正常版本 → Promote to Production。
2. Git 侧：`feat/memoria-rebuild` 上 `git revert <sha>`，不要 `reset --hard` 已推送的提交。
3. 旧站完全不受影响：它仍由 `main` 的 GitHub Pages 提供，与 Vercel 部署互不干扰。

## 验收清单（每次部署后）

- [ ] `/`、`/journey`、`/entry`、`/app`、`/explore`、`/gift/STAR-0421`、`/missing` 均可直达
- [ ] 上述页面刷新后不出现 404
- [ ] 浏览器返回 / 前进正常
- [ ] 390×844 与 320×700 无横向滚动
- [ ] 静态资源带正确 MIME，控制台无 404
