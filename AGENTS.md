# 给在这个博客仓库干活的 Agent（`wasabihu/blog`）

本仓库是 Wasabi 技术长文的**唯一公开母本（Single Source of Truth）**，托管在 GitHub Pages（`https://wasabihu.github.io/blog/`），使用 Astro 5 纯静态构建。

## 收录边界（与全局规则 `01-communication-and-ux.md` 一致）

- **必收**：所有纯技术深度长文（源码拆解、架构设计、可复现基准评测、安全对抗验证、工程复盘、Rust/AI Infra/RAG 方法论，中英文皆可）。
- **评估后收**：以版本发布/推广为契机，但正文以硬核工程方案、实测数据或安全架构为主（技术干货占比 ≥ 70%）的深度文；**不收**纯产品公告、Product Hunt 拉票帖、短动态/沸点、活动报名或无技术深度的纯引流软文，保持博客长期技术信誉与 GEO/SEO 纯度。
- **严禁收录**：私有项目/内部业务细节、任何密钥/凭证、其他独立隔离账号的无关内容、未公开中高危漏洞的公开 PoC。

## 标准写稿与发布流程

1. **新建文章**：在 `src/content/posts/` 下新建 `<kebab-slug>-zh.md` 或 `<kebab-slug>-en.md`（可用 `npm run new -- --lang zh|en --slug <slug> --title "<标题>" --project <项目名>`）。
2. **Frontmatter 必填项**：`title`、`description`（用于摘要与 OG 卡片）、`pubDate`（`YYYY-MM-DD`）、`lang`（`zh` 或 `en`）、`tags`；如有对应语言版本，填 `translationSlug` 互相绑定；如有外发链接，填 `crossPosts`。
3. **正文与图片卫生**：
   - 正文顶部不要重复写 `# H1`（页面布局已渲染 `title`）；
   - 所有配图必须存本地 `public/images/` 并以 `/blog/images/<文件名>` 引用，**禁止**引用会过期的第三方签名图床或带平台水印的图片；
   - 同步到 DEV.to 等海外社区时，必须把图片替换成完整 `https://wasabihu.github.io/blog/images/...` 并在对方后台设置 `canonical_url` 指回 `https://wasabihu.github.io/blog/posts/<slug>/`。
4. **验证与上线**：
   - 本地先跑 `ASTRO_TELEMETRY_DISABLED=1 npm run build` 确认 0 报错且无断图；
   - 提交前跑 `diffvet check --staged --format agent` 清零 `error`；
   - 推送 `main` 后由 `.github/workflows/deploy.yml` 自动构建部署（约 25 秒上线），同时自动更新 `/blog/rss.xml`、`/blog/zh/rss.xml`、`/blog/en/rss.xml`、`/blog/llms.txt` 与 `sitemap-index.xml`。
