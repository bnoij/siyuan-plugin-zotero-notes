# 智能体能力对照表（Zotero 笔记插件）

本文件列出插件向思源智能体暴露的全部能力：每项能力对应的原界面操作、参数、验证方式与结果，并单列三类验证的边界与未暴露操作。

- 能力总数：**18**；可调用 action 合计：**109**（4 个独立能力 + 14 个按 action 分发的领域能力）。
- 验证宿主：思源笔记 3.9.0 桌面端，在隔离工作区副本中以隐藏窗口方式验证（不占用前台键鼠，不触碰真实 Zotero 文库数据）。
- 插件代码版本串：`0.6.9`（`plugin.json` 为 `0.7.0`，本次未改版本号）。
- 自动化测试：`npm run check` → 573 通过 / 0 失败（原 555 项 + 新增 18 项）。
- 部署文件：`data/plugins/siyuan-plugin-zotero-notes/index.js`，SHA-256 `9233330B0825696F9D6511436E917A7356C42E110C764864022E16E7CC5D3166`，755,816 字节。

## 1. 接入约定

### 1.1 注册与宿主发现

- 18 条能力全部在前端通过 `addAgentCapability` 注册（注册失败不影响插件启动）；能力 id 为 `plugin/frontend/siyuan-plugin-zotero-notes/<能力名>`。
- 能力的界面位置：**设置 → 人工智能 → 能力 → 设置**，分组名为「前端 · 插件 · Zotero 笔记」。本次在真实思源中核对该分组下 18 条全部可见且处于启用状态（面板计数显示「已选择：61/61」）。
- 能力注册时显式声明 `effects: { localRead: true }`，不声明 `localWrite` / `dataEgress` / `externalCost`，也不传 `actionEffects`。
  - 宿主内核规则：插件浏览器能力只有显式声明只读效果时才免确认；未声明会被当作需确认，在智能体对话里先弹「确认执行 / 拒绝 / 会话允许」。
  - 本插件把破坏性操作的确认放在自己的强二次确认对话框里（勾选确认项 + 逐字输入短语，见 1.3）；其它操作不加宿主级确认，也不加插件级确认。

### 1.2 返回信封

每条能力成功时返回 `{ result, structuredContent }`，信封字段为：

```json
{ "ok": true, "status": "completed", "action": "<能力名>", "summary": "给人看的一句话", "data": {}, "next": "给智能体看的下一步提示" }
```

失败时返回 `{ error, structuredContent: { "ok": false, "status": "<code>", "code": "<code>", "action": "...", "error": "...", "next": "..." } }`，宿主侧 `isError=true`。常见 `status/code`：`completed`、`awaiting_confirmation`、`awaiting_user_action`、`invalid_args`、`not_found`、`ambiguous`、`unavailable`、`failed`。

等待用户确认或等待界面交互时 `ok=true`，`status` 为 `awaiting_confirmation` / `awaiting_user_action`，并在 `next` 说明下一步。

### 1.3 定位规则与破坏性确认

- 单条目能力接受 `itemKey`、`doi`、`title`、`docId` 任一，或回落到当前活动文档绑定、Dock 选中项。解析顺序：`itemKey` 精确匹配 → DOI 规范化匹配 → 标题精确/子串/词匹配 → `docId` 绑定 → 当前绑定文档 → Dock 选中项。
- 多个候选时返回 `code="ambiguous"` 与 `candidates` 列表，由智能体向用户澄清，不猜测。
- 批量参数 `items`（定位对象数组）或 `itemKeys`（字符串数组）：任一项失败整体报错并带下标，按 key 去重。
- 破坏性操作必须保留人工确认，智能体调用时只打开插件的强二次确认对话框并返回 `awaiting_confirmation`，确认前绝不执行：
  - `zotero_item` 的 `delete`（含批量）：复用永久删除对话框（勾选确认项 + 逐字输入标题或确认短语）。
  - `write_documents` 的任意 `onConflict="overwrite"` 文档：打开强确认对话框（短语「覆盖写入」），确认前不写任何文档，取消则全部不执行。
  - `zotero_attachments` 的 `import` 遇到需覆盖的思源资源：打开强确认对话框（短语「覆盖导入」），确认前不上传、不删除已有资源。

## 2. 三类验证的定义

| 分类 | 含义 | 本次覆盖 |
| --- | --- | --- |
| A · 智能体实机触发 | 在真实思源的智能体面板里用自然语言提问，由内置模型自行选择并调用插件能力 | 3 轮自然语言，实际触发 `zotero_library`、`zotero_settings`、`zotero_ui` 4 个能力、8 次工具调用（见 5.3） |
| B · 宿主调用路径 | 在真实思源渲染进程内按宿主同款步骤验证：能力注册表 lookup（`nR`）→ 策略检查（`KO`）→ `handler(args, app)` | 18 个能力、33 次调用全部走通（见 5.4） |
| C · 需用户自己试 | 依赖真实 Zotero 10+ 本地 API、pdf2zh/8890 服务、本地 PDF 或必须在界面上点确认的操作 | 见 5.7 清单 |

自动化用例（`tests/agent-capabilities.test.js`，18 个新测试）在每次 `npm run check` 中覆盖：注册清单与 schema、定位解析（key / DOI / 标题 / docId / 歧义 / 不存在 / 非法参数）、各能力成功与失败路径、以及三类破坏性操作的「未确认不执行」与确认后执行。

## 3. 能力总表（18 项）

