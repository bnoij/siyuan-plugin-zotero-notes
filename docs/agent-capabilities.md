# 智能体能力对照表（Zotero 笔记插件）

本文件列出插件向思源智能体暴露的全部能力：每项能力对应的原界面操作、参数、效果声明、写操作确认策略、验证方式与结果，并单列三类验证的边界与未暴露操作。

- 能力总数：**18**；可调用 action 合计：**111**（4 个独立能力 + 14 个按 action 分发的领域能力，共 107 个领域 action）。
- 验证宿主：思源笔记 3.9.0 桌面端，在隔离工作区副本中以隐藏窗口方式验证（不占用前台键鼠，不触碰真实 Zotero 文库数据）。
- 插件代码版本串：`0.6.9`（仅用于翻译服务请求头；`plugin.json` 版本号为 `0.8.0`）。
- 自动化测试：`npm run check` → **585 通过 / 0 失败**（其中 `tests/agent-capabilities.test.js` 26 项，另在 reading-state、dock-focus、recovery 补充 4 项）。
- 部署文件：`data/plugins/siyuan-plugin-zotero-notes/index.js`，SHA-256 `527FC95D78F4775656192EE5A5F7AB7EB15188F5371424C92342C16B618B97E2`，769,442 字节。

## 1. 接入约定

### 1.1 注册、宿主发现与效果声明

- 18 条能力全部在前端通过 `addAgentCapability` 注册（注册失败不影响插件启动）；能力 id 为 `plugin/frontend/siyuan-plugin-zotero-notes/<能力名>`。
- 能力的界面位置：**设置 → 人工智能 → 能力 → 设置**，分组标题为「前端 · 插件 · Zotero 笔记」。本次在真实思源中核对该分组下 18 条全部可见且处于启用状态（面板计数显示「已选择：61/61」，分组标题 + 18 条完整截图见 `agent-capability-list-zotero-full.png`）。
- 效果按真实写行为声明，采用「能力级 `effects` + 领域能力逐 action 的 `actionEffects`」：
  - 4 个核心能力（`ensure_papers`、`write_documents`、`refresh_library`、`translate_paper`）没有 `action` 参数：`effects = { localRead: true, localWrite: true }`，不提供 `actionEffects`。
  - 14 个领域能力全部提供 `actionEffects`，覆盖其全部 107 个 action：只读 action 为 `{ localRead: true }`，写数据 action 为 `{ localRead: true, localWrite: true }`；全部 action 均不声明 `dataEgress` / `externalCost`。需要如实说明：`zotero_import lookup` / `import_identifier` 与翻译类 action（`translate_paper`、`zotero_translation environment` / `submit`）会发起外部网络请求（Crossref / arXiv 元数据检索、PDF2zh Server 或 pdf2zh CLI 的翻译服务访问）；由于没有声明 `dataEgress`，宿主不会因这些外部网络请求弹出额外确认，是否确认仍只由 action 的 `localWrite` 声明决定（本轮未改代码，仅如实记录）。
  - 能力级 `effects.localWrite` 按是否包含写 action 设置：`zotero_workflow` 两个 action 均只读，故为 `{ localRead: true, localWrite: false }`；其余 13 个领域能力均含写 action，为 `{ localRead: true, localWrite: true }`。
- 宿主内核规则：插件浏览器能力只有显式声明只读时才免「确认执行」；写数据 action 声明 `localWrite` 后，宿主恢复确认闸门（智能体对话中显示「拒绝 / 确认执行 / 会话允许」，并展示「读取本地数据 / 将修改本地数据」与调用参数）。
- 为避免「名义只读、实际写数据」的偏差，只读路径已按真实行为收紧：
  - `zotero_reading get_state` / `refresh_state` 使用 `persist:false`，不写阅读状态缓存、不落盘；
  - 智能体 `zotero_ui open_dock` 以 `skipSyncProgress:true` 聚焦 Dock，不触发阅读进度同步写入；
  - 智能体 `zotero_ui open_reading_state_dialog` 以 `persist:false` 打开，不写缓存；
  - `zotero_paper inspect_binding` 不再顺带调用 `ensureRoot()` 创建根文档，只做检查并计算路径。

### 1.2 返回信封

每条能力成功时返回 `{ result, structuredContent }`，信封字段为：

```json
{ "ok": true, "status": "completed", "action": "<能力名>", "summary": "给人看的一句话", "data": {}, "next": "给智能体看的下一步提示" }
```

失败时返回 `{ error, structuredContent: { "ok": false, "status": "<code>", "code": "<code>", "action": "...", "error": "...", "next": "..." } }`，宿主侧 `isError=true`。常见 `status/code`：`completed`、`awaiting_confirmation`、`awaiting_user_action`、`invalid_args`、`not_found`、`ambiguous`、`unavailable`、`failed`、`conflict`。

等待用户确认或等待界面交互时 `ok=true`，`status` 为 `awaiting_confirmation` / `awaiting_user_action`，并在 `next` 说明下一步。

### 1.3 定位规则与破坏性确认

- 单条目能力接受 `itemKey`、`doi`、`title`、`docId` 任一，或回落到当前活动文档绑定、Dock 选中项。解析顺序：`itemKey` 精确匹配 → DOI 规范化匹配 → 标题精确/子串/词匹配 → `docId` 绑定 → 当前绑定文档 → Dock 选中项。
- 多个候选时返回 `code="ambiguous"` 与 `candidates` 列表，由智能体向用户澄清，不猜测。
- 批量参数 `items`（定位对象数组）或 `itemKeys`（字符串数组）：任一项失败整体报错并带下标，按 key 去重。`zotero_paper` 的 `open_home` / `open_note` / `refresh_metadata` 支持批量逐项执行，返回 `{ results, count, failed }`；单项失败记为 `ok:false` 并带 `code` / `error`，不中断其余项。
- 破坏性操作保留人工强二次确认，智能体调用时只打开插件的强二次确认对话框并返回 `awaiting_confirmation`，确认前绝不执行：
  - `zotero_item` 的 `delete`（含批量）：复用永久删除对话框（勾选确认项 + 逐字输入标题或确认短语）。
  - `write_documents` 的任意 `onConflict="overwrite"` 文档：打开强确认对话框（短语「覆盖写入」），确认前不写任何文档，取消则全部不执行。
  - `zotero_attachments` 的 `import` 遇到需覆盖的思源资源：打开强确认对话框（短语「覆盖导入」），确认前不上传、不删除已有资源。

### 1.4 写操作确认策略（逐条）

所有写 action 由宿主恢复「确认执行」闸门；除三个破坏性场景与回传写回外，其余写 action **不额外增加插件内确认**，理由逐条如下（均依赖宿主确认卡片展示将修改本地数据及参数，且操作可在界面复核或撤回、不造成不可恢复覆盖）：

