# 灵文 LingWen · 产品现状与待完善项

> 更新时间：2026-12-25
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

- 书架：新建、删除、复制整书、按最近编辑/创建时间/书名/字数排序，按书名/作者/简介本地搜索筛选，展示章数、总字数、今日字数。
- 书架本地搜索筛选：作品列表上方新增搜索输入框（「搜索书名 / 作者 / 简介」）、「显示 X / Y 本」计数与「清除筛选」按钮；筛选逻辑为纯函数 `filterBooks(books, query)`（`src/lib/book-filter.js` + 同名 `.d.ts`，无 IO / 无 React 依赖）：`query` trim 后为空/未传则返回原列表浅拷贝（保持全部书籍），否则对 `title` / `author` / `summary` / `description` 做大小写不敏感包含匹配，命中任一字段即保留，保持原顺序、返回原对象引用；空/非法入参安全（`books` 非数组返回 `[]`，`query` 非字符串按未传处理，列表中的非对象元素跳过）。筛选为空时区分两种文案：书架本就为空显示「还没有作品，先新建一本吧」，筛选无命中显示「无匹配书籍：没有找到符合「关键词」的作品（共 N 本）」。筛选为纯展示层过滤，不改数据，也不影响新建 / 导入（JSON、Markdown）/ 进入工作台 / 卷管理 / 复制 / 导出 / 删除等既有交互。
- 工作台 `/books/[id]`：大纲、章节、编辑器、设定集、体检、导出六块能力。
- 章节：新建、删除、上移/下移、批量删除、按大纲建章、批量建章、草稿/定稿状态、只看未定稿、按标题/卷名快速筛选。
- 章节目录筛选：工作台左侧章节目录上方新增关键词输入框（「搜索章节标题 / 卷名」）、「显示 X / Y 章」计数与「清除筛选」按钮，并与既有「只看未定稿」按钮组合生效；筛选逻辑为纯函数 `filterChapters(chapters, { query, onlyDraft })`（`src/lib/chapter-filter.js` + 同名 `.d.ts`，无 IO / 无 React 依赖）：`query` trim 后为空/未传/类型异常则不过滤关键词，否则对章节 `title` 与卷名 `volume` 做大小写不敏感包含匹配（命中任一字段即保留，不匹配 status 等其它字段）；`onlyDraft` 严格为 `true` 时仅保留 `status !== 'final'` 的章节（status 缺省 / null 视为未定稿）；两条件叠加（AND）、保持原顺序、返回原对象引用；空/非法入参安全（`chapters` 非数组返回 `[]`，`options` 缺省/类型异常按不过滤处理，列表中的非对象元素跳过）。筛选无命中时区分两种文案：目录本就为空显示「还没有章节」，有筛选条件但无命中显示「无匹配章节：没有找到标题 / 卷名含「关键词」的章节（共 N 章）」（叠加「只看未定稿」时为「…且未定稿的章节」或「所有章节均已定稿」）。筛选为纯展示层过滤，不改数据，也不影响新建 / 上移下移 / 批量选择 / 批量删除 / 批量设卷 / 切换当前章（当前章仍从完整章节列表取）/ 卷分组展示等既有交互。
- 卷/分册（最小版）：章节可设置自由文本卷名；目录按卷分组；新建章节继承当前卷；支持批量设卷、整卷改名/合并/清除。卷名匹配统一走 `volume-match.js` 规范化（`volumeMatchKey` / `toVolumeValue` / `isSameVolumeName`）：只剥首尾不可见空白（半角空白 / `\t` `\n` / 全角空格 U+3000 / U+00A0 / U+200B / U+FEFF 等），不改大小写、不压缩中间空白；因此库里带首尾空格的历史卷名（如 `' 第一卷 '`）也能被整卷改名 / 合并 / 清除一并命中，且新卷名 trim 后才落库（`PATCH /api/books/[id]/volumes` 的 `from` / `to` 同样先 trim）；空 / 纯空白旧卷名仍按原校验 400 拒绝。
- 卷目标字数（后端 + 卷管理页 UI）：`volumes` 表新增可空整数列 `target_word_count`（≥ 0，NULL = 未设置目标），新库建表自带、老库由 `migrate()` 里的 `ensureColumn` 幂等补列（只探测 `PRAGMA table_info` + `ALTER TABLE ADD COLUMN`，不 DROP / 重建表，既有卷行一条不丢、重复打开无副作用，既有行补出后为 NULL）。`updateVolumeEntity` 新增 `targetWordCount` 字段，校验统一走 `normalizeTargetWordCount`（`src/lib/volume-entity.js`）：非负安全整数与纯整数字符串（如 `'90000'`）与 `0` 均合法落库，`null` 清空为 NULL，负数 / 小数 / NaN / Infinity / 空串 / 非数字字符串 / 布尔 / 对象 / 数组一律抛 `VolumeValidationError` 且不落库；写 summary / title / seq 不影响已设的目标字数。`PATCH /api/volumes/[id]` 可改该字段，非法值回 400（文案「targetWordCount 必须是非负整数或 null」）且同一请求里的其它字段（如 summary）也不落库；`GET /api/books/[id]/volumes` 返回的卷实体带 `target_word_count`（未设置时为 null）。测试：`tests/volume-repo.test.mjs`（补列迁移、读写、非法值校验）与 `tests/volume-target-api.test.mjs`（路由级合法 / 非法值）。卷管理页 UI（`src/app/books/[id]/volumes/page.tsx`）：每卷展示「当前字数 / 目标」+ 进度条（`computeVolumeTargetProgress`：无目标（null）只显示当前字数、不显示目标与进度条；有目标时百分比 = 当前 / 目标四舍五入、进度条封顶 100%、文字仍显示实际百分比，目标为 0 时按 0% 避免除零），并带「目标字数」输入框 + 「保存目标」按钮（失焦也会保存）；留空 = 清空为 null；负数 / 小数 / 非数字等非法输入由 `parseVolumeTargetInput` 在前端就地拦截并报错、不发请求；保存走已有 `PATCH /api/volumes/[id]` 的 `targetWordCount`，成功后同步本地卷实体与草稿并提示，草稿与已保存值相同时不重复 PATCH。测试：`tests/volume-repo.test.mjs`（补列迁移、读写、非法值校验）、`tests/volume-target-api.test.mjs`（路由级合法 / 非法值）、`tests/volume-stats.test.mjs`（`normalizeVolumeTarget` / `parseVolumeTargetInput` / `computeVolumeTargetProgress` 边界与卷管理页接入）。
- 卷状态（后端）：`volumes` 表新增可空文本列 `status`（`planning` / `writing` / `finalized`，NULL = 未设置），新库建表自带、老库由 `migrate()` 里的 `ensureColumn` 幂等补列（不 DROP / 重建表，既有卷行一条不丢）；`updateVolumeEntity` 新增 `status` 字段，校验走 `normalizeVolumeStatus`（`src/lib/volume-entity.js`）：三个合法值落库、`null` 清空为 NULL，其余任意值（`draft` / 大写 / 空串 / 纯空白 / 数字 / 布尔 / 对象 / 数组）一律抛 `VolumeValidationError` 且不落库；`PATCH /api/volumes/[id]` 可改该字段，非法值回 400（文案「status 必须是 planning / writing / finalized 或 null」）且同一请求里的其它字段（如 summary / targetWordCount）也不落库，只改 summary 不丢 status、只改 status 不丢目标字数；`GET /api/books/[id]/volumes` 与 `GET /api/volumes/[id]` 返回的卷实体带 `status`（未设置为 null）。测试：`tests/volume-repo.test.mjs`、`tests/volume-status-api.test.mjs`（路由级合法 / 清空 / 非法值 / 互不覆盖）。
- 卷管理页状态下拉：每卷（有卷实体时）新增「状态」下拉，选项为 未设置 / `planning` / `writing` / `finalized`（`VOLUME_STATUS_OPTIONS`），当前值取卷实体 `status` 经 `normalizeVolumeStatusValue` 归一（null / 脏值显示「未设置」）；变更即 `PATCH /api/volumes/[id]`，`body: { status }`（选「未设置」由 `parseVolumeStatusInput` 转成 `null`，非法选中值在前端拦截、不发请求）；成功后用响应里的 `volume` 就地更新本地卷实体与草稿并提示「卷状态已保存（…）」/「已清除卷状态」，与已保存值相同时不发请求；失败（含 400 的「status 必须是 planning / writing / finalized 或 null」文案）时把下拉恢复成已保存值，并在该卷下方与页面顶部给出错误文案；请求进行中下拉禁用。测试：`tests/volume-status-ui.test.mjs`（选项 / 归一化 / 解析纯函数 + 页面接入与失败处理源码级验收）。
- 卷管理页 `/books/[id]/volumes`：把一本书的卷列成「卷名 · N 章 · M 字」（空卷 / 无未分卷章节时输出「0 章 · 0 字」占位），每卷可直接改名或清除卷（复用 `PATCH /api/books/[id]/volumes`，成功后就地刷新统计）；每卷同一行还展示定稿进度「定稿 X/Y 章」（`formatFinalProgress`：X = 该卷 `status === 'final'` 的定稿章数 `finalCount`，Y = 该卷总章数，空卷为「定稿 0/0 章」）与该卷定稿占比（`formatFinalRate`：`Math.round(定稿章数 / 总章数 * 100)%`，四舍五入取整如 2/3 → 「67%」、3/4 → 「75%」，空卷 / 0/0 为「0%」）；页面顶部有全书汇总行「共 N 卷 · M 章 · K 字 · 定稿 X/Y 章 · 定稿占比 P%」（`buildBookVolumeSummary(volumeList)` 汇出总卷数 / 总章数 / 总字数 / 定稿章数 / 定稿占比，空书为 0 卷 · 0 章 · 0 字 · 定稿 0/0 章 · 0%，空卷占位不计入总卷数）；卷列表与统计由 `volume-stats.js` 纯函数 `buildVolumeList` / `formatVolumeLine` / `formatFinalProgress` / `formatFinalRate` / `buildBookVolumeSummary` 从章节汇总，不新增表；每卷另有目标字数输入与进度条（见上文「卷目标字数」）、卷简介编辑与状态下拉（见上文「卷状态」）；卷管理支持按 seq 排序展示与上移/下移（每卷带上移 / 下移按钮，走 `volume-order.js` 的 `planVolumeSeqSwap` 算出相邻两卷 `{ id, seq }` 互换后按顺序 `PATCH /api/volumes/[id]`，成功后 `refreshData` 刷新；已在最前 / 最后时按钮禁用并给出提示，失败与边界文案均显示在页面顶部已有通知区域；配套把卷实体同步（`src/lib/volume-entity-db.js`）的 seq 口径改成「已有卷保留自己的 seq、新卷追加到末尾（最大 seq + 1）、卷改名就地换 match_key / title 保 seq 与元数据」，否则 `PATCH /api/volumes/[id]` 刚交换的 seq 会在下次读卷列表重新 sync 时被章节顺序抹掉）。入口：书架卡片「卷管理」按钮 + `/books/[id]` 布局层导航（`books/[id]/layout.tsx`：返回书库 / 卷管理）。
- 版本历史：每章正文快照（手动/生成/恢复/恢复前），最多保留 20 条；可只读预览、为快照添加/修改/清空备注（≤50 字，PATCH `/api/chapters/[id]/revisions/[revisionId]`）、与当前正文或任意另一条历史版本并排 diff（A/B 对比，左右栏按行对齐，超出 2000 行仅对比前 2000 行并提示）、二次确认恢复、删除单条快照（版本历史列表每条旁有「删除」按钮，调用 DELETE `/api/chapters/[id]/revisions/[revisionId]`，成功后就地刷新列表并收起已删除快照的预览/对比；每章至少保留 1 条快照，只剩 1 条时后端拒绝并提示）、导出单条快照为 Markdown（版本预览区「导出该版本」按钮，将快照全文下载为 `<章节标题>-<版本时间>.md`；后端接口 GET `/api/chapters/[id]/revisions/[revisionId]/export` 返回 `text/markdown; charset=utf-8` 的快照正文）。
- 版本历史筛选：历史版本面板列表上方新增「来源」下拉（全部来源 / 手动保存 / AI 生成 / 版本恢复 / 恢复前备份）与「备注关键词」输入框，并显示「显示 X / Y 条」计数与「清除筛选」按钮；筛选逻辑为纯函数 `filterRevisions(revisions, { query, source })`（`src/lib/revision-filter.js` + 同名 `.d.ts`，无 IO / 无 React 依赖）：`query` trim 后为空/未传则不过滤 note，否则对 `note` 做大小写不敏感包含匹配；`source` 为空、未传或 `'all'`（大小写不敏感）时不过滤来源，其它情况按精确来源匹配（`ALL_REVISION_SOURCES = 'all'`）；两条件叠加、保持原顺序、返回原对象引用；空/非法入参安全（`revisions` 非数组返回 `[]`，`options` 缺省/类型异常按不过滤处理）。筛选为空时区分两种文案：列表本就为空显示「暂无历史版本」，筛选无命中显示「无匹配快照：没有符合当前筛选条件的历史版本（共 N 条）」。筛选为纯展示层过滤，不改数据，也不影响预览 / 对比（A/B 右栏选项仍取全量列表）/ 恢复 / 删除 / 导出等既有交互。
- 自动保存：编辑停顿 1.5s 静默保存，保存状态机（已保存/未保存/保存中/保存失败），Cmd/Ctrl+S，离开页面前拦截未保存。
- 章节 Markdown 预览：编辑器排版区新增「视图」分段（编辑 / 预览 / 分栏），预览随 `editContent` 实时更新，复用字号与行距偏好；渲染为纯函数 `renderMarkdownPreview`（`src/lib/markdown-preview.js` + `.d.ts`，无 IO / 无 React）：用户文本先整体 HTML 转义再插入有限标签，支持标题、粗斜体、行内/围栏代码、引用、有序/无序列表、分隔线；拒绝 raw HTML / script 注入；空正文显示占位「（暂无正文）」。不影响自动保存、Cmd/Ctrl+S、乐观锁与阅读模式等既有交互。
- 并发保护：`chapters.version` 乐观锁，每次写入（正文/标题/卷/状态/排序，以及 AI 生成、润色应用、版本恢复、改名同步、批量替换等落库路径）都 +1；保存时回传客户端持有的版本号，不一致返回 409 + 当前行，前端回读服务端最新内容并提示，避免后保存者静默覆盖前者。带版本保存走 `UPDATE ... WHERE id = ? AND version = ?` 原子条件更新（`updateChapterIfVersion`），并发写入时 changes = 0 返回 409 且不产生多余快照；仅元数据被本页其它操作推高版本时（内容与基线一致）自动采用新版本静默重试一次。