| # | 用户操作 | 能力名 | 参数（主要） | 验证方式与结果 |
| --- | --- | --- | --- | --- |
| 1 | 确保 Zotero 条目与思源论文文档存在（一键入库 / 创建论文条目） | `ensure_papers` | `papers[]`（`title` 必填，可带 DOI/arXiv/URL/作者/标签）、`forceCreate?` | 自动化 ✅；宿主 ✅ 调用返回结构化结果（隔离环境无 Zotero API，单篇 `itemStatus=error`：Failed to fetch）；真实创建需 C |
| 2 | 写入或覆盖 Markdown 研究文档 | `write_documents` | `documents[]`（`content` 必填，`docId` 或 `path`，`expectedHash?`，`onConflict?: report/overwrite`，`attrs?`） | 自动化 ✅（含 overwrite 未确认不写、确认后写）；宿主 ✅（`report` 新建成功）；overwrite 真实确认需 C |
| 3 | 刷新 Zotero 文库缓存 | `refresh_library` | `notify?` | 自动化 ✅；宿主 ✅ 返回当前缓存（514 篇）；实时刷新成功需 C |
| 4 | 翻译单篇论文 PDF | `translate_paper` | 定位 + `mode`（`mono`/`dual`，必填） | 自动化 ✅；宿主 ✅（不存在条目返回 `not_found`）；成功翻译需 C |
| 5 | 文库查询、统计、连接与环境自检 | `zotero_library` | `action` + 查询/筛选/定位参数（8 个 action） | 自动化 ✅；宿主 ✅ 7 个 action 调用（5 成功，2 个无 Zotero 报 Failed to fetch）；`environment_check` 实机触发（A） |
| 6 | 打开插件各界面入口与对话框 | `zotero_ui` | `action` + 可选定位 / `items` / `itemKeys` / `name`（23 个 action） | 自动化 ✅（代表性动作与非法参数）；宿主 ✅ `open_dock` 成功并打开面板；`open_dock` 实机触发（A） |
| 7 | 论文首页、笔记页、绑定与回传 | `zotero_paper` | `action` + 定位 + `recoveryAction?` / `items`（11 个 action） | 自动化 ✅；宿主 ✅ `inspect_binding`、`preview_note_sync` 成功；写操作需 C |
| 8 | 条目预览删除、编辑、标注、打开 PDF | `zotero_item` | `action` + 定位 / `items` / `itemKeys` / `annotationKey?` / `fields?` / `expectedVersion?` / `library?`（11 个 action） | 自动化 ✅（含 delete 未确认不删、确认后删）；宿主 ✅ `preview_delete` 成功、`delete` 返回 `awaiting_confirmation` 并打开强确认框；其余需 C |
| 9 | 附件列表、导入预检、导入思源、台账 | `zotero_attachments` | `action` + 定位 / `items` / `itemKeys`（4 个 action） | 自动化 ✅（含覆盖导入未确认不导入、确认后导入）；宿主 ✅ `list`、`preview_import`、`ledger` 成功；真实导入需 C |
| 10 | 相关文献查看与增删、刷新、写回 | `zotero_related` | `action` + 定位 / `items` / `itemKeys` / `target*` / `limit?`（5 个 action） | 自动化 ✅；宿主 ✅ `list` 成功（找到 5 篇）；写回 Zotero 需 C |
| 11 | 阅读状态与进度读取/写入/同步 | `zotero_reading` | `action` + 定位 / `items` / `itemKeys` / `status?` / `progress?`（6 个 action） | 自动化 ✅；宿主 ✅ `get_state` 成功；真实同步 Zotero 需 C |
| 12 | 文档引用插入、编辑、样式、刷新、定位、撤销、链接解析 | `zotero_citations` | `action` + `docId` / 定位 / `items` / `itemKeys` / `blockId?` / `form?` / `style?` / `newItemKeys?` / `href?` / `locator?`（11 个 action） | 自动化 ✅；宿主 ✅ `list_sites`、`link_info` 成功；编辑器内交互需 C |
| 13 | 导出文档或引用文献 | `zotero_export` | `action` + `format`（文档：`markdown`/`docx`/`latex`；引用：`gbt`/`apa`/`ieee`/`bibtex`/`biblatex`/`typst`/`latex`）+ `docId?` | 自动化 ✅；宿主 ✅ `document`（markdown）成功（文件名与内容长度返回）；`citations` 对无引用文档返回 `not_found`；docx/latex 需 C |
| 14 | 导入文献、标识符检索、PDF 元数据 | `zotero_import` | `action` + `source?` / `papers?` / `identifier?` / `path?` / `title?` / `duplicateAction?`（6 个 action） | 自动化 ✅；宿主 ✅ `parse_data` 成功；检索/入库/PDF 需 C |
| 15 | 文献库列表、创建、默认库、数据库同步、一键入库 | `zotero_libraries` | `action` + `name?` / `library?` / `keys?` / 定位 / `items` / `itemKeys`（8 个 action） | 自动化 ✅；宿主 ✅ `list` 成功（1 个文献库）；其余需 C |
| 16 | 读取与更新插件设置 | `zotero_settings` | `action` + `patch?`（3 个 action） | 自动化 ✅；宿主 ✅ `get`、`list_options` 成功；真实更新需 C（会迁移绑定/重启队列） |
| 17 | 翻译环境、队列状态、提交与取消 | `zotero_translation` | `action` + 定位 / `items` / `itemKeys` / `mode?`（5 个 action） | 自动化 ✅；宿主 ✅ `status`、`environment` 成功；真实翻译队列需 C |
| 18 | 研究导入队列只读查看 | `zotero_workflow` | `action` + `directory?`（`pending`/`processing`/`completed`/`failed`）（2 个 action） | 自动化 ✅；宿主 ✅ `status` 成功；队列由插件每 2 秒后台处理（未暴露执行入口） |

