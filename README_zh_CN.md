# Zotero 笔记（SiYuan 插件）

[English](README.md)

在思源笔记桌面端浏览 Zotero 10+ 文库，保留分类层级，按需创建论文文档与 `Note` 子文档，并将撰写内容回传到对应的 Zotero 条目。

> **0.6.0 发布版**
>
> 0.6.0 是面向公开发布的版本，可从 [Releases](https://github.com/bnoij/siyuan-plugin-zotero-notes/releases) 下载 `package.zip` 安装。仍建议保留思源工作空间与 Zotero 数据的独立备份；遇到问题欢迎通过 [GitHub Issues](https://github.com/bnoij/siyuan-plugin-zotero-notes/issues) 反馈复现步骤与建议。

![Zotero 笔记预览](preview.png)

## 功能

- 自动导入个人文库的全部文献、嵌套分类和附件索引。
- 在思源 Dock 侧边栏中保留 Zotero 目录结构。
- 支持按标题、作者、年份和标签搜索。
- 按需创建文档，首次导入不会批量改写笔记本。
- 创建插件维护的论文页和用户自由撰写的 `Note` 子文档。
- 生成基本信息、摘要、标签和本地/Zotero 附件链接。
- 刷新论文元数据时不会修改 `Note`。
- 将 `Note` 导出为标准 Markdown，再转换为安全、可编辑的 Zotero 富文本笔记。
- 回写前以渲染效果预览，并逐项提示上传后可能丢失的格式；重复回写更新同一篇 Zotero 子笔记，并通过版本前提避免覆盖冲突编辑。
- 可设置文献列表中显示的作者数量，超出部分以“等”省略，避免长作者列表溢出。
- 可分别设置文库自动同步间隔和 Note 自动回传间隔（分钟，0 为关闭），Note 自动回传仅上传内容有变化的笔记。
- 文库刷新默认增量同步：先比对 Zotero 本地版本号，只拉取有变化的条目并识别删除；也可在设置中切换为全量同步。
- 论文文档带有 `custom-zotero-*` 属性标记，绑定关系与自动迁移基于思源数据库中的标记完成。
- 修改笔记本或根文档名称后，已有论文笔记自动迁移到新的根文档下，同名文档自动追加 itemKey 后缀。
- Dock 面板与按钮样式使用思源主题变量，自动适配明暗与第三方主题。
- 在编辑器中多选文献并插入数字式、作者-年份式或叙述式引用，生成可刷新的文末参考文献。
- 正文引用支持右键菜单：编辑该处引用（增删文献）、切换形态、切换样式、定位到文末条目、刷新本篇引用。
- 引用操作内置撤销栈（每篇文档 20 步，`Ctrl+Alt+Z`），补上内核写入无法被编辑器 `Ctrl+Z` 撤销的缺口。
- 每条文献的上次渲染结果会存进文档属性快照：条目在 Zotero 中被删或换机后，文末仍按快照显示原文，并明确标注哪几条已找不到。
- 文末文献表标题可配置，条目末尾带 ↗ 回跳 Zotero。
- 首次启用时提供四步使用引导，可在设置中重播。
- 导入文献时提供“合并（只补空字段）”，重复条目不必重建。
- 可为全部论文文档设置默认标签，保存后自动补齐且保留已有标签。
- 文献数据库新增“引用键”列，可配置 `{author}{year}{title}` 模板用于导出。
- 提供环境自检，一屏确认 Zotero 连接、pdf2zh 可执行文件与密钥配置。
- 翻译任务在窗口左下角显示实时进度与失败原因。
- 将 PDF 高亮、批注、页码和 Zotero 跳转链接导入 Note 的独立“PDF 标注”区域，不影响其他笔记。
- 支持 GB/T 7714、APA、IEEE、BibTeX/BibLaTeX、Typst、LaTeX 引用导出，以及 Markdown、Word、LaTeX 文档导出。
- 提供安全的 Note 初始模板，支持固定元数据字段与 if/range 控制结构，不执行任意 JavaScript。
- 将文献映射到思源原生数据库，按论文文档 ID 绑定行，重复同步不会重复建行。
- 支持 CSL-JSON、BibTeX 文件导入，以及 DOI、arXiv、ISBN、PMID/PMCID、URL 检索导入。
- 支持本地 PDF 的 XMP 与有限文本流识别，展示识别来源和置信度，文件名仅作低置信度兜底。
- 调用用户已有的 pdf2zh 创建单语或双语译稿附件，保留原始 PDF，支持有界并发、单项取消、失败清理与进程超时。
- 跨文档统一引用编号，生成受管 `Reference` 子文档，并将引用文献加入稳定的 Connected Documents 分类。
- 提供 `ensure_papers`、`write_documents`、`refresh_library`、`translate_paper` Agent Action，以及有界 eventBus 文库事件负载。

## 前置条件

- 思源笔记 3.7.0 或更高版本，Windows / macOS / Linux 桌面端。
- Zotero 10 或更高版本。
- 导入和回写时，Zotero 必须正在运行。
- 在 Zotero 的“设置 → 高级”中开启“允许此计算机上的其他应用与 Zotero 通信”。

目前不支持 Zotero 7、群组文库、移动端和 Zotero 云端 Web API，也不需要安装 Better BibTeX 或 debug-bridge。

## 安装

### 手动安装

1. 从本仓库的 [Releases](https://github.com/bnoij/siyuan-plugin-zotero-notes/releases) 下载 `package.zip`。
2. 解压到思源工作空间的 `data/plugins/siyuan-plugin-zotero-notes/`。
3. 重启思源，在“设置 → 集市 → 已下载”中启用“Zotero 笔记”。

插件正在申请上架思源集市；在此之前可按上面的步骤从 Releases 安装。

## 使用

1. 打开插件设置，选择笔记存放笔记本。
2. 保持根文档名称为默认的 `Zotero`，或按需修改（已有笔记会自动迁移到新根文档下）。
3. 打开“Zotero 笔记”Dock 并刷新文库。此操作只导入侧边栏索引，不创建文档。
4. 在文献条目上点击“新建笔记”，插件会创建：
   - `Zotero/论文题名`：插件维护的元数据页；
   - `Zotero/论文题名/Note`：用户自由撰写的笔记。
5. 在 `Note` 中撰写内容，点击该文献下方一排按钮中的“回传 Note”，检查 Markdown 预览并确认；也可以在设置中开启 Note 自动回传，插件会按间隔自动上传内容有变化的笔记。
6. 首次回写时，在 Zotero 弹窗中允许插件写入。选择“Always Allow”可让 Zotero 记住本次本地授权。

每篇文献下方都有“新建/打开笔记”“刷新元数据”“回传 Note”“导入 PDF 标注”“在 Zotero 中选中”按钮。未创建笔记时，需要现有文档的按钮不可用。

通过顶栏插件菜单可打开文献多选插入和导出对话框。正文引用保留稳定 itemKey，文末参考文献由 Zotero Local API 按所选样式生成，只更新带插件标记的文献表块。参考文献和“PDF 标注”是受管区域，刷新时会重建，请勿在其中手写需要保留的内容。导出结果为静态内容，不会生成可在 Word 中继续编辑的 Zotero 活域；复杂自定义 CSL 的正文规则不保证完全复刻。

## 引用工作流（0.6.0）

- 正文里的引用是一段带 `zotero://` 的链接：`[Author (2024)](zotero://select/library/items/KEY?f=author-date&zkeys=KEY)`。链接里的 `f=` 记录这一处的形态（`csl` 为数字式，另有 `author-date`、`narrative`），`zkeys=` 记录这一处引用的全部条目。
- 右键引用即得菜单：编辑该处引用（可增可删文献）、切换形态、切换全局样式、定位到文末条目、刷新本篇引用、打开插件设置。
- 编号按正文首次出现顺序自动分配；删除某处引用后执行一次“刷新本篇引用”，文末表会同步收掉对应条目。
- 文末表与 PDF 标注区一样属于受管区域，刷新时重建，请勿在其中手写需要保留的内容。
- 条目在 Zotero 中被删除、或换机后未同步时，文末会用快照里的原文兜底，并在条目后标注“该条目已不在 Zotero 文库中”。
- 内核写入不进入编辑器的撤销栈，引用相关的改动可用命令面板的“撤销上一次引用操作”或 `Ctrl+Alt+Z` 逐步回退（每篇文档保留 20 步）。

## 交互与恢复（0.5.1）

- 编辑器中输入 `/zotero` 插入引用、`/znote` 创建或打开文献 Note、`/zexport` 打开导出；顶栏主菜单、命令面板、文档标题菜单和文档树菜单也可完成对应操作。
- Note 丢失后，打开文献会显示恢复对话框。可以重建 Note、认领同一路径下未被其他文献绑定的现有 Note，或只打开论文页；认领不会改写已有内容，也不会修改 Zotero 子笔记。
- 论文页丢失时，可确认重建论文页和 Note。普通同名文档只有在明确确认后才可认领；属于其他文献的文档绝不换绑。已删除正文无法由插件恢复。
- “高级 → 检查失效绑定”按需列出异常并进入恢复流程，不会在后台批量扫描。
- 设置分为“基础、同步、写作、翻译、高级”，切换标签不会自动保存；确认保存时才会写入。翻译设置增加每篇请求并发数。
- Dock 保留一个主操作，其余文献操作进入“更多”菜单。设置与对话框在窄窗口中使用滚动内容区、固定操作区和单列字段。

0.6.5 修复写入链路上的四处真实缺陷（均在真实 Zotero 文库上验证时暴露）：导入失败此前被解析阶段的空错误列表覆盖，导致失败既不计数也不显示原因；创建条目失败时不再丢弃 Zotero 给出的拒绝原因；提交给 Zotero 的作者不再同时带 `name` 与 `firstName`/`lastName`（Zotero 会直接拒绝，导致所有导入失败）；合并重复条目失败时也会计入失败并显示原因。导入对话框现在会列出失败原因。

0.6.4 为 Dock 增加状态指示与动效：状态行按就绪、加载、成功、失败显示指示点与加载圈，刷新按钮在同步时旋转，条目操作先显示进行中、结束后按真实结果显示成功或失败（取消或无事发生时清除指示），并为对话框加入进入动效，全部动效在系统开启“减少动态效果”时自动降级。同时修正“未选择笔记本”“没有 PDF 标注”等软失败此前被误判为成功的问题。

0.6.3 修复 Dock 条目「更多」菜单点了不出现的问题：思源会在同一次点击事件的后续阶段关闭当前菜单并清空菜单项，插件此前在点击处理里同步创建菜单，菜单因此被立刻移除；现在把「创建 + 填充 + 打开」整体延后到事件派发结束之后。

0.6.2 修复两处在思源 3.8.12 上真实暴露的阻断缺陷：Agent Action 改用宿主的 `addAgentCapability` 注册（此前调用的 `addAgentAction` 在宿主中不存在，会让 `onload` 中断，自动同步与引用撤销栈都未初始化），且任何能力注册失败都不再阻断插件加载；刷新文库后的完成提示改用真实文献数量（此前引用了未定义变量，会把错误写进状态栏）。

0.6.1 补充三处稳定性修复：文档创建锁在缺少 Web Locks 的环境下也由进程内互斥队列兜底，并发恢复同一篇 Note 只会创建一次；等待翻译队列结束的超时循环不再使用 `unref` 定时器，避免等待提前结束；操作队列改为懒初始化，避免在插件初始化完成前调用设置保存时报错。

## 同步与转换规则

同步方向为 **思源 `Note` → Zotero 条目子笔记**，不是实时双向同步。

思源内核先导出标准 Markdown，再使用 Lute 转成 HTML；不会把 Kramdown 块属性或 `.sy` JSON 写入 Zotero。标题、列表、引用、代码、表格和链接由思源转换器处理。写入前会移除脚本、iframe、事件属性和危险 URL。

本地 PNG、JPEG、GIF、WebP 图片会内嵌到 Zotero 笔记。单张图片最大 5 MiB，单次回传图片总量最大 20 MiB；缺失或超限图片会被移除并在预览中警告。

Zotero 原生笔记是富文本 HTML；预览中的 Markdown 是交换格式，不代表 Zotero 内部以纯文本 Markdown 保存。若 Zotero 笔记在回写前已被修改，插件会报告版本冲突，不会自动覆盖。Zotero 条目被删除后，插件不会删除已有思源文档。

个人内容请写在 `Note` 中，论文页由插件维护。题名中的路径保留字符会被替换；同名但不同的文献会追加 itemKey 后缀。

## 隐私与数据安全

文库读取和回写仅访问本机 `127.0.0.1:23119`。设置、文库缓存、文档绑定和用户选择长期保留的 Zotero 本地写入密钥保存在思源插件私有存储中，不包含在发布包内，也不会写入日志。卸载插件不会删除论文文档或 Zotero 条目。pdf2zh 的模型服务由用户自行配置，所选翻译服务可能会接收 PDF 内容，请在翻译前确认其隐私政策。

即使已有上述保护，内部测试期间仍请保持独立备份。

## 翻译与高级工作流（0.5.0）

翻译功能是可选能力：请自行安装并配置兼容的 pdf2zh，在插件设置中填写可执行文件路径、源语言、目标语言和 1–8 篇任务并发数。插件不会自动安装 pdf2zh 或部署模型服务。已创建论文笔记的文献会显示“翻译”按钮，可选择单语（mono）或双语（dual）模式。译稿先写入原 PDF 所在目录，再作为该文献的新附件上传；原始 PDF 和 `Note` 不会被覆盖，重复文献不会同时重复运行同一任务。

需要模型密钥时，先在思源“设置 → 密钥和变量”中保存密钥，再在插件“翻译密钥名称”中填写对应环境变量名（例如 `OPENAI_API_KEY`，多个名称用逗号分隔）。插件只保存变量名，运行时通过 `getSecret` 读取密钥值；不会把密钥值写入设置、日志或 eventBus。未显式列出的 key/token/secret 类环境变量不会传给子进程。

“取消此文献翻译”只取消当前条目；卸载插件会停止调度并终止全部活动进程。进程默认 30 分钟超时，Agent 等待队列默认 31 分钟超时。上传失败会按版本前提删除本次新建的空附件；已完成译稿不会因其他任务失败而删除。自动化测试使用替身 CLI 验证真实进程创建、mono/dual 输出、非零退出、取消与恢复流程，不代表特定 pdf2zh 版本或翻译模型已经通过真实引擎验收。

顶栏“统一多页引用”以当前打开的顶层文档为根，按文档路径确定顺序，重新编号各文档的引用并生成受管 `Reference` 子文档。该子文档和文献表由插件重建，请勿在其中手写内容。随后插件同步 `【【Connected Documents】】→ 根文档ID` 分类，只增加缺失的分类成员关系，不移除其他分类；引用键在 Zotero 中不存在时会明确报错，数据库版本变化会刷新后重试一次。

Agent Action 包括 `ensure_papers`、`write_documents`、`refresh_library` 和 `translate_paper`。`write_documents` 的冲突策略为 `report` 或 `overwrite`；翻译失败会返回具体任务错误。eventBus 的 `GetFromPool` 每次最多返回 200 条简要文献，并通过 `total` 单独报告总数；`Refresh` 可触发文库刷新。所有翻译任务与事件监听均在卸载时清理。

## 模板、数据库与导入增强（0.4.0）

设置中的“Note 初始模板”只用于新建 Note，支持 `title`、`authors`、`year`、`journal`、`DOI`、`abstract`、`tags`、`noteLink`、`itemKey` 以及 `if`/`range` 控制结构；不执行属性链或 JavaScript。已有 Note 不会因模板或元数据刷新被覆盖。

顶栏“文献数据库”会创建或打开原生数据库，并同步已有论文页。标题、作者、年份、期刊、DOI、标签和链接按论文文档 ID 绑定，重复同步只更新行，不删除行或文档。

顶栏“导入文献”支持 CSL-JSON/BibTeX 文件；“检索 / PDF 导入”支持 DOI、arXiv、ISBN、PMID/PMCID 和 URL，以及本地 PDF。识别结果先预览并允许编辑，确认后才创建。重复条目默认跳过；选择“仍创建副本”会真正创建新条目。单条失败会单独报告，不影响其他有效条目。

PDF 识别优先级为 XMP、有限文本流、文件名。置信度低的识别结果必须人工核对，扫描图片 PDF 不支持 OCR。Crossref 没有记录的 arXiv DOI 会回退到 arXiv Atom；外部元数据请求有 15 秒超时。

## Kimi 研究工作流导入（0.2.0）

插件提供两个通用导入操作：`ensure_papers` 确保 Zotero 条目、论文页、`Note` 与绑定存在；`write_documents` 原样写入调用方提供的 Markdown。论文推荐、候选去重、日报/精读内容和冲突处理策略由 Kimi Work 决定，插件不生成日报，也不擅自覆盖冲突文档。

Kimi Work 通过 `/api/file/putFile` 把任务写入插件私有目录 `data/storage/petal/siyuan-plugin-zotero-notes/jobs/pending/`。插件每 2 秒领取任务，经 `processing/` 写入 `completed/` 或 `failed/`。在设置中可关闭“Kimi 研究导入队列”。该目录只保存任务与结果，不包含 Zotero 写入密钥。

`write_documents` 使用 `expectedHash` 作为写入前提：当前文档哈希不一致时返回 `conflict`，只有调用方明确设置 `onConflict: "overwrite"` 才覆盖。`custom-research-content-hash` 记录最近一次导入后的规范化内容哈希；原有 `custom-zotero-server-id`、`custom-zotero-item-key`、`custom-zotero-note-doc-id`、`custom-zotero-note-key` 继续负责文献绑定和 Note 回传。

后台导入复用 `createOrOpenExclusive({openTab:false})`，因此创建的 `Zotero/论文题名/Note` 与手工点击“新建笔记”完全同构。AI 精读写入 Note 后，仍可使用本插件的预览、回传和自动回传能力。

每次 `ensure_papers` 都会先确认个人文库中存在 `daily` 分类；若不存在则自动创建。新导入的论文直接归入该分类，已有条目缺少该分类时通过 PATCH 补齐，不会新建重复条目，也不会移除条目的其他分类。

## 开发

本项目直接交付可加载的 CommonJS `index.js`，无 npm 依赖、无需构建。运行文件位于仓库根目录。

发布包根层包含 `plugin.json`、`index.js`、`index.css`、`i18n/`、中英文 README、`icon.png`、`preview.png`、`LICENSE`、`package.json` 以及 `tests/` 测试套件。

### 自动化检查

使用 Node.js 22 或更高版本运行 `npm test` 检查生命周期与多窗口回归场景，或运行 `npm run check` 同时检查语法和测试。覆盖启动写入、无变化缓存、`onDataChanged`、后台导入、跨窗口绑定合并、源站级文档创建锁，以及引用交互（右键菜单、编号重排、快照兜底、撤销）。测试套件随发布包一同分发，便于从下载到的压缩包复现检查；插件运行时不会加载这些文件。

### 开发经验与复盘

[docs/development-lessons.zh_CN.md](docs/development-lessons.zh_CN.md) 记录 0.1.x–0.5.x 各轮迭代沉淀的工程经验：先用真实导出数据复现再改代码、外部 API 参数必须查文档核实、Zotero 增量同步的取舍、导出清洗层、渲染式预览与丢失格式提示、锁的进程内兜底，以及每轮收尾清单（升版本号、跑测试、重打包、同步思源重载、提交并推送 git）。

## 反馈

请通过 [GitHub Issues](https://github.com/bnoij/siyuan-plugin-zotero-notes/issues) 提交问题和建议，并附上思源与 Zotero 版本、复现步骤、预期结果和实际结果。请勿提交私人文库数据、API Key 或授权令牌。

## 参考资料

- [Zotero Local API](https://www.zotero.org/support/dev/web_api/v3/local_api)
- [SiYuan API](https://github.com/siyuan-note/siyuan/blob/master/API.md)
- [SiYuan Plugin Sample](https://github.com/siyuan-note/plugin-sample)

## 许可证

本项目采用 [GNU Affero General Public License v3.0](LICENSE) 发布。