### 2.2 大纲与设定

- 大纲：AI 生成、逐条编辑、增删、保存覆盖、删除时解除章节关联（保留正文）、可选同步已建章节标题、按关键词（标题 / 摘要）与层级（条目序号 seq）筛选。
- 设定集：分类条目 CRUD、别名、从当前章节提取候选设定、设定覆盖率/未使用统计、改名同步正文与大纲、按关键词（标题 / 内容 / 标签）与分类筛选。
- 设定集筛选：工作台设定集面板列表上方提供关键词输入框（「搜索标题 / 内容 / 标签」）、分类下拉（「全部分类」+ 已有分类，由 `collectBibleCategories` 去重排序生成）、「显示 X / Y 条」计数；无命中时给空态文案与「清空筛选」按钮（同时重置关键词与分类）。筛选逻辑为纯函数 `filterBibleEntries(entries, { query, category })`（`src/lib/bible-filter.js` + 同名 `.d.ts`，无 IO / 无 React 依赖）：`query` trim 后为空/未传/类型异常则不过滤关键词，否则对标题 `title`、内容 `content`、标签 `tags` 做大小写不敏感包含匹配（命中任一字段即保留；标签来源为 `tags` 与 `aliases`——设定集的别名在库里就是标签形态，一起算；字段兼容 `string[]` 与字符串 / JSON 数组串）；`category` trim 后为空/未传则不过滤分类，否则只保留分类 trim 后完全相等的条目（不做子串匹配；关键词也不再匹配分类，分类只走下拉）；两条件叠加（AND）、保持原顺序、返回原对象引用；空/非法入参安全（`entries` 非数组返回 `[]`，`options` 缺省/类型异常按不过滤处理，列表中的非对象元素跳过）。筛选为空时区分两种文案：设定集本就为空显示「还没有设定」，有筛选条件但无命中显示「无匹配设定：没有找到符合当前筛选条件的设定（共 N 条）」。正在编辑的那条即使不匹配也固定展示（纯展示层过滤，不影响新增 / 编辑 / 保存 / 删除 / 提取候选 / 加入设定集 / 覆盖率等既有交互）；同模块早期的 `filterBibleItems`（关键词另把分类与别名算进搜索范围）保留不动。
- 设定集筛选测试：`tests/bible-filter.test.mjs` 覆盖 `filterBibleEntries` 的标题 / 内容 / 标签（数组、分隔串、JSON 数组串）/ 别名命中、大小写不敏感、关键词不匹配分类、关键词 + 分类叠加、空查询与未传条件、分类 trim 后完全匹配、无命中返回空数组（空态依据）、非数组入参与脏元素、字段缺失安全与顺序 / 原对象引用保持，以及面板源码级接入校验（引入了 `filterBibleEntries` 且不再引用 `filterBibleItems`、搜索框 / 分类下拉 / 计数 / 两种空态 / 清空筛选均就位）；同文件的早期 `filterBibleItems` / `collectBibleCategories` 用例与 `tests/bible-aliases.test.mjs` 保持通过。