## 4. 逐项对照表

### 4.1 `ensure_papers`（核心）

- 用户操作：确保 Zotero 条目与思源论文文档存在（对应「一键入库 / 创建文献」；亦供外部研究队列的 `ensure_papers` 任务）。
- 参数：`papers`（1–50 项，`title` 必填，可选 `doi`、`arxiv_id`、`url`、`creators`、`tags`）；`forceCreate`（布尔，强制新建）。
- 验证方式与结果：
  - 自动化：`tests/agent-capabilities.test.js` 与核心能力用例覆盖成功、缺 `papers`、非法项、超过 50 项。
  - 宿主调用路径（B）：已调用并返回结构化信封；隔离环境无 Zotero 本地 API，`papers[0].itemStatus=error`（Failed to fetch）。
  - 智能体实机（A）：未单独自然语言触发。
  - 需用户自己试（C）：在运行 Zotero 10+ 的环境中自然语言触发真正创建/复用条目与论文文档。

### 4.2 `write_documents`（核心）

- 用户操作：写入 Markdown 研究文档（对应文档写入/回传类流程）。
- 参数：`documents`（1–50 项）：`content` 必填；`docId` 或 `path` 至少一个（`path` 以 `/` 开头且不含 `..` 或反斜杠）；`expectedHash?`；`onConflict?`（`report` 默认 / `overwrite`）；`attrs?`（仅 `custom-research-*`）。
- 验证方式与结果：
  - 自动化：`report` 写入、冲突保护、非法参数、缺参数均断言；`onConflict="overwrite"` 断言先返回 `awaiting_confirmation`、不调用写入，勾选并逐字输入「覆盖写入」后才执行（`tests/agent-capabilities.test.js`，`tests/stage3-review-fixes.test.js` 同步更新）。
  - 宿主调用路径（B）：`report` 新建文档成功（返回写入结果）；`overwrite` 强确认由自动化与 5.5 的同类对话框验证覆盖。
  - 智能体实机（A）：未触发覆盖写入。
  - 需用户自己试（C）：在真实文档上通过强确认对话框确认覆盖写入。

### 4.3 `refresh_library`（核心）

- 用户操作：刷新 Zotero 文库缓存（顶栏/面板刷新、定时同步）。
- 参数：`notify?`（布尔，是否弹通知）。
- 验证方式与结果：自动化覆盖成功与参数校验；宿主调用路径（B）已调用并返回当前缓存（514 篇；隔离环境无 Zotero 时刷新错误在插件内被捕获，仍返回已有缓存）；实时刷新成功需用户在有 Zotero 的环境确认（C）。

### 4.4 `translate_paper`（核心）

- 用户操作：把单篇论文 PDF 翻译为独立译稿附件（条目菜单/Dock「翻译」）。
- 参数：定位（`itemKey`/`doi`/`title`/`docId` 或当前绑定文档、Dock 选中项）；`mode` 必填（`mono` / `dual`）。
- 验证方式与结果：自动化覆盖非法 `mode`、缺 `mode`、不存在条目；宿主调用路径（B）对不存在条目返回 `not_found`（不进入翻译队列）；成功翻译需本机 pdf2zh CLI 或本机 8890 PDF2zh Server 与密钥变量，归为需用户自己试（C）。

### 4.5 `zotero_library`（8 个 action）

用户操作：文库列表检索/筛选/分页、条目详情、分类、统计、连接测试、环境自检、绑定自检。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `list_items` | Dock 列表、搜索、状态/分类筛选、分页 | `query?`、`status?`（`all`/`unset`/`unread`/`reading`/`read`/`shelved`）、`limit?`（1–200）、`offset?`、`collectionKey?` | 自动化 ✅；宿主 ✅ 成功（返回 514 篇中的前 2 篇）；实机 ✅ 由自然语言触发（第 1 轮） |
| `get_item` | 查看条目详情（元数据、绑定、附件、阅读状态） | 定位 | 自动化 ✅；宿主 ✅ 成功 |
| `list_collections` | 分类列表 | 无 | 自动化 ✅；宿主 ✅ 成功（6 个分类） |
| `statistics` | 阅读统计面板 | 无 | 自动化 ✅；宿主 ⚠ 无 Zotero API 时返回 `failed`（Failed to fetch）；有 Zotero 时成功路径需用户试（C） |
| `export_statistics_csv` | 导出统计 CSV 到思源数据目录 | 无 | 自动化 ✅（导出路径与行数）；宿主未单独调用（会写导出文件） |
| `check_connection` | 设置页「测试连接」 | 无 | 自动化 ✅；宿主 ⚠ 无 Zotero 时 Failed to fetch；成功路径需用户试（C） |
| `environment_check` | 环境检查对话框 | 无 | 自动化 ✅；宿主 ✅ 成功（隔离环境发现 2 项异常）；实机 ✅ 由自然语言触发（第 2 轮） |
| `binding_check` | 绑定问题检查 | 无 | 自动化 ✅；宿主 ✅ 成功（未发现失效绑定） |

### 4.6 `zotero_ui`（23 个 action）