| 能力 | 写 action | 宿主确认 | 插件内确认 | 说明 |
| --- | --- | --- | --- | --- |
| `ensure_papers` | 整个能力 | 有 | 无 | 创建/复用 Zotero 条目与论文文档，非覆盖删除；结果在界面可见 |
| `write_documents` | `report`（默认） | 有 | 无 | 新建文档或按冲突报告，不覆盖已有内容 |
| `write_documents` | `overwrite` | 有 | **有**（强确认，短语「覆盖写入」） | 覆盖既有文档前必须勾选 + 逐字输入，取消全部不执行 |
| `refresh_library` | 整个能力 | 有 | 无 | 只更新文库缓存，不写 Zotero/思源正文 |
| `translate_paper` | 整个能力 | 有 | 无 | 仅提交翻译任务，可用 cancel 取消，不覆盖原附件 |
| `zotero_library` | `export_statistics_csv` | 有 | 无 | 写统计 CSV 到插件存储目录，可重新导出 |
| `zotero_ui` | `open_paper_database`、`open_intake_dialog` | 有 | 无 | 打开动作本身即会写入，不是由用户在对话框内完成写入：`open_paper_database` 确保根文档并创建/同步论文数据库文档与属性视图（写文档与块属性）；`open_intake_dialog` 打开前先刷新文库缓存并写 `lastIntakeTime` 基线（只有存在候选时才弹出一键入库对话框，候选导入仍需用户在对话框内确认） |
| `zotero_paper` | `open_home`、`open_note`、`refresh_metadata`、`refresh_homepage`、`recover_binding`、`apply_default_tags`、`apply_default_tags_all` | 有 | 无 | 写思源首页/笔记页、绑定或 Zotero 标签；内容可在文档与界面复核 |
| `zotero_paper` | `sync_note` | 有 | **有**（回传预览 → 确认回传） | 复用界面回传预览对话框；确认前不写 Zotero，取消不写 |
| `zotero_paper` | `auto_sync_notes` | 有 | **有**（逐篇回传预览 → 确认回传） | 按顺序为每篇改动 Note 打开回传预览；取消当前篇或关闭对话框即停止后续 |
| `zotero_item` | `delete` | 有 | **有**（强确认，勾选 + 逐字输入标题/短语） | 永久删除前必须人工确认；取消后条目仍在（见 6.5 回读记录） |
| `zotero_item` | `import_annotations` | 有 | 无 | 把标注导入绑定笔记，只追加标注内容，可在文档中复核 |
| `zotero_item` | `update`、`move_to_library`、`remove_from_library` | 有 | 无 | 字段更新带 `expectedVersion`，412 冲突拒绝覆盖；移动/从文库移除不改 Zotero 原始数据或可恢复 |
| `zotero_attachments` | `import` | 有 | 仅覆盖时**有**（强确认，短语「覆盖导入」） | 新增导入不额外确认；覆盖既有思源资源前必须人工确认 |
| `zotero_related` | `add`、`remove`、`refresh`、`write_back` | 有 | 无 | 相关文献关联可再次移除/写回；`write_back` 受 `relatedWriteBack` 设置控制 |
| `zotero_reading` | `set_state`、`set_state_batch`、`sync_progress`、`sync_library_progress` | 有 | 无 | 阅读状态与进度可反复修改，非破坏性 |
| `zotero_citations` | `insert`、`set_form`、`edit`、`set_style`、`refresh_document`、`refresh_tree`、`sync_connected`、`undo` | 有 | 无 | 文档引用编辑在正文可见且可撤销/刷新，非不可恢复覆盖 |
| `zotero_export` | `document`、`citations` | 有 | 无 | 导出到下载文件，不改源文档 |
| `zotero_import` | `papers`、`import_identifier`、`import_pdf` | 有 | 无 | 新建 Zotero 条目，重复策略可选；删除需另行强确认 |
| `zotero_libraries` | `create`、`set_default`、`open_database`、`sync_item`、`sync_all`、`intake_candidates`、`intake` | 有 | 无 | 文献库/论文数据库管理、同步与入库，可在界面复核与管理 |
| `zotero_settings` | `update`、`complete_onboarding` | 有 | 无 | 设置更新走白名单校验并在宿主确认卡片展示 patch；`complete_onboarding` 只写完成标记 |
| `zotero_translation` | `submit`、`cancel`、`cancel_all` | 有 | 无 | 翻译队列提交/取消，可由用户取消任务 |
| `zotero_workflow` | 无（全部只读） | 无 | 无 | 能力级 `localWrite=false`，actionEffects 全部只读 |

只读 action（如 `zotero_library list_items/get_item/list_collections/statistics/check_connection/environment_check/binding_check`、`zotero_reading get_state/refresh_state`、`zotero_ui open_dock/open_zotero_link` 等）在 `actionEffects` 中只有 `{ localRead: true }`，宿主按内核规则免确认。

## 2. 三类验证的定义

| 分类 | 含义 | 本次覆盖 |
| --- | --- | --- |
| A · 智能体实机触发 | 在真实思源的智能体面板里用自然语言提问，由内置模型自行选择并调用插件能力 | 当前版本 2 轮自然语言：只读设置问题触发 `zotero_settings get`（1 次调用，`ok=true`，未出现宿主确认）；写请求触发宿主确认并点击拒绝（0 次能力调用、回读设置未变）（见 6.3 与 `agent-a-checks.json`） |
| B · 宿主调用路径 | 在真实思源渲染进程内按宿主同款步骤验证：能力注册表 lookup（`nR`）→ 策略检查（`KO`）→ `handler(args, app)` | 18 个能力、33 次调用全部走通，另补充新增/批量 action 宿主检查（见 6.4、6.5） |
| C · 需用户自己试 | 依赖真实 Zotero 10+ 本地 API、pdf2zh/8890 服务、本地 PDF 或必须在界面上点确认的操作 | 见 6.7 清单 |

自动化用例（`tests/agent-capabilities.test.js` 26 项，以及 `tests/reading-state.test.js`、`tests/dock-focus.test.js`、`tests/recovery.test.js` 的新增用例）在每次 `npm run check` 中执行，覆盖注册清单与 schema、actionEffects 逐条声明、定位解析、各能力成功与失败路径、回传预览确认、批量参数，以及三类破坏性操作「未确认不执行」与确认后执行。

## 3. 能力总表（18 项）