- 大纲筛选：工作台大纲面板列表上方提供关键词输入框（「搜索标题 / 摘要」）、层级下拉（「全部层级」+ 当前已有条目的序号，分「指定层级」（第 N 条）与「最小层级（阈值）」（第 N 条及之后）两组）与「显示 X / Y 条」计数；无命中时给空态文案「无匹配大纲：没有找到符合当前筛选条件的大纲条目（共 N 条）」与「清空筛选」按钮（同时重置关键词与层级）；筛选生效时正在编辑的那条（含本地新增、尚未落库的草稿行）即使不匹配也固定保留展示并标注「正在编辑的条目始终展示」，不丢未保存草稿。筛选逻辑为纯函数 `filterOutlineEntries(entries, { query, level })`（`src/lib/outline-filter.js` + 同名 `.d.ts`，无 IO / 无 React 依赖）：大纲在本仓库是扁平列表（`outlines` 表只有 `seq` / `title` / `summary`，无嵌套层级字段），所以「层级」= 条目在全书大纲里的序号 `seq`；`query` trim 后为空 / 未传 / 类型异常则不过滤关键词，否则对可见字段 `title`、`summary` 做大小写不敏感包含匹配（命中任一即保留；大纲条目没有「备注」字段）；`level` 一个参数表达三种语义——未传 / `null` / `''` / 纯空白 / `'all'`（大小写不敏感）→ 全部层级不过滤，正整数或纯数字串（如 `3` / `'3'`）→ 指定层级只保留 `seq` 严格相等（不做子串 / 前缀匹配），`'>=N'`（如 `'>=3'` / `'>= 3'`）→ 最小层级阈值只保留 `seq >= N`；`N` 非正整数等非法值按「不过滤」处理；`seq` 缺失 / 非正整数的条目在无层级条件时保留、有层级条件时不命中；关键词与层级 AND 叠加、保持原顺序、返回命中条目的原对象引用；空 / 非法入参安全（`entries` 非数组返回 `[]`，`options` 缺省 / 类型异常按不过滤，元素非对象跳过）。筛选为纯展示层过滤，不改数据，也不影响编辑 / 草稿新增 / 保存 / 删除 / 据此建章 / 批量建章 / AI 生成大纲等既有交互（保存仍按完整 `outlineRows` 顺序重排 `seq`）。
- 大纲筛选测试：`tests/outline-filter.test.mjs` 覆盖 `filterOutlineEntries` 的标题 / 摘要命中、大小写不敏感、不匹配 key / id / seq 等其它字段、`query` trim 与空查询、`level` 的全部 / 指定层级 / 最小层级阈值（`>=N`） / 非法值宽容、`seq` 缺失或非正整数、关键词 + 层级叠加、无命中返回空数组、字段缺失与非法类型安全、顺序与原对象引用保持、非数组入参与脏元素，以及大纲面板源码级接入校验（引入了 `filterOutlineEntries`、搜索框 / 层级下拉两种语义 / 计数 / 两种空态 / 清空筛选均就位，编辑中条目固定保留）；同仓库既有 `tests/bible-filter.test.mjs` 等用例保持通过。
### 2.3 AI 写作能力