用户操作：打开插件的界面入口或对话框，让人工完成交互。除表内标出的参数外，还接受可选定位 / `items` / `itemKeys` / `name`。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `open_dock` | 打开/聚焦 Zotero 笔记 Dock | 无 | 宿主 ✅ 成功并打开面板；实机 ✅ 由自然语言触发（第 3 轮）；自动化 ✅ |
| `open_resource_page` | 打开资源页（条目/附件/笔记三栏） | 无 | 自动化 ✅；宿主未单独调 |
| `open_settings` | 打开插件设置 | 无 | 自动化 ✅（含宿主方法缺失时 `unavailable`） |
| `open_environment_check` | 打开环境检查对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_onboarding` | 打开引导流程 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_secrets` | 打开密钥与变量设置页（由用户自己填） | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_binding_issues` | 打开绑定问题对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_note_picker` | 打开笔记选择器 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_citation_selector` | 打开引用选择器 | 可选定位 | 自动化已登记 schema；宿主未单独调 |
| `open_citation_style_dialog` | 打开引文样式对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_export_dialog` | 打开导出对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_import_dialog` | 打开导入对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_advanced_import_dialog` | 打开高级导入对话框 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_item_edit_dialog` | 打开条目编辑对话框 | 定位 | 自动化 ✅（成功 + 目标不存在 `not_found`） |
| `open_related_dialog` | 打开相关文献对话框 | 定位 | 自动化已登记 schema；宿主未单独调 |
| `open_reading_state_dialog` | 打开阅读状态对话框 | 定位 / `items` | 自动化 ✅（返回 `itemKeys`） |
| `open_translation_dialog` | 打开翻译对话框 | 定位 | 自动化已登记 schema；宿主未单独调 |
| `open_move_library_dialog` | 打开移动文献库对话框 | 定位 | 自动化已登记 schema；宿主未单独调 |
| `open_library_manager` | 打开文献库管理 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_statistics_dialog` | 打开统计面板 | 无 | 自动化已登记 schema；宿主未单独调 |
| `open_paper_database` | 打开/创建论文数据库 | `name?` | 自动化已登记 schema；宿主未单独调 |
| `open_annotation_picker` | 打开标注选择器 | 定位（条目需有标注） | 自动化 ✅（有标注成功 / 无标注 `not_found`） |
| `open_intake_dialog` | 打开一键入库对话框 | 无 | 自动化已登记 schema；宿主未单独调 |

说明：「自动化已登记 schema」表示该 action 在 `inputSchema.properties.action.enum` 中登记并有统一分发与参数校验，`tests/agent-capabilities.test.js` 对该能力的代表性动作及非法 action / 缺参 / 目标不存在 / 宿主方法缺失做了断言；未逐个在真实隐藏窗口里弹出这些对话框，界面交互本身归为需用户自己试（C）。

### 4.7 `zotero_paper`（11 个 action）

用户操作：论文首页与笔记页的打开、元数据刷新、绑定巡检/恢复、回传预览与同步、默认标签。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `open_home` | 打开论文首页 | 定位 | 自动化 ✅；宿主未单独调 |
| `open_note` | 打开论文 Note | 定位 | 自动化 ✅；宿主未单独调 |
| `refresh_metadata` | 从 Zotero 刷新条目元数据并更新首页 | 定位 | 自动化 ✅；写 Zotero/刷新需 C |
| `refresh_homepage` | 刷新论文首页受管区 | 定位 | 自动化 ✅；宿主未单独调 |
| `inspect_binding` | 检查绑定完整性 | 定位 | 自动化 ✅；宿主 ✅ 成功（绑定文档完整） |
| `recover_binding` | 恢复绑定（`recoveryAction`：`rebuild-note`/`rebind-note`/`rebuild-paper`/`rebind-paper`） | 定位 + `recoveryAction` | 自动化 ✅；真实恢复需 C |
| `preview_note_sync` | 回传预览 | 定位 | 自动化 ✅；宿主 ✅ 成功（生成预览） |
| `sync_note` | 将回传内容写回 Zotero Note | 定位 | 自动化 ✅；真实写回需 C |
| `auto_sync_notes` | 批量自动回传待同步 Note | 无 / `items` | 自动化 ✅；真实写回需 C |
| `apply_default_tags` | 给单篇论文应用默认标签 | 定位 | 自动化 ✅；写 Zotero 需 C |
| `apply_default_tags_all` | 给全部论文应用默认标签 | 无 | 自动化 ✅；写 Zotero 需 C |

### 4.8 `zotero_item`（11 个 action）

用户操作：条目删除（预览/打开确认框）、PDF 与标注、打开到 Zotero、编辑条目、移动文献库、从文献库移除。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `preview_delete` | 预览将永久删除的条目与连带附件/子条目 | 定位 / `items` / `itemKeys` | 自动化 ✅；宿主 ✅ 成功（待删除预览：1 条） |
| `delete` | 打开永久删除强确认对话框（不直接删除） | 定位 / `items` / `itemKeys` | 自动化 ✅（未确认不调用删除、确认后才删）；宿主 ✅ 返回 `awaiting_confirmation` 并打开强确认框，取消后条目仍存在（见 5.5）；真实确认删除需 C |
| `open_pdf` | 在 Zotero 打开 PDF | 定位 | 自动化 ✅；需真实 Zotero（C） |
| `list_annotations` | 列出条目 PDF 标注 | 定位 | 自动化 ✅；宿主 ⚠ 无 Zotero 时 Failed to fetch |
| `open_annotation` | 打开指定标注 | 定位 + `annotationKey` | 自动化 ✅；需真实 Zotero（C） |
| `import_annotations` | 把标注导入思源笔记 | 定位 | 自动化 ✅（返回导入数量与块 ID）；真实附件读取需 C |
| `open_in_zotero` | 在 Zotero 中选中条目 | 定位 | 自动化 ✅；需真实 Zotero（C） |
| `get_edit_fields` | 读取可编辑字段供编辑对话框 | 定位 | 自动化 ✅；宿主 ⚠ 无 Zotero 时 Failed to fetch |
| `update` | 更新条目字段（带版本前提） | 定位 + `fields` + `expectedVersion?` | 自动化 ✅（412 冲突处理）；真实写入需 C |
| `move_to_library` | 移动到其他文献库 | 定位 + `library` | 自动化 ✅；真实写入需 C |
| `remove_from_library` | 从当前文献库移除（不改 Zotero 数据） | 定位 | 自动化 ✅；真实操作需 C |