| # | 用户操作 | 能力名 | 参数（主要） | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| 1 | 确保 Zotero 条目与思源论文文档存在（一键入库 / 创建论文条目） | `ensure_papers` | `papers[]`（`title` 必填，可带 DOI/arXiv/URL/作者/标签）、`forceCreate?` | 自动化 ✅（参数校验 + 写入失败）；宿主 ✅ 返回结构化结果（隔离环境无 Zotero API，创建依赖环境）；真实创建需 C |
| 2 | 写入或覆盖 Markdown 研究文档 | `write_documents` | `documents[]`（`content` 必填，`docId` 或 `path`，`expectedHash?`，`onConflict?: report/overwrite`，`attrs?`） | 自动化 ✅（含 overwrite 未确认不写、确认后写）；宿主 ✅（`report` 新建成功）；overwrite 真实确认需 C |
| 3 | 刷新 Zotero 文库缓存 | `refresh_library` | `notify?` | 自动化 ✅（非法 notify + 刷新失败）；宿主 ✅ 返回当前缓存（42 篇，脱敏口径）；实时刷新成功需 C |
| 4 | 翻译单篇论文 PDF | `translate_paper` | 定位 + `mode`（`mono`/`dual`，必填） | 自动化 ✅（非法/缺 mode、不存在条目）；宿主 ✅（不存在条目返回 `not_found`）；成功翻译需 C |
| 5 | 文库查询、统计、连接与环境自检 | `zotero_library` | `action` + 查询/筛选/定位参数（8 个 action） | 自动化 ✅（含失败路径）；宿主 ✅ 7 个 action 调用（5 成功，2 个无 Zotero 报 Failed to fetch）；写 action `export_statistics_csv` 宿主确认待 C |
| 6 | 打开插件各界面入口与对话框、打开 Zotero 链接 | `zotero_ui` | `action` + 可选定位 / `items` / `itemKeys` / `name` / `href`（24 个 action） | 自动化 ✅ 全部 24 个 action + 失败路径；宿主 ✅ `open_dock` 成功；新增 `open_zotero_link` 宿主检查（stub `window.open`）返回 `awaiting_user_action`、未真实唤起 Zotero |
| 7 | 论文首页、笔记页、绑定与回传 | `zotero_paper` | `action` + 定位 / `items` / `itemKeys` / `recoveryAction?`（11 个 action） | 自动化 ✅（含批量、回传预览确认/取消）；宿主 ✅ `inspect_binding`、`preview_note_sync`、批量 2 篇成功；`sync_note`/`auto_sync_notes` 实机打开回传预览并等待确认；真实 Zotero 写回需 C |
| 8 | 条目预览删除、编辑、标注、打开 PDF | `zotero_item` | `action` + 定位 / `items` / `itemKeys` / `annotationKey?` / `fields?` / `expectedVersion?` / `library?`（11 个 action） | 自动化 ✅（含 delete 未确认不删、确认后才删在 item-edit-delete 用例验证）；宿主 ✅ `preview_delete` 成功、`delete` 对演示条目返回 `awaiting_confirmation` 并打开强确认框、取消后条目仍在；其余需 C |
| 9 | 附件列表、导入预检、导入思源、台账 | `zotero_attachments` | `action` + 定位 / `items` / `itemKeys`（4 个 action） | 自动化 ✅（含覆盖导入未确认不导入、确认后导入）；宿主 ✅ `list`、`preview_import`、`ledger` 成功；真实导入需 C |
| 10 | 相关文献查看与增删、刷新、写回 | `zotero_related` | `action` + 定位 / `items` / `itemKeys` / `target*` / `limit?`（5 个 action） | 自动化 ✅；宿主 ✅ `list` 成功（找到 3 篇，脱敏口径）；写回 Zotero 需 C |
| 11 | 阅读状态与进度读取/写入/同步 | `zotero_reading` | `action` + 定位 / `items` / `itemKeys` / `status?` / `progress?`（6 个 action） | 自动化 ✅（含 `persist:false` 不写缓存/不落盘）；宿主 ✅ `get_state` 成功；真实同步 Zotero 需 C |
| 12 | 文档引用插入、编辑、样式、刷新、定位、撤销、链接解析 | `zotero_citations` | `action` + `docId` / 定位 / `items` / `itemKeys` / `blockId?` / `form?` / `style?` / `newItemKeys?` / `href?` / `locator?`（11 个 action） | 自动化 ✅；宿主 ✅ `list_sites`、`link_info` 成功；编辑器内交互需 C |
| 13 | 导出文档或引用文献 | `zotero_export` | `action` + `format`（文档：`markdown`/`docx`/`latex`；引用：`gbt`/`apa`/`ieee`/`bibtex`/`biblatex`/`typst`/`latex`）+ `docId?` | 自动化 ✅；宿主 ✅ `document`（markdown）成功（返回演示文件名与内容长度）；`citations` 对无引用文档返回 `not_found`；docx/latex 需 C |
| 14 | 导入文献、标识符检索、PDF 元数据 | `zotero_import` | `action` + `source?` / `papers?` / `identifier?` / `path?` / `title?` / `duplicateAction?`（6 个 action） | 自动化 ✅；宿主 ✅ `parse_data` 成功；检索/入库/PDF 需 C |
| 15 | 文献库列表、创建、默认库、数据库同步、一键入库 | `zotero_libraries` | `action` + `name?` / `library?` / `keys?` / 定位 / `items` / `itemKeys`（8 个 action） | 自动化 ✅；宿主 ✅ `list` 成功（1 个文献库）；其余需 C |
| 16 | 读取与更新插件设置、完成使用引导 | `zotero_settings` | `action` + `patch?`（4 个 action） | 自动化 ✅；宿主 ✅ `get`、`list_options`、`complete_onboarding` 成功；`update` 由实机自然语言触发宿主确认并拒绝（0 次能力调用、回读设置未变，见 6.3 与 `agent-a-checks.json`）；真实更新需 C |
| 17 | 翻译环境、队列状态、提交与取消 | `zotero_translation` | `action` + 定位 / `items` / `itemKeys` / `mode?`（5 个 action） | 自动化 ✅；宿主 ✅ `status`、`environment` 成功；真实翻译队列需 C |
| 18 | 研究导入队列只读查看 | `zotero_workflow` | `action` + `directory?`（`pending`/`processing`/`completed`/`failed`）（2 个 action） | 自动化 ✅；宿主 ✅ `status` 成功；能力级只读（`localWrite=false`），队列由插件每 2 秒后台处理（未暴露执行入口） |

## 4. 逐项对照表

### 4.1 `ensure_papers`（核心）

- 用户操作：确保 Zotero 条目与思源论文文档存在（对应「一键入库 / 创建文献」；亦供外部研究队列的 `ensure_papers` 任务）。
- 参数：`papers`（1–50 项，`title` 必填，可选 `doi`、`arxiv_id`、`url`、`creators`、`tags`）；`forceCreate`（布尔，强制新建）。
- 效果：`effects = { localRead: true, localWrite: true }`，宿主确认有，插件内确认无。
- 验证方式与结果：
  - 自动化：`tests/agent-capabilities.test.js` 覆盖成功调用（校验 `forceCreate` 透传）、缺 `papers`、空数组、非数组、超过 50 项、`null` 项、缺 `title`、空白 `title`、非法 `forceCreate` 类型，以及 `ensurePapers` 抛错时返回 `failed`。
  - 宿主调用路径（B）：已调用并返回结构化信封（`ok=true`）；隔离环境无 Zotero 本地 API，条目创建依赖环境，真实创建归 C。
  - 智能体实机（A）：未单独自然语言触发。
  - 需用户自己试（C）：在运行 Zotero 10+ 的环境中自然语言触发真正创建/复用条目与论文文档。

### 4.2 `write_documents`（核心）

- 用户操作：写入 Markdown 研究文档（对应文档写入/回传类流程）。
- 参数：`documents`（1–50 项）：`content` 必填；`docId` 或 `path` 至少一个（`path` 以 `/` 开头且不含 `..` 或反斜杠）；`expectedHash?`；`onConflict?`（`report` 默认 / `overwrite`）；`attrs?`（仅 `custom-research-*`）。
- 效果：`effects = { localRead: true, localWrite: true }`，宿主确认有；插件内确认仅 `overwrite` 强确认（短语「覆盖写入」）。
- 验证方式与结果：
  - 自动化：`report` 写入、冲突保护、非法参数、缺参数均断言；`onConflict="overwrite"` 断言先返回 `awaiting_confirmation`、不调用写入，勾选 + 逐字输入「覆盖写入」后才执行（`tests/agent-capabilities.test.js`，`tests/stage3-review-fixes.test.js` 同步更新）。
  - 宿主调用路径（B）：`report` 新建文档成功（返回写入结果）；`overwrite` 强确认由自动化与 6.5 同类对话框验证覆盖。
  - 智能体实机（A）：未触发覆盖写入。
  - 需用户自己试（C）：在真实文档上通过强确认对话框确认覆盖写入。

### 4.3 `refresh_library`（核心）

- 用户操作：刷新 Zotero 文库缓存（顶栏/面板刷新、定时同步）。
- 参数：`notify?`（布尔，是否弹通知）。
- 效果：`effects = { localRead: true, localWrite: true }`，宿主确认有，插件内确认无。
- 验证方式与结果：自动化覆盖成功、非法 `notify` 与 `refreshLibrary` 抛错；宿主调用路径（B）已调用并返回当前缓存（42 篇，脱敏口径；隔离环境无 Zotero 时刷新错误在插件内被捕获，仍返回已有缓存）；实时刷新成功需 C。

### 4.4 `translate_paper`（核心）

- 用户操作：把单篇论文 PDF 翻译为独立译稿附件（条目菜单/Dock「翻译」）。
- 参数：定位（`itemKey`/`doi`/`title`/`docId` 或当前绑定文档、Dock 选中项）；`mode` 必填（`mono` / `dual`）。
- 效果：`effects = { localRead: true, localWrite: true }`，宿主确认有，插件内确认无（可用 `zotero_translation cancel` 取消）。会发起外部网络请求（PDF2zh Server 或 pdf2zh CLI 的翻译服务访问），但未声明 `dataEgress`，宿主不因此弹额外确认。
- 验证方式与结果：自动化覆盖非法 `mode`、缺 `mode`、不存在条目；宿主调用路径（B）对不存在条目返回 `not_found`（不进入翻译队列）；成功翻译需本机 pdf2zh CLI 或本机 8890 PDF2zh Server 与密钥变量，归 C。