- 单章流式续写、按大纲续写、一键续写 1–5 章（NDJSON 进度、可取消，已生成章节保留）。
- 本次上下文清单：生成前可展开「本次上下文」，除块级勾选（书籍/设定集/前情/大纲/衔接正文）外，支持按**设定条**与**前文章节**逐条**置顶**（优先注入 / 置顶可拉回超出默认窗口的更早章）或**排除**（单条不落 prompt）；`selectChapterContext` 纯函数入参 `pinBibleIds` / `excludeBibleIds` / `pinChapterIds` / `excludeChapterIds`（`normalizeIdList`）；预览 `GET /api/chapters/[id]/context` 与流式 `POST .../generate` 共用同一组装逻辑；`stats.bibleItems` / `stats.chapterItems` 回传注入状态（含条目估算字数 `chars`）供面板展示。
- 上下文注入预算：`buildContextBudgetSummary`（`src/lib/chapter-context-budget.js`）按块汇总 `totalChars` / `limitChars`（默认 `DEFAULT_CONTEXT_CHAR_LIMIT` = 28_000，可用环境变量 `LINGWEN_CONTEXT_CHAR_LIMIT` 覆盖）、`overLimit`、块级 `breakdown` 与粗算 `estimatedTokens`（1 字 ≈ 1 token）；面板展示预算条与超限提示。
- 上下文 FTS 召回注入：`loadFtsRecallForChapterContext`（`src/lib/search-fts-recall.js`）按本章标题 / 大纲 / 上一章 / 额外要求拼 OR 查询（`buildContextFtsQuery`），在**当前书**内 `search_fts` 取 top 命中（默认 8 条，排除本章正文）；`selectChapterContext` 增加可排除块 **检索召回**（`fts`），命中设定加分前排、命中旧章自动并入前情（等同 FTS 置顶）；预览与流式生成共用；可用 `LINGWEN_CONTEXT_FTS_RECALL=0` 关闭。
- 上下文超预算自动裁块：`chapter-context-trim.js` + `selectChapterContext` 迭代裁减（FTS 条数/摘要 → 更早章窗口 → 设定条数 → 上一章尾/摘要 → 衔接正文 → 滚动摘要 → 结构化记忆 → 书籍信息/FTS 块）；`stats.budgetTrim` / `budget.trimmed` 回传裁块步数；标题/任务/大纲/目标/额外要求不自动移除。
- 滚动摘要（全书 / 当前卷）：`book-rollup.js` 由当前章之前各章 `summary`（无则取正文开头）近章优先拼接；注入可排除块 **滚动摘要**（`rollup`）；`books.rollup_summary` + `rollup_meta`（含 `volumes` 卷级 LLM 浓缩 JSON）缓存全书与本卷脉络，`GET|POST /api/books/[id]/rollup`（`scope: book|volume|both`）预览与刷新；工作台 **「刷新全书浓缩」** / **「刷新本卷浓缩」** / **「刷新全书+本卷」**（`scope: both`）；过期缓存提示（`evaluateRollupCacheStatus`）；上下文统计区分全书 / 本卷缓存与过期未注入。
- 结构化记忆：`chapter-context-memory.js` + `chapter-context-timeline.js` + `character-appearance.js` 注入可排除块 **结构化记忆**（`memory`）——按本章相关文本与**截至当前章之前的出场统计**优选人物卡 + 人物关系 + **故事时间线**（无 `chapter_id` 或早于当前章）+ **出场统计小节** + **未回收伏笔**（设定分类含「伏笔/线索」；`bible.foreshadow_resolved` 或分类含「已回收/已兑现/已揭示」的回到主设定块，设定集 UI 可勾选切换）；`partitionBibleByForeshadow` 与记忆块共用同一未回收口径；超预算可缩短或移除；`context`/`generate` 加载人物 / 关系 / `listTimelineEvents`。
- 章节润色：流式预览 → 应用（自动存旧版）→ 撤销；可中止。
- 章节摘要生成、单章 AI 检查（问题列表）、整书体检（大纲覆盖率、设定使用、日志统计）。
- 作品内 AI 助手（流式对话）。
- 写作日历：每日字数、14 天柱图、月视图、连续写作天数、每日目标；独立统计页 `/stats`。