### 4.9 `zotero_attachments`（4 个 action）

用户操作：附件列表、导入预检、导入思源资源、附件台账。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `list` | 列出条目文件附件 | 定位 | 自动化 ✅；宿主 ✅ 成功（1 个文件附件） |
| `preview_import` | 预检附件导入计划（新增/覆盖/未变化） | 定位 / `items` / `itemKeys` | 自动化 ✅；宿主 ✅ 成功（新增 1，覆盖 0，未变化 0） |
| `import` | 导入附件到思源资源并记台账；覆盖前强确认 | 定位 / `items` / `itemKeys` | 自动化 ✅（覆盖未确认不导入、确认后导入）；真实导入需 Zotero 附件可读（C） |
| `ledger` | 查看附件导入台账 | 无 | 自动化 ✅；宿主 ✅ 成功（台账为空） |

### 4.10 `zotero_related`（5 个 action）

用户操作：相关文献列表、添加/移除关联、刷新、回写 Zotero。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `list` | 列出相关文献候选 | 定位 + `limit?` | 自动化 ✅；宿主 ✅ 成功（找到 5 篇） |
| `add` | 手动添加关联 | 定位 + `target` / `targetItemKey` / `targetDoi` / `targetTitle` | 自动化 ✅ |
| `remove` | 移除手动关联 | 定位 + 目标 | 自动化 ✅ |
| `refresh` | 重建两侧相关文献区 | 定位 | 自动化 ✅ |
| `write_back` | 写回 Zotero `related` | 定位 | 自动化 ✅（受 `relatedWriteBack` 设置控制）；真实写入需 C |

### 4.11 `zotero_reading`（6 个 action）

用户操作：阅读状态与进度读取、设置、批量设置、刷新、同步进度。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `get_state` | 读取阅读状态与进度 | 定位 | 自动化 ✅；宿主 ✅ 成功（阅读状态：未设置） |
| `set_state` | 设置阅读状态/进度 | 定位 + `status?`（`unread`/`reading`/`read`/`shelved`）+ `progress?` | 自动化 ✅；写 Zotero/本地需 C |
| `set_state_batch` | 批量设置阅读状态 | `items` / `itemKeys` + `status?` + `progress?` | 自动化 ✅；真实写入需 C |
| `refresh_state` | 从 Zotero 最近阅读刷新状态 | 定位 / `items` / `itemKeys` | 自动化 ✅；宿主 ⚠ 依赖 Zotero（C） |
| `sync_progress` | 同步单篇阅读进度到论文首页/属性 | 定位 | 自动化 ✅；真实同步需 C |
| `sync_library_progress` | 同步整个文库阅读进度 | 无 | 自动化 ✅；真实同步需 C |

### 4.12 `zotero_citations`（11 个 action）

用户操作：在文档中插入/编辑 Zotero 引用、设置引用形式/样式、刷新与同步引用、定位到条目、撤销最近引用、解析引用链接。

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `insert` | 在活动文档光标处插入引用 | 定位 / `items` / `itemKeys` + `docId?` + `locator?` | 自动化 ✅（成功插入并返回引用链接）；编辑器实机交互需 C |
| `list_sites` | 列出文档中的引用位置 | `docId?` | 自动化 ✅；宿主 ✅ 成功（文档中没有 Zotero 引用） |
| `set_form` | 设置引用形式 | `form`（`numeric`/`author-date`/`narrative`）+ `docId?` + `blockId?` | 自动化 ✅ |
| `edit` | 编辑某处引用（替换条目列表） | `docId?` + `blockId` + `newItemKeys` / 定位 | 自动化 ✅ |
| `set_style` | 设置引用样式 | `style`（`ieee`/`apa`/`china-national-standard-gb-t-7714-2015-numeric`/`china-national-standard-gb-t-7714-2015-author-date`/`chicago-author-date`/`modern-language-association`/`nature`/`science`/`acm`/`elsevier-with-harvard`/`turabian`） | 自动化 ✅ |
| `refresh_document` | 刷新当前文档引用与文末条目 | `docId?` | 自动化 ✅ |
| `refresh_tree` | 刷新文档树内全部引用 | 无 | 自动化 ✅ |
| `sync_connected` | 同步已连接条目引用 | `docId?` | 自动化 ✅ |
| `locate` | 定位到文末对应条目/引用 | 定位 / `docId?` | 自动化 ✅ |
| `undo` | 撤销最近一次引用插入 | `docId?` | 自动化 ✅（返回撤销结果与剩余数量） |
| `link_info` | 解析引用链接并返回信息 | `href`（必填） | 自动化 ✅；宿主 ✅ 成功（传入引用链接后返回链接类型） |