### 4.5 `zotero_library`（8 个 action）

用户操作：文库列表检索/筛选/分页、条目详情、分类、统计、连接测试、环境自检、绑定自检、导出统计 CSV。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `list_items` | Dock 列表、搜索、状态/分类筛选、分页 | `query?`、`status?`（`all`/`unset`/`unread`/`reading`/`read`/`shelved`）、`limit?`（1–200）、`offset?`、`collectionKey?` | 只读 | 自动化 ✅；宿主 ✅ 成功（返回 42 篇中的前 2 篇，脱敏口径）；旧版实机自然语言触发已由当前版本 2 轮结论取代（见 6.3 说明） |
| `get_item` | 查看条目详情（元数据、绑定、附件、阅读状态） | 定位 | 只读 | 自动化 ✅；宿主 ✅ 成功（条目标题为脱敏演示标题） |
| `list_collections` | 分类列表 | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（3 个分类，脱敏口径） |
| `statistics` | 阅读统计面板 | 无 | 只读 | 自动化 ✅（成功与抛错）；宿主 ⚠ 无 Zotero API 时返回 `failed`（Failed to fetch）；有 Zotero 时成功路径需 C |
| `export_statistics_csv` | 导出统计 CSV 到思源数据目录 | 无 | 写（localWrite） | 自动化 ✅（导出成功 + 失败路径）；宿主未单独调用（写文件，宿主确认由写 action 声明覆盖） |
| `check_connection` | 设置页「测试连接」 | 无 | 只读 | 自动化 ✅（成功/缺版本/请求失败）；宿主 ⚠ 无 Zotero 时 Failed to fetch；成功路径需 C |
| `environment_check` | 环境检查对话框 | 无 | 只读 | 自动化 ✅（成功 + 抛错）；宿主 ✅ 成功（隔离环境发现 2 项异常） |
| `binding_check` | 绑定问题检查 | 无 | 只读 | 自动化 ✅（无问题 + 有问题计数 + 抛错）；宿主 ✅ 成功（未发现失效绑定） |

### 4.6 `zotero_ui`（24 个 action）

用户操作：打开插件的界面入口或对话框、在 Zotero 中打开任意 Zotero 链接，让人工完成交互。除表内标出的参数外，还接受可选定位 / `items` / `itemKeys` / `name`。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `open_dock` | 打开/聚焦 Zotero 笔记 Dock（`skipSyncProgress:true`，不触发进度同步） | 无 | 只读 | 自动化 ✅（断言传入 `skipSyncProgress:true`）；宿主 ✅ 成功并打开面板 |
| `open_resource_page` | 打开资源页（条目/附件/笔记三栏，可批量操作） | 无 | 只读 | 自动化 ✅；宿主未单独调 |
| `open_settings` | 打开插件设置 | 无 | 只读 | 自动化 ✅（含宿主方法缺失时 `unavailable`） |
| `open_environment_check` | 打开环境检查对话框 | 无 | 只读 | 自动化 ✅ |
| `open_onboarding` | 打开引导流程 | 无 | 只读 | 自动化 ✅ |
| `open_secrets` | 打开密钥与变量设置页（由用户自己填） | 无 | 只读 | 自动化 ✅ |
| `open_binding_issues` | 打开绑定问题对话框 | 无 | 只读 | 自动化 ✅（含抛错） |
| `open_note_picker` | 打开笔记选择器 | 无 | 只读 | 自动化 ✅ |
| `open_citation_selector` | 打开引用选择器 | 可选定位 | 只读 | 自动化 ✅ |
| `open_citation_style_dialog` | 打开引文样式对话框 | 无 | 只读 | 自动化 ✅ |
| `open_export_dialog` | 打开导出对话框 | 无 | 只读 | 自动化 ✅ |
| `open_import_dialog` | 打开导入对话框 | 无 | 只读 | 自动化 ✅ |
| `open_advanced_import_dialog` | 打开高级导入对话框 | 无 | 只读 | 自动化 ✅ |
| `open_item_edit_dialog` | 打开条目编辑对话框 | 定位 | 只读 | 自动化 ✅（成功 + 目标不存在 `not_found`） |
| `open_related_dialog` | 打开相关文献对话框 | 定位 | 只读 | 自动化 ✅（成功 + 目标不存在 `not_found`） |
| `open_reading_state_dialog` | 打开阅读状态对话框（`persist:false`，不写缓存） | 定位 / `items` | 只读 | 自动化 ✅（返回 `itemKeys`，断言 `persist:false`） |
| `open_translation_dialog` | 打开翻译对话框 | 定位 | 只读 | 自动化 ✅ |
| `open_move_library_dialog` | 打开移动文献库对话框 | 定位 | 只读 | 自动化 ✅（无绑定条目 `not_found`） |
| `open_library_manager` | 打开文献库管理 | 无 | 只读 | 自动化 ✅ |
| `open_statistics_dialog` | 打开统计面板 | 无 | 只读 | 自动化 ✅ |
| `open_paper_database` | 打开/创建论文数据库并同步数据库行 | `name?` | 写（localWrite） | 自动化 ✅；宿主未单独调（宿主确认由写 action 声明覆盖）；打开本身即写入：确保根文档、缺库时创建数据库文档与属性视图、同步已绑定论文并写块属性 |
| `open_annotation_picker` | 打开标注选择器 | 定位（条目需有标注） | 只读 | 自动化 ✅（有标注成功 / 无标注 `not_found`） |
| `open_intake_dialog` | 刷新文库并打开一键入库对话框 | 无 | 写（localWrite） | 自动化 ✅（返回候选数量摘要）；宿主未单独调；打开本身即写入：刷新文库缓存并写 `lastIntakeTime` 基线，仅当有候选时才弹出对话框，候选导入需用户在对话框内确认 |
| `open_zotero_link` | 在 Zotero 中打开该链接（右键 Zotero 链接入口） | `href`（必填，必须 `zotero://` 开头） | 只读 | 自动化 ✅（成功返回 `awaiting_user_action`，缺参/非 zotero scheme `invalid_args`，打开失败/抛错 `failed`）；宿主检查 ✅（stub `window.open` 捕获，`allowed=true`、`ok=true`、`opened=true`、`openCalled=1`、未真实唤起 Zotero，结果见 `new-coverage-host-checks.json`） |

说明：自动化用例用 mock 宿主方法逐项断言 24 个 action 均被分发并调用对应入口，同时覆盖非法 action / 缺参 / 目标不存在 / 宿主方法缺失；真实隐藏窗口中的界面渲染与人工点击归为需用户自己试（C）。

### 4.7 `zotero_paper`（11 个 action）