### 2.4 搜索、导入导出

- 全局搜索：书架「全局搜索」跨章节 / 大纲 / 设定（`GET /api/search?q=&limit=`），底层为 SQLite **FTS5** 虚拟表 `search_fts`（`unicode61` 分词，按 `bm25` 相关度排序；`buildFtsMatchQuery` 把用户输入切成前缀词条）；章节 / 大纲 / 设定写入时由触发器增量同步，老库首次 `initDb` 自动建表并全量重建；默认 `limit=20`、上限 50；仍返回书目 + 类型 + 标题 + snippet，可跳转章节；防抖浮层 + 键盘导航。
- 全文查找替换（作品级，支持范围与预览）。
- 导入：Markdown（含预览拆分）、JSON 快照。
- 导出：单章 MD；整书 MD / TXT / DOCX / EPUB / JSON；整书 Markdown 包（多文件 ZIP：README 索引 + 每章独立 .md，有卷章节按卷分目录）；可选大纲与设定集附录（整书 md 为附录块，MD 包为独立 appendix-outline.md / appendix-bible.md）；按卷插入卷标题。
- 单章导出为 Markdown 文件：编辑器操作栏的「导出本章」按钮（仅选中章节时显示；命令面板同源条目「导出本章」，keywords 含「导出 / 章节 / 下载 / export / chapter / markdown」）点击后直接下载 `/api/chapters/[id]/export?format=md`，把当前章节存成 `<章节标题>.md`。
  - 纯函数：`src/lib/chapter-export.js`（+ 同名 `.d.ts`，无 IO / 无数据库 / 无 React 依赖）导出 `buildChapterExport(chapter, format)` → `{ body, contentType, filename, asciiFilename }`、`chapterExportFilename`、`chapterFilenamePart`、`CHAPTER_EXPORT_FORMATS`（`['md', 'txt']`）、`CHAPTER_FILENAME_FALLBACK`（`'未命名章节'`）。
  - 正文排版：`md` 首行 `# <章节标题>`，有卷名时空一行接 `> 卷：卷名`，再空一行接正文，contentType 为 `text/markdown; charset=utf-8`；`txt` 首行纯标题、卷信息写作 `卷：卷名`，contentType 为 `text/plain; charset=utf-8`；`format` 只认 `'txt'`，缺省 / 非法 / 大小写不符一律按 `md`（与整书导出同口径）；正文以单个换行结尾，正文里的 CRLF 归一为 LF、内容不做 Markdown 转义。
  - 边界处理：标题为空 / 纯空白时标题行兜底「未命名」；正文缺失 / 空串 / 纯空白时只输出标题（与卷信息）行、不报错；卷名走 `volume-match.js` 的 `toVolumeValue` 同口径规范化（缺失 / 非字符串 / 纯空白 = 未分卷，不输出卷信息行；首尾不可见空白剥掉、中间内容原样）；非法入参（`undefined` / `null` / 非对象）不抛错，按空章节兜底。
  - 文件名：`chapterFilenamePart` 把路径分隔符、Windows 保留字符、控制字符与空白连续合并为 `-` 并去掉首尾 `-` / `.`，清洗后为空兜底「未命名章节」；响应头同时给纯 ASCII 兜底名（如 `chapter.md`，写入 `filename="..."`）与 RFC 5987 编码的 `filename*=UTF-8''<encodeURIComponent(文件名)>`。
  - 接口：`GET /api/chapters/[id]/export?format=md|txt`（`src/app/api/chapters/[id]/export/route.ts`）200 返回导出正文并带 `Content-Type` + `Content-Disposition: attachment; ...`；章节 id 非整数 → 400 JSON、章节不存在 → 404 JSON、其它异常 → 500 JSON（不带附件响应头）。
  - 测试：`tests/chapter-export.test.mjs`（纯函数：md/txt 排版、有/无卷名与卷名空白处理、`format` 非法回落 md、标题兜底、空正文、非法入参、CRLF 归一、文件名清洗与兜底、`filename` 编码 / `asciiFilename`）与 `tests/chapter-export-api.test.mjs`（子进程直接调用路由函数：200 正文与响应头、无卷章节、显式 `txt`、非法 `format` 回落、400 / 404，并校验章节页含「导出本章」按钮且指向 `/api/chapters/${selectedChapter.id}/export?format=md`）。

### 2.5 自动备份

- `src/lib/backup.js`：`backupNow()` 用 `VACUUM INTO` 把当前库备份为一致快照到 `data/backups/lingwen-YYYYMMDD-HHmmss.db`（WAL 下同样一致），保留最近 N 份并清理更旧的备份；N 由 `LINGWEN_BACKUP_KEEP`（默认 7）控制，备份目录由 `LINGWEN_BACKUP_DIR` 覆盖。
- 接口：`GET /api/backups` 列出备份（名称/大小/时间），`POST /api/backups` 立即备份并返回结果。
- 启动自动备份：`src/instrumentation.ts` 在服务启动时通过 `scheduleStartupBackup()` 用 `setImmediate` + `unref` 后台补一次当天备份（当天已有则跳过），不阻塞监听。
- 备份管理页 `/backups`（`src/app/backups/page.tsx`）：展示备份目录、保留份数与备份列表（名称 / 大小 / 时间，最新一份带「最新」标记），提供「立即备份」「刷新」按钮，入口在书架页工具条的「备份管理」。

