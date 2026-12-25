# 给在这个博客仓库干活的 Agent（`wasabihu/blog`）

本仓库是 Wasabi 技术长文的**唯一公开母本（Single Source of Truth）**，托管在 GitHub Pages（`https://wasabihu.github.io/blog/`），使用 Astro 5 纯静态构建。

## 收录边界（与全局规则 `01-communication-and-ux.md` 一致）

- **必收**：所有纯技术深度长文（源码拆解、架构设计、可复现基准评测、安全对抗验证、工程复盘、Rust/AI Infra/RAG 方法论，中英文皆可）。
- **评估后收**：以版本发布/推广为契机，但正文以硬核工程方案、实测数据或安全架构为主（技术干货占比 ≥ 70%）的深度文；**不收**纯产品公告、Product Hunt 拉票帖、短动态/沸点、活动报名或无技术深度的纯引流软文，保持博客长期技术信誉与 GEO/SEO 纯度。
- **严禁收录**：私有项目/内部业务细节、任何密钥/凭证、其他独立隔离账号的无关内容、未公开中高危漏洞的公开 PoC。

## 人味技术写作标准（强制执行）

本博客的读者是刷手机、看 RSS 或从 X / HN 点进来的一线开发者，不是内部审计机器人。**“硬核”与“说人话”毫不冲突**——数据与事实 100% 严谨，但表达必须像真人工程师在聊一件自己亲手拆过、觉得有意思的事：

1. **博客 vs GitHub 文档分工**：博客主干只保留最核心的结论、2–4 个讲透的具体案例和 ≤ 5 列的精简对比表；超宽全量分仓大表、去重/采样方法学、Git 隔离参数与完整逐条 Changelog 一律放进项目 GitHub `docs/` 或文末 `<details>` 折叠附录，绝不把内部质检台账直接铺在博客正文开头。
2. **标题与前 30 秒**：中文标题尽量控制在 **36 字以内**（英文 ≤ 110 字符），只打 1 个核心钩子，不报菜名；开头前 3 句先讲“我做了什么 + 看到什么反常识现象 + 跟你有什么关系”，不堆数字清单和免责声明。
3. **先说人话，再亮术语**：严禁堆砌 `全景账本`、`确定性聚合`、`收口盲区`、`反哺进`、`算术漂移`、`重复碰撞`、`PRIVATE_DISCLOSURE_NEEDED`、`diffvet 0` 等内部/AI 汇报腔词汇；不要在正文里甩一堆外部读者不认识的私有函数名（如 `_foo_bar()`），直接讲行为和具体代码片段。
4. **英文独立重写**：英文版按海外技术博客（HN / Simon Willison 风格）的短句、第一人称和具体案例重新组织，不做中文报告体逐段直译。
5. **两遍成稿流程**：
   - **第一遍（事实骨架）**：把核心数字、实测证据、代码片段和链接对齐；
   - **第二遍（脱稿改写 + 机器门禁）**：假装对面坐着同行把全文顺成自然口语化书面语，然后运行 `npm run check:voice -- src/content/posts/<文件>.md --strict` 清零告警。

## 标准写稿与发布流程

1. **新建文章**：在 `src/content/posts/` 下新建 `<kebab-slug>-zh.md` 或 `<kebab-slug>-en.md`（可用 `npm run new -- --lang zh|en --slug <slug> --title "<标题>" --project <项目名>`）。
2. **Frontmatter 必填项**：`title`、`description`（用于摘要与 OG 卡片，同样说人话、不堆术语）、`pubDate`（`YYYY-MM-DD`）、`lang`（`zh` 或 `en`）、`tags`；如有对应语言版本，填 `translationSlug` 互相绑定；如有外发链接，填 `crossPosts`。
3. **正文与图片卫生**：
   - 正文顶部不要重复写 `# H1`（页面布局已渲染 `title`）；
   - 所有配图必须存本地 `public/images/` 并以 `/blog/images/<文件名>` 引用，**禁止**引用会过期的第三方签名图床或带平台水印的图片；
   - 同步到 DEV.to 等海外社区时，必须把图片替换成完整 `https://wasabihu.github.io/blog/images/...` 并在对方后台设置 `canonical_url` 指回 `https://wasabihu.github.io/blog/posts/<slug>/`。
4. **验证与上线**：
   - 本地先跑 `npm run check:voice -- src/content/posts/<本次改动文件>.md --strict` 过人味与去台账质检；
   - 本地跑 `ASTRO_TELEMETRY_DISABLED=1 npm run build` 确认 0 报错且无断图；
   - 提交前跑 `diffvet check --staged --format agent` 清零 `error`；
   - 推送 `main` 后由 `.github/workflows/deploy.yml` 自动构建部署（约 25 秒上线），同时自动更新 `/blog/rss.xml`、`/blog/zh/rss.xml`、`/blog/en/rss.xml`、`/blog/llms.txt` 与 `sitemap-index.xml`。
