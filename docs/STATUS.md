# 灵文 LingWen · 产品现状与待完善项

> 更新时间：2026-11-30
> 对应代码：分支 `WFXM`，批次 AU/AV/AW（EPUB、卷/分册、卷管理增强）已合入。
> 本文档记录「已经能做什么、验证到什么程度、还明显缺什么」，供后续迭代排序使用。

## 1. 产品概览

灵文是一个本地优先（local-first）的 AI 长篇小说写作工作台：

- 技术栈：Next.js 15（App Router）+ React 19 + TypeScript + better-sqlite3，Node ≥ 20.9。
- 数据：单个 SQLite 文件（默认 `data/lingwen.db`，可用 `LINGWEN_DB_PATH` 覆盖），WAL + 外键。
- 形态：单用户、单进程、本机运行；无账号体系、无云端同步。
- AI：通过 OpenAI 兼容端点调用（`OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_BASE_URL`），流式生成。

## 2. 已完成能力

### 2.1 书籍与章节

- 书架：新建、删除、复制整书、按最近编辑/创建时间/书名/字数排序，展示章数、总字数、今日字数。
- 工作台 `/books/[id]`：大纲、章节、编辑器、设定集、体检、导出六块能力。
- 章节：新建、删除、上移/下移、批量删除、按大纲建章、批量建章、草稿/定稿状态、只看未定稿。
- 卷/分册（最小版）：章节可设置自由文本卷名；目录按卷分组；新建章节继承当前卷；支持批量设卷、整卷改名/合并/清除。
- 版本历史：每章正文快照（手动/生成/恢复/恢复前），最多保留 20 条；可只读预览、与当前正文并排 diff、二次确认恢复。
- 自动保存：编辑停顿 1.5s 静默保存，保存状态机（已保存/未保存/保存中/保存失败），Cmd/Ctrl+S，离开页面前拦截未保存。

### 2.2 大纲与设定

- 大纲：AI 生成、逐条编辑、增删、保存覆盖、删除时解除章节关联（保留正文）、可选同步已建章节标题。
- 设定集：分类条目 CRUD、别名、从当前章节提取候选设定、设定覆盖率/未使用统计、改名同步正文与大纲、按分类/关键词筛选。

### 2.3 AI 写作能力

- 单章流式续写、按大纲续写、一键续写 1–5 章（NDJSON 进度、可取消，已生成章节保留）。
- 章节润色：流式预览 → 应用（自动存旧版）→ 撤销；可中止。
- 章节摘要生成、单章 AI 检查（问题列表）、整书体检（大纲覆盖率、设定使用、日志统计）。
- 作品内 AI 助手（流式对话）。
- 写作日历：每日字数、14 天柱图、月视图、连续写作天数、每日目标；独立统计页 `/stats`。

### 2.4 搜索、导入导出

- 全局搜索：书名/章节标题/正文/大纲/设定，结果可跳转章节；书架防抖浮层 + 键盘导航。
- 全文查找替换（作品级，支持范围与预览）。
- 导入：Markdown（含预览拆分）、JSON 快照。
- 导出：单章 MD；整书 MD / TXT / DOCX / EPUB / JSON；可选大纲与设定集附录；按卷插入卷标题。

## 3. 数据模型

| 表 | 用途 |
|----|------|
| `books` | 书籍主表（title/genre/summary/style） |
| `bible` | 设定集条目（category/title/content/aliases） |
| `outlines` | 大纲（seq/title/summary/status） |
| `chapters` | 章节（outline_id/seq/title/content/word_count/summary/status/volume） |
| `chapter_revisions` | 章节正文历史快照 |
| `writing_sessions` | 写作字数增量（日历/统计数据源） |
| `app_settings` | 键值配置（如每日目标） |

迁移方式：`CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info` 探测后 `ALTER TABLE ADD COLUMN`，老库原地升级，不删数据。

## 4. API 一览（36 个路由）

- 书籍：`/api/books`、`/api/books/[id]`、`/api/books/[id]/duplicate`、`/api/books/[id]/stats`、`/api/books/[id]/check`、`/api/books/[id]/assist`
- 章节：`/api/books/[id]/chapters`、`/api/books/[id]/chapters/batch`、`/api/books/[id]/chapters/generate-batch`、`/api/chapters/[id]`、`/api/chapters/[id]/generate|polish|review|summary|context|extract-bible|export|revisions*`
- 大纲/设定：`/api/books/[id]/outline`、`/api/books/[id]/bible`、`/api/bible/[id]`
- 卷：`/api/books/[id]/volumes`（整卷改名/合并/清除）
- 导入导出：`/api/books/[id]/export`、`/api/books/[id]/export/json`、`/api/books/import/json`、`/api/books/import/markdown*`
- 检索/替换：`/api/search`、`/api/books/[id]/find-replace`
- 统计：`/api/stats`、`/api/stats/daily`、`/api/stats/month`、`/api/stats/export`、`/api/settings/daily-goal`