用户操作：论文首页与笔记页的打开、元数据刷新、绑定巡检/恢复、回传预览与同步、默认标签。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `open_home` | 打开论文首页 | 定位 / `items` / `itemKeys` | 写 | 自动化 ✅（单篇 + 批量）；宿主 ✅ 批量 2 篇成功（`count=2, failed=0`） |
| `open_note` | 打开论文 Note | 定位 / `items` / `itemKeys` | 写 | 自动化 ✅（单篇 + 批量）；宿主未单独调 |
| `refresh_metadata` | 从 Zotero 刷新条目元数据并更新首页 | 定位 / `items` / `itemKeys` | 写 | 自动化 ✅（批量含单项失败 `ok:false, code:not_found`）；宿主 ✅ 批量 2 篇成功（`count=2, failed=0`）；真实 Zotero 刷新需 C |
| `refresh_homepage` | 刷新论文首页受管区 | 定位 | 写 | 自动化 ✅；宿主未单独调；真实刷新需 C |
| `inspect_binding` | 检查绑定完整性（不创建根文档） | 定位 | 只读 | 自动化 ✅；宿主 ✅ 成功（绑定文档完整）；`tests/recovery.test.js` 断言缺 `parentPath` 时不调用 `ensureRoot` |
| `recover_binding` | 恢复绑定（`recoveryAction`：`rebuild-note`/`rebind-note`/`rebuild-paper`/`rebind-paper`） | 定位 + `recoveryAction` | 写 | 自动化 ✅；真实恢复需 C |
| `preview_note_sync` | 回传预览 | 定位 | 只读 | 自动化 ✅；宿主 ✅ 成功（生成预览，摘要为演示标题） |
| `sync_note` | 打开回传预览并确认后写回 Zotero Note | 定位 | 写 | 自动化 ✅（未确认不写、取消不写、确认后才写、预览失败 `failed`）；宿主 ✅ 返回 `status=awaiting_confirmation`、`data.confirmationMode=note-sync-preview`，界面出现「回传预览 / 取消 / 确认回传」，点取消后对话框关闭且未写入（见 6.5）；真实写回需 C |
| `auto_sync_notes` | 逐篇打开回传预览并确认写回待同步 Note | 无 / `items` | 写 | 自动化 ✅（逐篇顺序确认、取消当前篇不写且不继续、无改动返回「没有需要回传」、离线 `failed`）；宿主 ✅（只读 mock Zotero）返回 `awaiting_confirmation` 并打开首篇预览，点取消后关闭，mock 仅收到 GET 请求（见 6.5）；真实写回需 C |
| `apply_default_tags` | 给单篇论文应用默认标签 | 定位 | 写 | 自动化 ✅；宿主确认由写 action 声明覆盖；写 Zotero 需 C |
| `apply_default_tags_all` | 给全部论文应用默认标签 | 无 | 写 | 自动化 ✅（返回应用数量）；宿主确认由写 action 声明覆盖；写 Zotero 需 C |

### 4.8 `zotero_item`（11 个 action）

用户操作：条目删除（预览/打开确认框）、PDF 与标注、打开到 Zotero、编辑条目、移动文献库、从文献库移除。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `preview_delete` | 预览将永久删除的条目与连带附件/子条目 | 定位 / `items` / `itemKeys` | 只读 | 自动化 ✅；宿主 ✅ 成功（待删除预览：1 条） |
| `delete` | 打开永久删除强确认对话框（不直接删除） | 定位 / `items` / `itemKeys` | 写 | 自动化 ✅（智能体用例断言打开对话框且未调用删除；`item-edit-delete` 断言勾选+逐字输入标题后才删除、取消不删）；宿主 ✅ 返回 `awaiting_confirmation` 并打开强确认框，取消后条目仍在（见 6.5 与 `delete-cancel-readback.json`）；真实确认删除需 C |
| `open_pdf` | 在 Zotero 打开 PDF | 定位 | 只读 | 自动化 ✅（成功 + 打开被取消返回 `not_found`）；需真实 Zotero（C） |
| `list_annotations` | 列出条目 PDF 标注 | 定位 | 只读 | 自动化 ✅；宿主 ⚠ 无 Zotero 时 Failed to fetch |
| `open_annotation` | 打开指定标注 | 定位 + `annotationKey` | 只读 | 自动化 ✅（缺 `annotationKey`/不存在标注的失败路径）；需真实 Zotero（C） |
| `import_annotations` | 把标注导入思源笔记 | 定位 | 写 | 自动化 ✅（未绑定 `not_found`、成功返回导入数量与块 ID）；真实附件读取需 C |
| `open_in_zotero` | 在 Zotero 中选中条目 | 定位 | 只读 | 自动化 ✅；需真实 Zotero（C） |
| `get_edit_fields` | 读取可编辑字段供编辑对话框 | 定位 | 只读 | 自动化 ✅；宿主 ⚠ 无 Zotero 时 Failed to fetch |
| `update` | 更新条目字段（带版本前提） | 定位 + `fields` + `expectedVersion?` | 写 | 自动化 ✅（字段白名单、无改动不提交、版本冲突 `conflict`、412 冲突）；真实写入需 C |
| `move_to_library` | 移动到其他文献库 | 定位 + `library` | 写 | 自动化 ✅（目标库不存在 `invalid_args`）；真实写入需 C |
| `remove_from_library` | 从当前文献库移除（不改 Zotero 数据） | 定位 + `library?` | 写 | 自动化 ✅（移除失败 `not_found`）；真实操作需 C |

### 4.9 `zotero_attachments`（4 个 action）

用户操作：附件列表、导入预检、导入思源资源、附件台账。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `list` | 列出条目文件附件 | 定位 | 只读 | 自动化 ✅（含目标不存在）；宿主 ✅ 成功（1 个文件附件） |
| `preview_import` | 预检附件导入计划（新增/覆盖/未变化） | 定位 / `items` / `itemKeys` | 只读 | 自动化 ✅；宿主 ✅ 成功（新增 1，覆盖 0，未变化 0） |
| `import` | 导入附件到思源资源并记台账；覆盖前强确认 | 定位 / `items` / `itemKeys` | 写 | 自动化 ✅（覆盖计划先禁用确认按钮 → 勾选+输入「覆盖导入」启用 → 点击后才导入；预览失败 `not_found`）；真实导入需 Zotero 附件可读（C） |
| `ledger` | 查看附件导入台账 | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（台账为空） |

### 4.10 `zotero_related`（5 个 action）

用户操作：相关文献列表、添加/移除关联、刷新、回写 Zotero。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `list` | 列出相关文献候选 | 定位 + `limit?` | 只读 | 自动化 ✅；宿主 ✅ 成功（找到 3 篇，脱敏口径） |
| `add` | 手动添加关联 | 定位 + `target` / `targetItemKey` / `targetDoi` / `targetTitle` | 写 | 自动化 ✅ |
| `remove` | 移除手动关联 | 定位 + 目标 | 写 | 自动化 ✅ |
| `refresh` | 重建两侧相关文献区 | 定位 | 写 | 自动化 ✅ |
| `write_back` | 写回 Zotero `related` | 定位 | 写 | 自动化 ✅（受 `relatedWriteBack` 设置控制：关闭时拒绝写回）；真实写入需 C |

### 4.11 `zotero_reading`（6 个 action）

用户操作：阅读状态与进度读取、设置、批量设置、刷新、同步进度。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `get_state` | 读取阅读状态与进度（`persist:false`，不写缓存/不落盘） | 定位 | 只读 | 自动化 ✅；宿主 ✅ 成功（阅读状态：未设置）；`tests/reading-state.test.js` 断言不写缓存、不调用保存 |
| `set_state` | 设置阅读状态/进度 | 定位 + `status?`（`unread`/`reading`/`read`/`shelved`）+ `progress?` | 写 | 自动化 ✅；写 Zotero/本地需 C |
| `set_state_batch` | 批量设置阅读状态 | `items` / `itemKeys` + `status?` + `progress?` | 写 | 自动化 ✅；真实写入需 C |
| `refresh_state` | 从 Zotero 最近阅读刷新状态（`persist:false`） | 定位 / `items` / `itemKeys` | 只读 | 自动化 ✅（含不落盘断言）；宿主 ⚠ 依赖 Zotero（C） |
| `sync_progress` | 同步单篇阅读进度到论文首页/属性 | 定位 | 写 | 自动化 ✅；真实同步需 C |
| `sync_library_progress` | 同步整个文库阅读进度 | 无 | 写 | 自动化 ✅；真实同步需 C |

### 4.12 `zotero_citations`（11 个 action）