## 3. 数据模型

| 表 | 用途 |
|----|------|
| `books` | 书籍主表（title/genre/summary/style） |
| `bible` | 设定集条目（category/title/content/aliases） |
| `outlines` | 大纲（seq/title/summary/status） |
| `chapters` | 章节（outline_id/seq/title/content/word_count/summary/status/volume/version 乐观锁） |
| `chapter_revisions` | 章节正文历史快照 |
| `writing_sessions` | 写作字数增量（日历/统计数据源） |
| `app_settings` | 键值配置（如每日目标） |

迁移方式：`CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info` 探测后 `ALTER TABLE ADD COLUMN`，老库原地升级，不删数据。

## 4. API 一览（45 个路由）

- 书籍：`/api/books`、`/api/books/[id]`、`/api/books/[id]/duplicate`、`/api/books/[id]/stats`、`/api/books/[id]/check`、`/api/books/[id]/assist`
- 章节：`/api/books/[id]/chapters`、`/api/books/[id]/chapters/batch`、`/api/books/[id]/chapters/generate-batch`、`/api/chapters/[id]`、`/api/chapters/[id]/generate|polish|review|summary|context|extract-bible|export|revisions*`
  - 单章导出：`/api/chapters/[id]/export`（GET 导出单章 Markdown，`format=md|txt`，缺省 / 非法按 `md`）
  - 版本快照：`/api/chapters/[id]/revisions`、`/api/chapters/[id]/revisions/[revisionId]`（GET 读全文 / PATCH 改备注 / DELETE 删除单条）、`/api/chapters/[id]/revisions/[revisionId]/restore`、`/api/chapters/[id]/revisions/[revisionId]/export`（GET 导出该版本 Markdown）
- 大纲/设定：`/api/books/[id]/outline`、`/api/books/[id]/bible`、`/api/bible/[id]`
- 卷：`/api/books/[id]/volumes`（整卷改名/合并/清除；`from` / `to` 自动 trim，兼容库里带首尾空格的卷名，`to` 空 / null = 清除卷）
- 人物/关系/时间线：`/api/books/[id]/characters`、`/api/characters/[id]`、`/api/books/[id]/character-relations`、`/api/character-relations/[id]`、`/api/books/[id]/timeline-events`、`/api/timeline-events/[id]`
- 备份：`/api/backups`（GET 列出备份 / POST 立即备份）
- 导入导出：`/api/books/[id]/export`、`/api/books/[id]/export/json`、`/api/books/[id]/export/bundle`（`format=zip`，整书 Markdown 多文件包；`include=outline,bible` 同整书导出）、`/api/books/import/json`、`/api/books/import/markdown*`
- 检索/替换：`/api/search`、`/api/books/[id]/find-replace`
- 统计：`/api/stats`、`/api/stats/daily`、`/api/stats/month`、`/api/stats/export`、`/api/settings/daily-goal`

## 5. 当前验证基线

- 基线刷新：2026-12-25，`pnpm typecheck` / `pnpm test` / `pnpm build` 三条均通过（测试 547/547 通过、0 失败、0 跳过；73 个测试文件）。
- `pnpm typecheck`：通过（`tsc --noEmit`，0 错误）。
- `pnpm test`：**547/547**（`node --test tests/*.test.mjs`，77 个测试文件；含时间线/记忆 `tests/chapter-context-timeline.test.mjs`、`tests/chapter-context-memory.test.mjs`、多卷上下文烟测 `tests/chapter-context-multivolume-smoke.test.mjs`、滚动摘要 API `tests/rollup-api.test.mjs`、滚动摘要 `tests/book-rollup.test.mjs`，上下文超预算裁块 `tests/chapter-context-trim.test.mjs`，上下文 FTS 召回 `tests/chapter-context-fts.test.mjs` + `tests/search-fts-recall.test.mjs`，上下文预算 `tests/chapter-context-budget.test.mjs`、上下文置顶/排除 `tests/chapter-context-pin-exclude.test.mjs`，全局搜索 FTS5 `tests/search-fts.test.mjs` + `tests/search-api.test.mjs`（MATCH 命中、`limit`、空查询），编辑器 Markdown 预览 `tests/markdown-preview.test.mjs`（标题/列表/代码块/转义防注入 + 工作台编辑/预览/分栏接入），含单章导出为 Markdown 的纯函数用例 `tests/chapter-export.test.mjs` 与路由 / 页面验收 `tests/chapter-export-api.test.mjs`（200 正文与 `Content-Type` / `Content-Disposition`、无卷章节、`txt`、非法 `format` 回落 md、400 / 404、编辑器「导出本章」按钮），PATCH 路由乐观锁 200/409 校验，卷改名 `PATCH /api/books/[id]/volumes` 路由验收 `tests/volume-rename-api.test.mjs`（库里旧卷名带首尾空格命中、入参旧卷名带首尾空格、新卷名自动 trim、清除卷 null / 纯空白、空旧卷名 400、不波及其它卷与其它书、命中行 version +1），以及卷管理全书汇总行 / 定稿占比 `buildBookVolumeSummary`、`formatFinalRate` 边界用例，章节目录筛选 `filterChapters` 的标题 / 卷名 / 大小写不敏感 / onlyDraft / 组合 / 空结果 / 非法入参用例 `tests/chapter-filter.test.mjs`，版本历史筛选 `filterRevisions` 的关键词 / 来源 / 组合 / 大小写不敏感 / 空结果 / 非法入参用例 `tests/revision-filter.test.mjs`，书架筛选 `filterBooks` 的书名 / 作者 / 简介 / 大小写不敏感 / 空查询 / 无匹配 / 非法入参用例 `tests/book-filter.test.mjs`，整书 Markdown 包导出纯函数 `tests/book-md-bundle.test.mjs`（README 索引、按卷分目录每章独立 `.md` 且与单章导出逐字节一致、空书、非法入参、`include=outline,bible` 附录文件与链接、ZIP 条目与文件名）与路由 / 页面验收 `tests/book-md-bundle-api.test.mjs`（`application/zip`、`Content-Disposition` 双文件名、空书、含卷章节、附录开关、非法 `format` 回落 zip、400 / 404、工作台「导出 MD 包（ZIP）」按钮），卷状态后端与卷管理页状态下拉 `tests/volume-status-api.test.mjs` + `tests/volume-status-ui.test.mjs`（`status` 落库 / 清空 / 非法值 400 不落库、下拉四选项、变更即 PATCH `{ status }`、「未设置」传 null、失败恢复已保存值并就地报错），以及 EPUB 卷扉页生产链路验收 `tests/book-export-epub-volume.test.mjs`（子进程真实落库建书 + 卷实体含 summary + 带卷章节，走 `GET /api/books/[id]/export?format=epub` 解压断言 `OEBPS/volume-1.xhtml` 含 `epub:type="titlepage"` 与两段 `<p>` 简介、`volume-2.xhtml` 无 summary 仍只有 `<h1>`、spine 顺序与 nav 不受影响、无卷书不产出卷文档）。
- `pnpm build`：通过（45 个 API 路由，7 个页面：4 个静态预渲染 `/`、`/backups`、`/stats`、`/_not-found` + 3 个动态页 `/books/[id]`、`/books/[id]/find-replace`、`/books/[id]/volumes`）。
- 真实 LLM 烟测：建书 → 设定 → 大纲 → 建章 → 流式生成 → 落库 → 检查 → 导出，链路可用。
- 浏览器验证（人工 Playwright）：书架、三栏工作台、卷分组、批量操作、版本 diff、390px 响应式均通过；最近一次 AW 为 12/12。
- 数据基线：示例库保持 2 本书（book1/book2），临时验证书均按「建 → 验 → 删」清理。
- WFXM live-dialog 验收（2026-12-25）：卷目标字数/状态/排序与 EPUB 卷扉页已对话交付至 0a22dbc7。