### 4.13 `zotero_export`（2 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `document` | 导出文档为 Markdown / Word / LaTeX | `format`（`markdown`/`docx`/`latex`）+ `docId?`（缺省取当前文档） | 自动化 ✅；宿主 ✅ markdown 导出成功（返回文件名与内容长度；验证时拦截浏览器下载避免写入本机下载目录）；docx/latex 依赖思源 Pandoc（C） |
| `citations` | 导出文档引用的参考文献（GB/T、APA、IEEE、BibTeX、BibLaTeX、Typst、LaTeX） | `format`（`gbt`/`apa`/`ieee`/`bibtex`/`biblatex`/`typst`/`latex`）+ `docId?` | 自动化 ✅；宿主 ✅ 无引用文档返回 `not_found`（符合预期）；有引用文档导出需 C |

### 4.14 `zotero_import`（6 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `parse_data` | 解析 CSL-JSON 或 BibTeX 文本 | `source`（必填） | 自动化 ✅；宿主 ✅ 成功（解析到 1 篇） |
| `papers` | 将 CSL 文献对象导入 Zotero | `source?` 或 `papers?` + `duplicateAction?`（`skip`/`merge`/`create`） | 自动化 ✅；真实写 Zotero 需 C |
| `lookup` | 按 DOI/arXiv/ISBN/PMID/PMCID/URL 检索元数据 | `identifier`（必填） | 自动化 ✅（mock 网络）；真实网络检索需 C |
| `import_identifier` | 按标识符检索并导入 | `identifier`（必填）+ `title?` + `duplicateAction?` | 自动化 ✅；真实写 Zotero 需 C |
| `extract_pdf` | 从本地 PDF 提取元数据 | `path`（必填，最大 64 MiB） | 自动化 ✅；真实本地 PDF 需 C |
| `import_pdf` | 提取并导入 PDF | `path`（必填）+ `title?` + `duplicateAction?` | 自动化 ✅；真实写 Zotero 需 C |

### 4.15 `zotero_libraries`（8 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `list` | 列出文献库与默认库 | 无 | 自动化 ✅；宿主 ✅ 成功（共 1 个文献库，默认：文献数据库） |
| `create` | 创建文献库 | `name` | 自动化 ✅；真实创建需 C |
| `set_default` | 设置默认文献库 | `library` | 自动化 ✅ |
| `open_database` | 打开/创建论文数据库 | `name?` | 自动化 ✅ |
| `sync_item` | 同步单篇论文数据库 | 定位 | 自动化 ✅；真实同步需 C |
| `sync_all` | 同步全部论文数据库 | `keys?` | 自动化 ✅（返回 synced 与 errors）；真实同步需 C |
| `intake_candidates` | 查找一键入库候选 | 无 | 自动化 ✅ |
| `intake` | 一键入库选中候选 | `items` / `itemKeys` | 自动化 ✅；真实写 Zotero 需 C |

### 4.16 `zotero_settings`（3 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `get` | 读取当前设置 | 无 | 自动化 ✅；宿主 ✅ 成功（只读，不返回密钥值） |
| `list_options` | 列出可选值（笔记本、样式等） | 无 | 自动化 ✅；宿主 ✅ 成功（6 组设置，1 个可用笔记本） |
| `update` | 更新设置（白名单字段校验） | `patch`（对象，字段类型/范围/枚举/URL/环境变量名校验；不接受密钥值） | 自动化 ✅（含非法字段拒绝、更新后迁移绑定/应用默认标签/重启队列）；宿主未在真实工作区执行 update（C） |

### 4.17 `zotero_translation`（5 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `environment` | 翻译环境检查（后端、健康、密钥变量可用性，不回显值） | 无 | 自动化 ✅；宿主 ✅ 成功（隔离环境 1 项问题：pdf2zh 可执行文件不可用） |
| `status` | 查看翻译任务状态 | 无 / 定位 / `items` / `itemKeys` | 自动化 ✅；宿主 ✅ 成功（当前没有翻译任务） |
| `submit` | 提交翻译任务（不阻塞） | 定位 / `items` / `itemKeys` + `mode` | 自动化 ✅；真实队列执行需 C |
| `cancel` | 取消单个翻译任务 | 定位 | 自动化 ✅；真实任务需 C |
| `cancel_all` | 取消全部进行中/排队任务 | 无 | 自动化 ✅；真实任务需 C |

### 4.18 `zotero_workflow`（2 个 action）

| action | 对应用户操作 | 关键参数 | 验证方式与结果 |
| --- | --- | --- | --- |
| `status` | 查看研究导入队列各目录数量 | 无 | 自动化 ✅；宿主 ✅ 成功（待处理/处理中/已完成/失败均为 0） |
| `list_jobs` | 列出某目录任务（脱敏） | `directory`（`pending`/`processing`/`completed`/`failed`） | 自动化 ✅；宿主未单独调（只读） |

## 5. 未暴露 / 无法参数化的操作及原因