用户操作：在文档中插入/编辑 Zotero 引用、设置引用形式/样式、刷新与同步引用、定位到条目、撤销最近引用、解析引用链接。

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `insert` | 在活动文档光标处插入引用 | 定位 / `items` / `itemKeys` + `docId?` + `locator?` | 写 | 自动化 ✅（成功插入并返回引用链接）；编辑器实机交互需 C |
| `list_sites` | 列出文档中的引用位置 | `docId?` | 只读 | 自动化 ✅；宿主 ✅ 成功（文档中没有 Zotero 引用） |
| `set_form` | 设置引用形式 | `form`（`numeric`/`author-date`/`narrative`）+ `docId?` + `blockId?` | 写 | 自动化 ✅ |
| `edit` | 编辑某处引用（替换条目列表） | `docId?` + `blockId` + `newItemKeys` / 定位 | 写 | 自动化 ✅ |
| `set_style` | 设置引用样式 | `style`（`ieee`/`apa`/`china-national-standard-gb-t-7714-2015-numeric`/`china-national-standard-gb-t-7714-2015-author-date`/`chicago-author-date`/`modern-language-association`/`nature`/`science`/`acm`/`elsevier-with-harvard`/`turabian`） | 写 | 自动化 ✅ |
| `refresh_document` | 刷新当前文档引用与文末条目 | `docId?` | 写 | 自动化 ✅ |
| `refresh_tree` | 刷新文档树内全部引用 | 无 | 写 | 自动化 ✅ |
| `sync_connected` | 同步已连接条目引用 | `docId?` | 写 | 自动化 ✅ |
| `locate` | 定位到文末对应条目/引用 | 定位 / `docId?` | 只读 | 自动化 ✅ |
| `undo` | 撤销最近一次引用插入 | `docId?` | 写 | 自动化 ✅（返回撤销结果与剩余数量） |
| `link_info` | 解析引用链接并返回信息 | `href`（必填） | 只读 | 自动化 ✅；宿主 ✅ 成功（传入引用链接后返回链接类型） |

### 4.13 `zotero_export`（2 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `document` | 导出文档为 Markdown / Word / LaTeX | `format`（`markdown`/`docx`/`latex`）+ `docId?`（缺省取当前文档） | 写（生成下载文件） | 自动化 ✅；宿主 ✅ markdown 导出成功（返回演示文件名与内容长度；验证时拦截浏览器下载避免写入本机下载目录）；docx/latex 依赖思源 Pandoc（C） |
| `citations` | 导出文档引用的参考文献（GB/T、APA、IEEE、BibTeX、BibLaTeX、Typst、LaTeX） | `format`（`gbt`/`apa`/`ieee`/`bibtex`/`biblatex`/`typst`/`latex`）+ `docId?` | 写（生成下载文件） | 自动化 ✅；宿主 ✅ 无引用文档返回 `not_found`（符合预期）；有引用文档导出需 C |

### 4.14 `zotero_import`（6 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `parse_data` | 解析 CSL-JSON 或 BibTeX 文本 | `source`（必填） | 只读 | 自动化 ✅；宿主 ✅ 成功（解析到 1 篇） |
| `papers` | 将 CSL 文献对象导入 Zotero | `source?` 或 `papers?` + `duplicateAction?`（`skip`/`merge`/`create`） | 写 | 自动化 ✅；真实写 Zotero 需 C |
| `lookup` | 按 DOI/arXiv/ISBN/PMID/PMCID/URL 检索元数据 | `identifier`（必填） | 只读 | 自动化 ✅（mock 网络）；真实网络检索需 C；会发起外部网络请求，未声明 `dataEgress`，宿主不因此弹确认 |
| `import_identifier` | 按标识符检索并导入 | `identifier`（必填）+ `title?` + `duplicateAction?` | 写 | 自动化 ✅；真实写 Zotero 需 C；检索阶段会发起外部网络请求，未声明 `dataEgress`，宿主仅按写 action 弹确认 |
| `extract_pdf` | 从本地 PDF 提取元数据 | `path`（必填，最大 64 MiB） | 只读 | 自动化 ✅；真实本地 PDF 需 C |
| `import_pdf` | 提取并导入 PDF | `path`（必填）+ `title?` + `duplicateAction?` | 写 | 自动化 ✅；真实写 Zotero 需 C |

### 4.15 `zotero_libraries`（8 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `list` | 列出文献库与默认库 | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（共 1 个文献库，默认：文献数据库） |
| `create` | 创建文献库 | `name` | 写 | 自动化 ✅；真实创建需 C |
| `set_default` | 设置默认文献库 | `library` | 写 | 自动化 ✅ |
| `open_database` | 打开/创建论文数据库 | `name?` | 写 | 自动化 ✅ |
| `sync_item` | 同步单篇论文数据库 | 定位 | 写 | 自动化 ✅；真实同步需 C |
| `sync_all` | 同步全部论文数据库 | `keys?` | 写 | 自动化 ✅（返回 synced 与 errors）；真实同步需 C |
| `intake_candidates` | 查找一键入库候选 | 无 | 写 | 自动化 ✅ |
| `intake` | 一键入库选中候选 | `items` / `itemKeys` | 写 | 自动化 ✅；真实写 Zotero 需 C |

### 4.16 `zotero_settings`（4 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `get` | 读取当前设置（不返回密钥值） | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功；实机自然语言只读调用（1 次，免确认，见 6.3 与 `agent-a-checks.json`） |
| `list_options` | 列出可选值（笔记本、样式等） | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（6 组设置，1 个可用笔记本）；实机自然语言未单独调用（只读 action 免确认） |
| `update` | 更新设置（白名单字段校验） | `patch`（对象，字段类型/范围/枚举/URL/环境变量名校验；不接受密钥值） | 写 | 自动化 ✅（非法字段拒绝、更新后迁移绑定/应用默认标签/重启队列）；实机自然语言写请求触发宿主确认按钮，点击拒绝后 0 次能力调用、回读设置未变（见 6.3 与 `agent-a-checks.json`）；成功更新需 C |
| `complete_onboarding` | 把使用引导标记为已完成 | 无 | 写 | 自动化 ✅（写 `onboardingCompleted=true`，保存失败返回 `failed`）；宿主检查 ✅（`allowed=true`、`ok=true`、`status=completed`，结果见 `new-coverage-host-checks.json`） |

### 4.17 `zotero_translation`（5 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `environment` | 翻译环境检查（后端、健康、密钥变量可用性，不回显值） | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（隔离环境 1 项问题：pdf2zh 可执行文件不可用）；服务模式下会请求本机 PDF2zh Server 健康检查，未声明 `dataEgress`，宿主不因此弹确认 |
| `status` | 查看翻译任务状态 | 无 / 定位 / `items` / `itemKeys` | 只读 | 自动化 ✅；宿主 ✅ 成功（当前没有翻译任务） |
| `submit` | 提交翻译任务（不阻塞） | 定位 / `items` / `itemKeys` + `mode` | 写 | 自动化 ✅；真实队列执行需 C；会发起外部网络请求（PDF2zh Server / pdf2zh CLI），未声明 `dataEgress`，宿主仅按写 action 弹确认 |
| `cancel` | 取消单个翻译任务 | 定位 | 写 | 自动化 ✅；真实任务需 C |
| `cancel_all` | 取消全部进行中/排队任务 | 无 | 写 | 自动化 ✅；真实任务需 C |

### 4.18 `zotero_workflow`（2 个 action）

| action | 对应用户操作 | 关键参数 | 效果 | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| `status` | 查看研究导入队列各目录数量 | 无 | 只读 | 自动化 ✅；宿主 ✅ 成功（待处理/处理中/已完成/失败均为 0） |
| `list_jobs` | 列出某目录任务（脱敏） | `directory`（`pending`/`processing`/`completed`/`failed`） | 只读 | 自动化 ✅；宿主未单独调（只读） |

能力级 `effects` 为 `{ localRead: true, localWrite: false }`，两个 action 的 `actionEffects` 均只读。