## 6. 仍明显缺失 / 待完善

按「影响面 × 修复成本」粗排，P1 为优先处理项。

### 规划级结构缺口（当前只有最小版）

以下三项不是零散缺陷，而是产品结构上的明显缺口；现有实现只覆盖了「能写」的最小闭环，距离「长篇可控」还差一层。

#### A. 卷/分册结构

现状：`chapters.volume` 文本与 `volumes` 实体表双写（`volume_id` + `match_key` 同步）；目录按「相邻章节卷名变化」分组；支持批量设卷、整卷改名/合并/清除。卷管理页 `/books/[id]/volumes` 列出每卷「卷名 · N 章 · M 字」、「定稿 X/Y 章」与定稿占比；`GET /api/books/[id]/volumes` 返回卷实体列表，`PATCH /api/volumes/[id]` 可改卷 `summary`/`seq`/`title`（改名会回写章节 `volume` 文本）。

仍缺：

- 卷实体现有 title/summary/seq/target_word_count/status：仍无改名历史；卷管理页已可编辑并保存卷简介、目标字数（带当前 / 目标进度条）与卷状态（未设置 / planning / writing / finalized 下拉）。
- 卷级排序只有上移 / 下移按钮（按 `volumes.seq` 与相邻卷互换；已按 seq 排序展示），仍无拖拽排序、无空卷占位插入。
- 没有卷级深度统计：卷管理页只有章节数 / 总字数 / 定稿章数、定稿占比（含全书汇总行）与目标字数进度，仍看不到写作日历按卷分布、卷级字数趋势。
- 没有跨卷批量移动章节的专用交互（只能先勾选再批量设卷，且无法保持章序）。
- 导出 EPUB 已支持卷级嵌套目录（有卷时卷为一级、章嵌套其下；未分卷章节顶层平级；全书无卷保持原平铺）与卷扉页（卷文档容器带 `epub:type="titlepage"`，卷简介来自 `volumes.summary`——按 `volume-match.js` 的 `volumeMatchKey` 匹配卷实体，简介 trim 后按空行分段输出 `<p>`，无 `volumes` / 无 `summary` / 纯空白时退化为旧版仅 `<h1>卷名</h1>`；生产导出链路已接通：`repo.getBookExport` 聚合 `volumes`（与 `GET /api/books/[id]/volumes` 同源），`GET /api/books/[id]/export?format=epub` 把 `aggregate.volumes` 传给 `buildBookEpub`）；卷封面仍未实现。
- 卷改名已兼容旧卷名首尾空白（匹配与落库都先剥首尾不可见空白，见上文 `volume-match.js`），但仍不做大小写 / 中间空白 / 别名归并；无改名历史与撤销。

建议最小下一步：卷级排序拖拽；EPUB 卷封面。

#### B. AI 上下文工程

现状：已有单章上下文预览、块级排除与置顶·排除、注入字数预算面板、**本书内 FTS 召回块**与设定/章节加成、**超预算规则阶梯自动裁块**、**滚动摘要**与浓缩缓存、**结构化记忆块**（人物/关系/时间线/出场统计/未回收伏笔，与设定分区 `foreshadow_resolved` 联动）；人物面板展示**截至当前章之前**的出场章数与提及次数；预览与流式生成共用 `selectChapterContext`。

仍缺：