## 5. 当前验证基线

- `pnpm typecheck`：通过（`tsc --noEmit`）。
- `pnpm test`：**218/218**（`node --test tests/*.test.mjs`，32 个纯函数/数据层测试文件）。
- `pnpm build`：通过（14 个静态页，36 个 API 路由）。
- 真实 LLM 烟测：建书 → 设定 → 大纲 → 建章 → 流式生成 → 落库 → 检查 → 导出，链路可用。
- 浏览器验证（人工 Playwright）：书架、三栏工作台、卷分组、批量操作、版本 diff、390px 响应式均通过；最近一次 AW 为 12/12。
- 数据基线：示例库保持 2 本书（book1/book2），临时验证书均按「建 → 验 → 删」清理。

## 6. 仍明显缺失 / 待完善

按「影响面 × 修复成本」粗排，P1 为优先处理项。

### P1 · 可用性与数据安全

1. **无鉴权与请求防护**：所有写接口无登录、无 CSRF、无速率限制；只适合本机单用户，端口一旦暴露即可被任意修改数据。
2. **无自动备份**：只有手动 JSON 导出；SQLite 单文件损坏、误删书、误批量删除无法回滚到全局快照。建议加「每日自动快照 + 保留 N 份」。
3. **多标签页并发覆盖**：章节保存无版本号/乐观锁，同一章节在两个标签页编辑时后保存者覆盖前者；当前只在单页内做了串行队列与切章防串。
4. **AI 失败无重试/降级**：generate / polish / assist 上游超时或 429 时只回错误，没有自动重试、备用模型或断点续跑；长章节生成中途失败需人工重来。

### P2 · 体验与一致性

5. **卷仍是自由文本**：无独立卷表，无法调整卷顺序、按卷统计字数/进度、批量重排章节；改名必须精确匹配旧卷名（首尾空格不同就匹配不到）。
6. **搜索能力偏弱**：LIKE 子串匹配，无分词/相关度/FTS5，上限 50 条；正文很长的作品搜索可能漏结果或排序不理想。
7. **EPUB 仅最小可用**：无封面、无嵌套目录（卷与章在 nav 中同级）、ZIP 条目未压缩（体积偏大）、元数据固定（creator=LingWen、语言 zh-CN），不支持自定义 ISBN/作者/简介页。
8. **编辑器是纯 textarea**：无 Markdown 预览、富文本、拼写检查、段落拖拽；10 万字以上单章的输入/滚动性能未做压测。
9. **版本历史能力有限**：只存正文不存标题/卷；每章 20 条且无手动命名；diff 只支持「历史 vs 当前」，不能任选两版对比。
10. **统计口径存在盲区**：写作日历依赖保存时的字数净增量；导入历史稿件不会回填过去日期；时区固定本机，跨时区旅行会跳日。
11. **大纲/设定的批量能力弱**：无「按卷生成大纲」「跨书复制设定/大纲」「设定关系图」；设定去重/合并需手工。

### P3 · 工程与运维

12. **无 CI / Docker / 部署脚本**：测试、typecheck、build 全靠本机手动执行；没有 GitHub Actions 或容器化交付。
13. **测试覆盖偏底层**：只有纯函数与数据层单测，没有 API 路由集成测试、React 组件测试；UI 回归依赖人工 Playwright 脚本。
14. **可观测性不足**：日志为文本输出，无级别/轮转；`llm_logs` 无限增长无清理策略，也没有 token/费用统计面板。
15. **导入兼容性有限**：JSON 导入只接受 `version === 1`，没有历史版本迁移；Markdown 导入规则固定，复杂排版可能丢结构。
16. **国际化与可访问性**：仅中文；部分图标按钮/自定义 tab 的 aria 不完整；无暗色主题、无字体缩放偏好（编辑器字号/行距已有）。
17. **无移动端专用交互**：390px 做了单列与 tab 切换，但长按选择、软键盘顶起、触控手势等未专项适配。

## 7. 本地运行

```bash
# 依赖
pnpm install

# 开发
pnpm dev

# 质量门禁
pnpm typecheck
pnpm test
pnpm build

# 生产启动（默认 3000）
pnpm start
```

AI 相关环境变量（不写入仓库）：

```bash
OPENAI_API_KEY=...
OPENAI_MODEL=...
OPENAI_BASE_URL=https://api.deepseek.com
LINGWEN_DB_PATH=./data/lingwen.db   # 可选
```

## 8. 维护约定

- 数据只增不删：迁移只加列/加表，不重建表；验证用临时书必须结束后删除。
- 导出无卷时保持旧输出逐字节一致；新增格式需补纯函数测试与真实文件校验。
- 新增/修改返回字段时同步 JSDoc，`pnpm typecheck` 必须为 0。