## 5. 未暴露 / 无法参数化的操作及原因

1. **强确认对话框与回传预览的最终确认动作**：删除条目、覆盖写入、覆盖导入的确认（勾选 + 逐字输入短语 + 点击确认）以及回传预览的「确认回传」不暴露给智能体；智能体只得到 `awaiting_confirmation`，由用户在界面完成确认。原因：保留人工最后一步，智能体不可绕过。
2. **研究导入队列的执行入口（`process_next` 类动作）**：不暴露。外部任务通过插件私有 `jobs/pending/` 提交，插件每 2 秒自动领取并写入 `completed/` 或 `failed/`；若把执行入口暴露给智能体，队列里的 `write_documents` 覆盖写入可以绕过强确认。因此只提供只读的 `zotero_workflow status` / `list_jobs`。
3. **纯界面交互**：拖拽排序、菜单展开、快捷键、树展开/折叠、窗口与 Dock 位置调整等没有单独能力；由现有 UI 完成，`zotero_ui` 只负责打开对应入口或对话框。
4. **密钥与变量填写**：`open_secrets` 只打开密钥设置页，由用户本人填写；插件不提供写入密钥值或读取密钥明文的能力；设置更新也只接受变量名。
5. **Zotero 侧写授权**：首次回写 Zotero 时 Zotero 弹出的授权确认由用户在 Zotero 中点击，不代填、不绕过。
6. **外部任务文件的创建/删除**：Kimi Work 队列目录的读取是只读的，不暴露创建或删除任务文件。
7. **内部维护操作**：缓存重建、渲染刷新、附件索引重建、导出文件下载等内部步骤不作为独立能力（并入对应能力）。

## 6. 验证记录

### 6.1 自动化测试

- 命令：`npm run check`（`node --check index.js` + `node --test "tests/**/*.test.js"`）。
- 结果：**585 通过 / 0 失败**；其中 `tests/agent-capabilities.test.js` 26 项，新增覆盖另含 `tests/reading-state.test.js`（`persist:false` 不写缓存/不落盘 2 项）、`tests/dock-focus.test.js`（`skipSyncProgress` 跳过进度同步 1 项）、`tests/recovery.test.js`（`inspectBindingDocuments` 缺 `parentPath` 不创建根文档 1 项）。
- `agent-capabilities.test.js` 覆盖内容：18 条注册清单与 schema；`effects` / `actionEffects` 逐 action 真实写行为（action 总数 111、写 action 集合断言）；定位解析（key/DOI/标题/docId/歧义返回 candidates/不存在/非法参数）；`zotero_library` 成功与失败路径；`zotero_ui` 全部 24 个 action（含 `open_zotero_link` 失败路径）；`zotero_paper` 首页/笔记/元数据/绑定/同步/标签、批量参数、`sync_note` 与 `auto_sync_notes` 回传预览确认/取消；`zotero_item` 编辑/标注/移动/删除未确认不删；`zotero_attachments` 覆盖导入确认；`zotero_related`、`zotero_reading`、`zotero_citations`、`zotero_export`、`zotero_import`、`zotero_libraries`、`zotero_settings`（含 `complete_onboarding` 成功/失败）、`zotero_translation`、`zotero_workflow` 的成功与错误路径；`write_documents` overwrite 强确认、`translate_paper` 参数校验、`ensure_papers` 参数与写入失败、`refresh_library` 与 `zotero_library` 失败路径。

### 6.2 能力清单可见可启用（真实思源）

- 在隔离工作区的思源 3.9.0 桌面端打开 **设置 → 人工智能 → 能力 → 设置**，通过 DOM 核对：分组标题「前端 · 插件 · Zotero 笔记」存在，分组下 18 条能力全部匹配、全部开关为启用（`matched=18`、`allChecked=true`、`missing=[]`、`unchecked=[]`），面板计数「已选择：61/61」。
- 完整证据截图：`agent-capability-list-zotero-full.png`（1050×1764，高视口并裁剪到对话框，含分组标题「前端 · 插件 · Zotero 笔记 18」与 18 条全部开关；背景真实工作区已裁掉，未含真实文库内容）。
- 辅助旧截图：`agent-capability-list.png`、`agent-capability-list-zotero.png`、`agent-capability-list-zotero-2.png` 已脱敏（遮盖周边工作区与文库界面，仅保留能力对话框），继续保留作补充参考。

### 6.3 智能体自然语言实机触发（A 类，当前版本）

在真实思源的智能体面板（右侧 dock，模型 MiniMax-M3.1-Flash）发送自然语言，并通过包装能力表项的 handler 记录实际工具调用与确认状态：

1. **只读请求（免确认）**：「请读取 Zotero 笔记插件设置里的根文档名和引文样式，只读取，不要修改任何设置。」
   - 工具调用：`zotero_settings get`（monitor 记录 1 次调用，`ok=true`、`status=completed`）。
   - 过程中**未出现**宿主「确认执行」弹窗（等待期间确认按钮为空）；智能体直接回答根文档名 `Zotero`、引文样式 `ieee`。
2. **写请求（宿主确认闸门恢复）**：「请把 Zotero 笔记插件的根文档名（rootName）改为 ZoteroVerify，只修改这一项设置。」
   - 宿主弹出确认按钮「拒绝 / 确认执行 / 会话允许」，工具卡显示「读取本地数据」「将修改本地数据」与参数 `patch {"rootName":"ZoteroVerify"}`；证据截图 `agent-write-confirm.png`（400×659，仅含确认卡片与通用界面，无真实文库数据）。
   - 点击「拒绝」后：确认按钮消失，本次未产生能力调用（`calls=0`）；重新读取设置回读 `{ ok: true, status: "completed", rootName: "Zotero", citationStyle: "ieee" }`，`rootName` 未写入。
- 机器回读：上述 2 轮当前版本在隔离思源（隐藏窗口 + `.vs` 工作区副本，部署哈希 `527FC95D…` 与 6.6 一致）中重跑，逐项回读落盘到 `agent-a-checks.json`（已脱敏：只保留能力名、参数、状态、布尔断言与设置值，不落盘真实笔记本 ID 与回答原文），作为「只读请求不弹确认、写请求拒绝后 0 次调用且设置未变」两项的机器回执。
- 说明：早期版本 3 轮对话截图 `agent-chat-evidence.png` 已脱敏（真实标题、条目键、文库数量与分类名替换为演示数据，聊天区替换为演示回答），仅保留作智能体面板布局参考，不再作为当前版本 A 类结论的依据；当前版本 A 类结论以上述 2 轮为准。

### 6.4 宿主调用路径逐条验证（B 类）

方法：在隔离思源渲染进程中取得宿主能力注册模块，对 18 条能力逐条执行宿主同款调用流程——按 id + generation 查找（`nR`）→ 策略检查（`KO`，全部 `allow`）→ 调用 `handler(args, app)`；记录 33 次调用结果（最终部署版本复测，结果保存于已脱敏的 `host-call-results-final.json`）。全部 18 条 `lookupMatched=true`、`policyAllowed=true`、`handlerPresent=true`、无异常抛出。

下表数量与标题为脱敏后的演示口径（真实标题、条目键、分类数、笔记本文档 ID 已替换）：