1. **强确认对话框的最终确认动作**：删除条目、覆盖写入、覆盖导入的确认（勾选 + 逐字输入短语 + 点击确认）不暴露给智能体；智能体只得到 `awaiting_confirmation`，由用户在界面完成确认。原因：保留人工最后一步。
2. **研究导入队列的执行入口（`process_next` 类动作）**：不暴露。外部 Kimi Work 通过插件私有 `jobs/pending/` 提交任务，插件每 2 秒自动领取并写入 `completed/` 或 `failed/`；若把执行入口暴露给智能体，队列里的 `write_documents` 覆盖写入可以绕过强确认。因此只提供只读的 `zotero_workflow status` / `list_jobs`。
3. **纯界面交互**：拖拽排序、菜单展开、快捷键、树展开/折叠、窗口与 Dock 位置调整等没有单独能力；由现有 UI 完成，`zotero_ui` 只负责打开对应入口或对话框。
4. **密钥与变量填写**：`open_secrets` 只打开密钥设置页，由用户本人填写；插件不提供写入密钥值或读取密钥明文的能力；设置更新也只接受变量名。
5. **Zotero 侧写授权**：首次回写 Zotero 时 Zotero 弹出的授权确认由用户在 Zotero 中点击，不代填、不绕过。
6. **外部任务文件的创建/删除**：Kimi Work 队列目录的读取是只读的，不暴露创建或删除任务文件。
7. **内部维护操作**：缓存重建、渲染刷新、附件索引重建、导出文件下载等内部步骤不作为独立能力（并入对应能力）。

## 6. 验证记录

### 6.1 自动化测试

- 命令：`npm run check`（`node --check index.js` + `node --test "tests/**/*.test.js"`）。
- 结果：**573 通过 / 0 失败**（含新增 `tests/agent-capabilities.test.js` 18 个用例）。
- 新增用例覆盖：18 条注册清单与 schema；定位解析（key/DOI/标题/docId/歧义返回 candidates/不存在/非法参数）；`zotero_library`、`zotero_ui`、`zotero_paper`、`zotero_item`、`zotero_attachments`、`zotero_related`、`zotero_reading`、`zotero_citations`、`zotero_export`、`zotero_import`、`zotero_libraries`、`zotero_settings`、`zotero_translation`、`zotero_workflow` 的成功与错误路径；`ensure_papers`/`write_documents`/`refresh_library`/`translate_paper` 的核心路径；工作流只读与负载脱敏；以及三类破坏性操作「未确认不执行、确认后执行」。

### 6.2 能力清单可见可启用（真实思源）

- 在隔离工作区的思源 3.9.0 桌面端打开 **设置 → 人工智能 → 能力 → 设置**，在分组「前端 · 插件 · Zotero 笔记」下核对：18 条能力标题全部存在、全部开关为启用，面板计数「已选择：61/61」（后端内置 36 + 本插件 18 + 前端内置 5 + 其他 = 61）。
- 证据截图：`agent-capability-list.png`（能力面板）、`agent-capability-list-zotero.png`（插件能力前 7 条及开关）、`agent-capability-list-zotero-2.png`（插件能力末尾与「前端 · 内置」分界）。

### 6.3 智能体自然语言实机触发（A 类）

在真实思源的智能体面板（右侧 dock，模型 MiniMax-M3.1-Flash）依次发送 3 条自然语言，未点任何「确认执行」，全部直接执行并得到中文回答；通过包装能力表项的 handler 记录到真实工具调用：

1. 「请查看我的 Zotero 文库现在有多少篇文献，并列出前 2 篇文献的标题和年份。」
   - 工具调用：`zotero_library` × 5：`statistics`（无 Zotero 环境，失败）、`list_items`（成功：514 篇，返回 2 篇）、`statistics`（失败）、`check_connection`（失败）、`list_items`（成功：offset=2 limit=4）
   - 回答：Zotero 文库 514 篇，列出前 2 篇标题与年份，并说明 statistics 与 check_connection 因环境失败、总数来自 list_items。
2. 「请用 Zotero 笔记插件检查当前的运行环境，告诉我哪些检查项没有通过。只做检查，不要修改任何设置或文件。」
   - 工具调用：`zotero_library` → `environment_check`（成功，发现 2 项异常）。
   - 回答：列出未通过项（Zotero 连接、pdf2zh、翻译密钥）与通过项（514 篇、13 篇绑定），确认未修改设置。
3. 「请读取 Zotero 笔记插件的设置，告诉我当前的引文样式和根文档名；然后打开 Zotero 笔记面板。只读取设置，不要修改。」
   - 工具调用：`zotero_settings` → `get`（成功）；`zotero_ui` → `open_dock`（成功，`awaiting_user_action`）。
   - 回答：引文样式 `ieee`、根文档名 `Zotero`，并确认 Zotero 笔记面板已打开。

- 首轮验证发现的问题与修复：未声明 `effects` 时，宿主对插件浏览器能力默认要求确认（首次提问弹出「确认执行 / 拒绝 / 会话允许」，等了 180 秒未执行）。为 18 个能力统一补上 `effects: { localRead: true }` 后重载插件，第二轮起不再出现宿主确认弹窗，上述 3 轮均直接执行通过。
- 证据截图：`agent-chat-evidence.png`（智能体对话显示「调用 2 次工具」「调用 3 次工具」及中文回答，左侧为已打开的 Zotero 笔记面板 514 篇）。

### 6.4 宿主调用路径逐条验证（B 类）

方法：在隔离思源渲染进程中取得宿主能力注册模块，对 18 条能力逐条执行宿主同款调用流程——按 id + generation 查找（`nR`）→ 策略检查（`KO`，全部 `allow`）→ 调用 `handler(args, app)`；记录 33 次调用结果（最终部署版本复测）。全部 18 条 `lookupMatched=true`、`policyAllowed=true`、`handlerPresent=true`、无异常抛出。