- token 预算裁剪仍为规则阶梯（非相关度最优）：自动裁块已落地，但无按 FTS/提及得分的智能删减、无真实 tokenizer。
- 检索式记忆仍偏最小：已有 FTS5 召回注入，无 embedding、无跨书检索、无独立伏笔表（伏笔仍借 bible 分类 + `foreshadow_resolved` 字段）。
- 分层记忆仍不完整：时间线已注入上下文，但无与章节正文的自动一致性校验；出场统计为正文/标题字面匹配，无别名归一化与首次出场章字段。
- 上下文可控性仍有限：已有块级字数预算可视化、浓缩缓存过期提示与「刷新全书+本卷」；无按条拖拽排序、无跨会话记忆预设。
- 没有冲突消解：设定与正文、别名与真名、时间线矛盾时没有提示或优先级规则。
- 没有 prompt 版本化与 A/B：提示词散落在代码里，改动无法回滚/对比效果。
- 没有成本与缓存观测：无 token 统计、单章成本、缓存命中率，也没有失败重试与备用模型路由（与 P1-4 相关）。

建议最小下一步：人物关系图 / 出场与人物卡字段联动（首次出场章）；上下文智能裁块与 tokenizer；时间线一致性校验。

#### C. 人物关系 / 时间线 / 世界观视图

现状：已有人物卡 / 关系 / 时间线 CRUD 与工作台视图，并部分注入写作上下文；人物列表已有**出场章数/提及次数**（当前章之前）；仍缺关系图、事件与时间线一致性校验、双向链接等深度视图。

仍缺：

- 人物卡：姓名/别名/外貌/性格/目标/当前状态/首次出场章节；现在只能写成一条设定文本。
- 人物关系图：谁与谁是什么关系、强度/方向/变化；无关系表，也无图谱视图。
- 时间线：故事时间 vs 叙述时间、事件先后、章节归属；无事件表，无法检查「先死后出场」这类矛盾。
- 世界观视图：地点/势力/规则/物品的分类地图或树状结构；现在仅有设定分类文本。
- 交叉引用：人物/地点/事件与章节正文双向链接、未使用提醒（出场统计已有最小版，无跳转章列表）。
- AI 抽取与一致性检查：从章节自动抽取人物/关系/事件候选（现只有设定候选提取），并做年龄、称呼、时间线一致性校验。

建议最小下一步：新增 `characters` 与 `character_relations` 两张表 + 人物卡/关系列表视图，再补 `events` 时间线；世界观先复用 bible 分类，不急着做地图。

### P1 · 可用性与数据安全

1. **无鉴权与请求防护**：所有写接口无登录、无 CSRF、无速率限制；只适合本机单用户，端口一旦暴露即可被任意修改数据。
2. **备份仍为单文件级（部分解决）**：已有 `VACUUM INTO` 日启备份 + `/backups` 管理（见 §2.5）；仍缺一键从备份恢复 UI、导出 JSON 与备份的联动说明、异地副本。
3. **多标签页并发覆盖（部分解决）**：章节已有 `version` 乐观锁，保存带版本号，不一致返回 409 且前端回读服务端内容并提示，不会静默覆盖；仍缺「对比差异后保留本地强制覆盖」按钮，冲突时本地未保存改动被服务端内容替换（有提示，但无合并界面）。
4. **AI 失败无重试/降级**：generate / polish / assist 上游超时或 429 时只回错误，没有自动重试、备用模型或断点续跑；长章节生成中途失败需人工重来。

### P2 · 体验与一致性

5. **卷仍是自由文本**：虽有 `volumes` 实体表（title / summary / seq / target_word_count / status）与章节行双写，但排序仍由章节 seq 间接决定，无法调整卷顺序、批量重排章节（保持章序）；卷简介已可保存、卷目标字数与卷状态也已在卷管理页接入（目标字数带当前 / 目标进度条与前端非法输入拦截，状态为 未设置 / planning / writing / finalized 下拉，后端列为 `volumes.target_word_count` / `volumes.status`，接口 `PATCH /api/volumes/[id]`）；卷统计目前只有章节数 / 总字数 / 定稿章数 / 定稿占比；卷改名匹配已兼容旧卷名首尾空白（`volume-match.js` 规范化后比较，历史脏卷名可一并改名 / 合并 / 清除），但仍不做大小写 / 中间空白 / 别名归并。
6. **搜索仍是最小版**：已用 FTS5 + bm25 相关度（见上），但仍是前缀词条匹配、无中文分词优化 / 同义词 / 拼音；超长正文下仍可能漏检或排序不理想。
7. **EPUB 仅最小可用**：无封面 / 卷封面；已支持卷级嵌套目录（卷为一级、章嵌套其下，未分卷章节平级，无卷时保持平铺）与卷扉页（`epub:type="titlepage"`，卷简介取自 `volumes.summary`，无简介的卷仍只输出 `<h1>卷名</h1>`）；ZIP 条目按规范区分（mimetype 为 stored，其余条目 deflate 压缩）；元数据仅限语言 zh-CN + 书籍 author（缺省回落 LingWen）/ summary（有则写入 dc:description），不支持自定义 ISBN / 简介页。
8. **编辑器以 textarea 为主**：已支持 Markdown 预览（编辑 / 预览 / 分栏，见上）；仍无富文本、拼写检查、段落拖拽；10 万字以上单章的输入/滚动性能未做压测。
9. **版本历史能力有限**：只存正文不存标题/卷；每章 20 条，支持为快照添加/修改/清空备注（≤50 字），列表支持按备注关键词（大小写不敏感）与来源筛选（`filterRevisions`，见上「版本历史」）；diff 支持「历史 vs 当前」或任选两版历史做 A/B 并排对比（见上「版本历史」）；仍无跨章节版本检索、无自动清理策略配置。
10. **统计口径存在盲区**：写作日历依赖保存时的字数净增量；导入历史稿件不会回填过去日期；时区固定本机，跨时区旅行会跳日。
11. **大纲/设定的批量能力弱**：无「按卷生成大纲」「跨书复制设定/大纲」「设定关系图」；设定去重/合并需手工。

### P3 · 工程与运维

12. **无 CI / Docker / 部署脚本**：测试、typecheck、build 全靠本机手动执行；没有 GitHub Actions 或容器化交付。
13. **测试覆盖偏底层**：以纯函数与数据层单测为主，API 路由集成测试仅覆盖章节 PATCH 乐观锁 409 等少量接口，没有 React 组件测试；UI 回归依赖人工 Playwright 脚本。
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