| 能力 | 调用数 | 成功 | 结构类失败/环境依赖 | 结论 |
| --- | --- | --- | --- | --- |
| `ensure_papers` | 1 | 1 | 0 | 返回处理结果；隔离环境无 Zotero API，实际创建受环境限制 |
| `write_documents` | 1 | 1 | 0 | `report` 写入隔离副本文档成功 |
| `refresh_library` | 1 | 1 | 0 | 返回当前缓存 42 篇（演示口径；实时刷新需 Zotero） |
| `translate_paper` | 1 | 0 | 1（`not_found`，故意用不存在条目） | 参数校验符合预期；成功翻译需 pdf2zh/8890 环境 |
| `zotero_library` | 7 | 5 | 2（`statistics`、`check_connection` 无 Zotero 报 Failed to fetch） | `list_items`（42 篇返回 2 篇）、`get_item`、`list_collections`（3 个）、`environment_check`、`binding_check` 成功 |
| `zotero_ui` | 1 | 1 | 0 | `open_dock` 成功并打开面板 |
| `zotero_paper` | 2 | 2 | 0 | `inspect_binding`、`preview_note_sync` 成功 |
| `zotero_item` | 3 | 1 | 2（`get_edit_fields` 无 Zotero 报 Failed to fetch；`delete` 对不存在条目返回 not_found） | `preview_delete` 成功；强确认另见 6.5 |
| `zotero_attachments` | 3 | 3 | 0 | `list`、`preview_import`、`ledger` 成功 |
| `zotero_related` | 1 | 1 | 0 | `list` 成功（3 篇，演示口径） |
| `zotero_reading` | 1 | 1 | 0 | `get_state` 成功（只读，不写缓存） |
| `zotero_citations` | 2 | 2 | 0 | `list_sites`、`link_info` 成功 |
| `zotero_export` | 2 | 1 | 1（`citations` 无引用文档返回 not_found） | `document` markdown 导出成功（演示文件名；下载被拦截避免写下载目录） |
| `zotero_import` | 1 | 1 | 0 | `parse_data` 成功 |
| `zotero_libraries` | 1 | 1 | 0 | `list` 成功（1 个文献库） |
| `zotero_settings` | 2 | 2 | 0 | `get`、`list_options` 成功 |
| `zotero_translation` | 2 | 2 | 0 | `status`、`environment` 成功 |
| `zotero_workflow` | 1 | 1 | 0 | `status` 成功（四类目录均为 0） |

环境限制说明：隔离环境未运行 Zotero（本机 23119 无服务）、未安装 pdf2zh CLI、未启动 8890 服务；涉及这些依赖的动作返回结构化的环境类错误（`Failed to fetch` 等），不是插件崩溃。

### 6.5 确认闸门与新增覆盖验证（真实宿主 + 自动化）

- **删除强确认（真实宿主）**：在真实隔离宿主中对演示条目调用 `zotero_item delete`，返回 `ok=true`、`status=awaiting_confirmation`、`requiresConfirmation=true`，并打开「永久删除 Zotero 条目」强确认对话框（红色警示 + 勾选确认项 + 逐字输入确认短语 + 默认禁用的「永久删除」按钮；DOM 属性为 `data-delete-cancel`、`data-delete-confirm-button`、`data-delete-confirm-check`、`data-delete-confirm-title`）。点击「取消」后回读：`cancelClicked=true`、`cancelText=取消`、`dialogRemaining=false`、`dialogsTotal=0`、`itemStillExists=true`（条目仍在，未发生删除）。回读记录见 `delete-cancel-readback.json`（演示条目键 `DEMOITEM` 与演示标题）；截图 `delete-strong-confirm-dialog.png` 已脱敏（真实标题与条目键替换为演示值）。
- **覆盖写入 / 覆盖导入强确认（自动化）**：`write_documents` 的 `overwrite` 与 `zotero_attachments import` 的覆盖导入均断言：先返回 `awaiting_confirmation`、未执行写入/导入、确认按钮默认禁用；勾选确认项并逐字输入「覆盖写入」/「覆盖导入」后按钮启用，点击后才执行。未在真实界面点击最终确认（留给用户）。
- **回传预览确认（真实宿主 + 自动化）**：
  - `zotero_paper sync_note`：在真实隔离宿主返回 `ok=true`、`status=awaiting_confirmation`、`data.requiresConfirmation=true`、`data.confirmationMode=note-sync-preview`；界面出现标题「回传预览」与按钮「取消」「确认回传」；点击取消后对话框关闭，未发生写回。自动化断言未确认不写、取消不写、确认后写、预览失败返回 `failed`。
  - `zotero_paper auto_sync_notes`：无 Zotero 时返回 `failed`（符合离线预期）；临时启动只读 mock Zotero 后调用返回 `ok=true`、`status=awaiting_confirmation`，`itemKeys` 列出待同步改动 Note 并打开首篇「回传预览」对话框；点击取消后对话框关闭；mock 日志仅出现 `GET /api/users/0/items?limit=1`，无任何写请求。自动化断言逐篇确认写回、取消当前篇不写且停止后续、无改动返回提示、离线失败。
- **新增 / 批量 action 宿主检查**（结果见 `new-coverage-host-checks.json`）：
  - `zotero_settings complete_onboarding`：`allowed=true`、`ok=true`、`status=completed`，效果为 `localRead+localWrite`，设置中 `onboardingCompleted` 已写入。
  - `zotero_ui open_zotero_link`：使用临时 stub `window.open` 捕获（不真实唤起 Zotero），`allowed=true`、`ok=true`、`status=awaiting_user_action`、`opened=true`、`openCalled=1`，效果仅 `localRead`。
  - `zotero_paper refresh_metadata` 批量 2 条与 `open_home` 批量 2 条：`allowed=true`、`ok=true`、`status=completed`、`count=2`、`failed=0`、两项 `ok=true`。
- 全程未向真实 Zotero 文库发送任何写请求；写操作只在隔离工作区副本中执行。

### 6.6 部署与文件核对

- 工作树 `index.js`、开发工作区插件目录 `data/plugins/siyuan-plugin-zotero-notes/index.js`、隔离副本中的同名文件三处 SHA-256 一致：`527FC95D78F4775656192EE5A5F7AB7EB15188F5371424C92342C16B618B97E2`（769,442 字节，`node --check` 通过）。
- 部署只覆盖本插件自己的文件（`index.js`），未改动工作区其他插件或数据。

### 6.7 仍需用户在自己的环境确认的清单（C 类）

- 真实 Zotero 10+ 运行时的实时读取与写操作：`ensure_papers` 创建/复用条目与文档、`refresh_library` 实时刷新、`zotero_library statistics` 与 `check_connection`、`zotero_item` 的 `get_edit_fields`/`list_annotations`/`update`/`move_to_library`/`remove_from_library`/`open_pdf`/`open_annotation`/`open_in_zotero`、`zotero_paper` 的 `refresh_metadata`/`refresh_homepage`/`recover_binding`/`sync_note`/`auto_sync_notes`（真实写回）/`apply_default_tags*`、`zotero_related` 的 `write_back`、`zotero_reading` 的 `refresh_state`/`set_state*`/`sync_*`。
- Zotero 附件读取类：`zotero_attachments import`（真实导入与覆盖导入）、`zotero_item import_annotations`。
- 翻译链路：`translate_paper` 的成功翻译、`zotero_translation submit`/`cancel`/`cancel_all` 的真实队列执行。
- 导入链路：`zotero_import` 的 `lookup`/`import_identifier`（外网元数据）、`extract_pdf`/`import_pdf`（本地 PDF）、`papers` 入库。
- 文献库与导出：`zotero_libraries create`/`set_default`/`open_database`/`sync_*`/`intake*`；`zotero_export` 的 docx/latex 与有引用文档的导出。
- 设置写入与引导：`zotero_settings update` 的真实成功写入（实机已验证确认弹窗与拒绝不写入）；`zotero_settings complete_onboarding` 的界面引导效果（宿主写标记已验证）。
- 外部跳转与界面交互：`zotero_ui open_zotero_link` 真实唤起 Zotero（宿主检查使用 stub `window.open` 验证）；`zotero_ui` 各个打开类 action 的实际对话框操作；`zotero_citations` 在编辑器内的插入/编辑/定位/刷新/同步/撤销。
- 三类强确认的最终确认点击：永久删除、覆盖写入、覆盖导入。