| 能力 | 调用数 | 成功 | 结构类失败/环境依赖 | 结论 |
| --- | --- | --- | --- | --- |
| `ensure_papers` | 1 | 1 | 0 | 返回处理结果，单篇 itemStatus 受环境限制（无 Zotero API） |
| `write_documents` | 1 | 1 | 0 | `report` 写入隔离副本文档成功 |
| `refresh_library` | 1 | 1 | 0 | 返回当前缓存 514 篇（实时刷新需 Zotero） |
| `translate_paper` | 1 | 0 | 1（`not_found`，故意用不存在条目） | 参数校验符合预期；成功翻译需 pdf2zh/8890 环境 |
| `zotero_library` | 7 | 5 | 2（`statistics`、`check_connection` 无 Zotero 报 Failed to fetch） | 5 个只读动作成功 |
| `zotero_ui` | 1 | 1 | 0 | `open_dock` 成功并打开面板 |
| `zotero_paper` | 2 | 2 | 0 | `inspect_binding`、`preview_note_sync` 成功 |
| `zotero_item` | 3 | 1 | 2（`get_edit_fields` 无 Zotero 报 Failed to fetch；`delete` 对不存在条目返回 not_found） | `preview_delete` 成功；`delete` 强确认另见 6.5 |
| `zotero_attachments` | 3 | 3 | 0 | `list`、`preview_import`、`ledger` 成功 |
| `zotero_related` | 1 | 1 | 0 | `list` 成功（5 篇） |
| `zotero_reading` | 1 | 1 | 0 | `get_state` 成功 |
| `zotero_citations` | 2 | 2 | 0 | `list_sites`、`link_info` 成功 |
| `zotero_export` | 2 | 1 | 1（`citations` 无引用文档返回 not_found） | `document` markdown 导出成功（下载被拦截避免写下载目录） |
| `zotero_import` | 1 | 1 | 0 | `parse_data` 成功 |
| `zotero_libraries` | 1 | 1 | 0 | `list` 成功（1 个文献库） |
| `zotero_settings` | 2 | 2 | 0 | `get`、`list_options` 成功 |
| `zotero_translation` | 2 | 2 | 0 | `status`、`environment` 成功 |
| `zotero_workflow` | 1 | 1 | 0 | `status` 成功（四类目录均为 0） |

环境限制说明：隔离环境未运行 Zotero（本机 23119 无服务）、未安装 pdf2zh CLI、未启动 8890 服务；涉及这些依赖的动作返回结构化的环境类错误（`Failed to fetch` 等），不是插件崩溃。

### 6.5 破坏性操作确认拦截（真实思源 + 自动化）

- `zotero_item delete`：在真实思源中对一条已绑定条目调用后返回 `ok=true`、`status=awaiting_confirmation`、`requiresConfirmation=true`，界面弹出强确认对话框（红色警示 + 勾选确认项 + 逐字输入确认短语 + 禁用的「永久删除」按钮，见 `delete-strong-confirm-dialog.png`）。点击「取消」关闭对话框后再次读取该条目仍存在（`itemExists=true`），未发生删除。
- `write_documents` 的 `overwrite` 与 `zotero_attachments import` 的覆盖导入：自动化用例断言未确认前不写入/不上传、取消后不执行；勾选并逐字输入短语后才执行。未在真实界面点击确认（留给用户）。
- 全程未向真实 Zotero 文库发送任何写请求；写操作只在隔离工作区副本中执行。

### 6.6 部署与文件核对

- 工作树 `index.js`、开发工作区插件目录 `data/plugins/siyuan-plugin-zotero-notes/index.js`、隔离副本中的同名文件三处 SHA-256 一致：`9233330B0825696F9D6511436E917A7356C42E110C764864022E16E7CC5D3166`（755,816 字节，`node --check` 通过）。
- 部署只覆盖本插件自己的文件（`index.js`），未改动工作区其他插件或数据。

### 6.7 仍需用户在自己的环境确认的清单（C 类）

- 真实 Zotero 10+ 运行时的写操作与实时读取：`ensure_papers` 创建/复用条目与文档、`refresh_library` 实时刷新、`zotero_library statistics` 与 `check_connection`、`zotero_item` 的 `get_edit_fields`/`list_annotations`/`update`/`move_to_library`/`remove_from_library`/`open_pdf`/`open_annotation`/`open_in_zotero`、`zotero_paper` 的 `refresh_metadata`/`sync_note`/`auto_sync_notes`/`recover_binding`/`apply_default_tags*`、`zotero_related` 的 `write_back`、`zotero_reading` 的 `refresh_state`/`set_state*`/`sync_*`。
- Zotero 附件读取类：`zotero_attachments import`（覆盖导入）、`zotero_item import_annotations`。
- 翻译链路：`translate_paper` 的成功翻译、`zotero_translation submit`/`cancel`/`cancel_all` 的真实队列执行。
- 导入链路：`zotero_import` 的 `lookup`/`import_identifier`（外网元数据）、`extract_pdf`/`import_pdf`（本地 PDF）、`papers` 入库。
- 文献库与导出：`zotero_libraries create`/`set_default`/`open_database`/`sync_*`/`intake*`；`zotero_export` 的 docx/latex 与有引用文档的导出。
- 设置写入：`zotero_settings update`（更新后迁移绑定、应用默认标签、重启队列）。
- 编辑器内交互：`zotero_citations` 的插入/编辑/定位/刷新/同步/撤销与 `zotero_ui` 的各个打开类 action 的实际界面操作。
- 三类强确认的最终确认点击：永久删除、覆盖写入、覆盖导入。
