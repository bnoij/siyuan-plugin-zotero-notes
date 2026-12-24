const { Plugin, Dialog, Menu, Setting, showMessage, hideMessage, openTab, getActiveEditor, openSetting: openSiYuanSetting } = require("siyuan");

const PLUGIN_NAME = "siyuan-plugin-zotero-notes";
const PLUGIN_VERSION = "0.6.9";
const ZOTERO_API = "http://127.0.0.1:23119/api";
const USER_PREFIX = "/users/0";
const PAGE_SIZE = 100;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_ATTACHMENT_IMPORT_DIR = "assets/zotero";
const ATTACHMENT_LEDGER_FILE = "attachment-ledger.json";
const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const ATTR_SERVER = "custom-zotero-server-id";
const ATTR_ITEM = "custom-zotero-item-key";
const ATTR_NOTE_DOC = "custom-zotero-note-doc-id";
const ATTR_NOTE_KEY = "custom-zotero-note-key";
const ATTR_CITES = "custom-zotero-cites";
const ATTR_STYLE = "custom-zotero-style";
const ATTR_BIB = "custom-zotero-bib";
const ATTR_ANNOTATIONS = "custom-zotero-annotations";
const ATTR_LIBRARY_DATA = "custom-zotero-library-data";
const ATTR_BIBSNAP = "custom-zotero-bibsnap";
const ATTR_RELATED = "custom-zotero-related";
const ATTR_RELATED_LINK = "custom-zotero-related-link";
const ATTR_HOME = "custom-zotero-home";
const RELATION_TYPES = ["zotero-related", "manual", "citation", "shared-authors", "shared-tags", "shared-collections"];
const RELATION_LABEL_KEYS = {
    "zotero-related": "relationZotero",
    manual: "relationManual",
    citation: "relationCitation",
    "shared-authors": "relationAuthors",
    "shared-tags": "relationTags",
    "shared-collections": "relationCollections"
};

function relationKeysFromUris(uris) {
    const keys = [];
    (Array.isArray(uris) ? uris : []).forEach((uri) => {
        const match = /\/items\/([A-Za-z0-9]+)\/?$/.exec(String(uri || "").trim());
        if (match && !keys.includes(match[1])) keys.push(match[1]);
    });
    return keys;
}

function creatorTokens(item) {
    const tokens = new Set();
    ((item?.data?.creators) || []).forEach((creator) => {
        const name = cleanText(creator?.name) || [cleanText(creator?.lastName), cleanText(creator?.firstName)].filter(Boolean).join(" ");
        const normalized = name.toLocaleLowerCase().replace(/\s+/g, " ").trim();
        if (normalized) tokens.add(normalized);
    });
    return tokens;
}

function tagTokens(item) {
    const tokens = new Set();
    ((item?.data?.tags) || []).forEach((tag) => {
        const normalized = cleanText(typeof tag === "string" ? tag : tag?.tag).toLocaleLowerCase();
        if (normalized) tokens.add(normalized);
    });
    return tokens;
}

function collectionTokens(item) {
    const tokens = new Set();
    ((item?.data?.collections) || []).forEach((key) => {
        const normalized = cleanText(key);
        if (normalized) tokens.add(normalized);
    });
    return tokens;
}

function sharedTokens(left, right) {
    const shared = [];
    left.forEach((token) => { if (right.has(token)) shared.push(token); });
    return shared;
}

// 相似度候选：共同作者 / 共享关键词 / 共享分类，三类命中数之和达到阈值才算候选。
function buildSimilarityCandidates(item, items, threshold = 2) {
    const authors = creatorTokens(item);
    const tags = tagTokens(item);
    const collections = collectionTokens(item);
    const candidates = [];
    (items || []).forEach((candidate) => {
        if (!candidate?.key || candidate.key === item?.key) return;
        const sharedAuthors = sharedTokens(authors, creatorTokens(candidate));
        const sharedTags = sharedTokens(tags, tagTokens(candidate));
        const sharedCollections = sharedTokens(collections, collectionTokens(candidate));
        const score = sharedAuthors.length + sharedTags.length + sharedCollections.length;
        if (score < threshold) return;
        const types = [];
        if (sharedAuthors.length) types.push("shared-authors");
        if (sharedTags.length) types.push("shared-tags");
        if (sharedCollections.length) types.push("shared-collections");
        candidates.push({ key: candidate.key, types, score, shared: { authors: sharedAuthors, tags: sharedTags, collections: sharedCollections } });
    });
    return candidates;
}

// 每条关系都带来源类型；同一候选的多种来源合并成一条，分数累加，便于追溯。
function mergeRelationCandidates(groups) {
    const merged = new Map();
    (groups || []).forEach((group) => {
        (group?.candidates || []).forEach((candidate) => {
            if (!candidate?.key) return;
            const existing = merged.get(candidate.key) || { key: candidate.key, types: [], score: 0, shared: { authors: [], tags: [], collections: [] } };
            (candidate.types || []).forEach((type) => { if (!existing.types.includes(type)) existing.types.push(type); });
            existing.score += Number(candidate.score) || 0;
            for (const field of ["authors", "tags", "collections"]) {
                (candidate.shared?.[field] || []).forEach((token) => { if (!existing.shared[field].includes(token)) existing.shared[field].push(token); });
            }
            merged.set(candidate.key, existing);
        });
    });
    return [...merged.values()];
}

function sortAndLimitCandidates(candidates, limit = 5) {
    const rows = [...(candidates || [])];
    rows.sort((a, b) => (b.score - a.score) || a.key.localeCompare(b.key));
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 5;
    return rows.slice(0, max);
}

// 手动关联按绑定键（serverID:itemKey）成对保存，反向那一侧也必须落在绑定键命名空间里，
// 否则 manualRelationKeys() 查不到反向关系。
function normalizeManualRelations(raw) {
    const pairs = new Map();
    const add = (left, right) => {
        if (!left || !right || left === right) return;
        if (!pairs.has(left)) pairs.set(left, new Set());
        pairs.get(left).add(right);
    };
    const splitKey = (key) => {
        const index = key.lastIndexOf(":");
        return index > 0 ? { prefix: key.slice(0, index), item: key.slice(index + 1) } : { prefix: "", item: key };
    };
    if (raw && typeof raw === "object") {
        for (const [left, rights] of Object.entries(raw)) {
            const leftKey = cleanText(left);
            const leftParts = splitKey(leftKey);
            (Array.isArray(rights) ? rights : []).forEach((right) => {
                const rightItem = cleanText(right);
                if (!rightItem || rightItem === leftParts.item) return;
                add(leftKey, rightItem);
                add(leftParts.prefix ? `${leftParts.prefix}:${rightItem}` : rightItem, leftParts.item);
            });
        }
    }
    const result = {};
    [...pairs.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([left, rights]) => {
        result[left] = [...rights].sort();
    });
    return result;
}

const ATTR_READ_STATUS = "custom-zotero-read-status";
const ATTR_READ_PROGRESS = "custom-zotero-read-progress";
const READ_STATUSES = ["unread", "reading", "read", "shelved"];
// 失败提示不必停留 8 秒；用户下一次操作时也会主动收起。
const FAILURE_MESSAGE_MS = 3500;
const READING_PROGRESS_SETTINGS_TTL = 30000;
const READING_PROGRESS_ITEM_TTL = 15000;
const READING_PROGRESS_LIBRARY_TTL = 30000;
const READING_PROGRESS_TOTAL_MISS_TTL = 60000;
const READ_STATUS_LABEL_KEYS = {
    unread: "readStatusUnread",
    reading: "readStatusReading",
    read: "readStatusRead",
    shelved: "readStatusShelved"
};
const CITATION_FORMS = ["numeric", "author-date", "narrative"];
const CITATION_STYLES = [
    ["ieee", "IEEE"],
    ["apa", "APA 7"],
    ["china-national-standard-gb-t-7714-2015-numeric", "GB/T 7714 顺序编码"],
    ["china-national-standard-gb-t-7714-2015-author-date", "GB/T 7714 著者-出版年"],
    ["chicago-author-date", "Chicago 著者-出版年"],
    ["modern-language-association", "MLA"],
    ["nature", "Nature"],
    ["science", "Science"],
    ["acm", "ACM"],
    ["elsevier-with-harvard", "Elsevier Harvard"],
    ["turabian", "Turabian"]
];
const CITATION_LINK_BEHAVIORS = ["card", "ctrl", "always"];
const DEFAULT_HOME_TEMPLATE = "{{refreshButton}} · {{editButton}} · {{noteLink}} · 更新于 {{updatedAt}}\n\n# {{title}}\n\n{{metadataTable}}\n\n{{if abstract}}## 摘要\n\n{{abstract}}\n\n{{end}}{{if tags}}## 标签\n\n{{tagList}}\n\n{{end}}## 附件与同步状态\n\n{{attachmentTable}}\n\n> 打开首页时会自动从 Zotero 刷新；也可以点击上方的「刷新」。";
const DEFAULT_SETTINGS = {
    notebook: "",
    rootName: "Zotero",
    attachmentImportDir: "assets/zotero",
    autoImport: true,
    authorLimit: 0,
    librarySyncInterval: 0,
    noteSyncInterval: 0,
    syncMode: "incremental",
    workflowQueueEnabled: true,
    noteTemplate: "# {{title}}\n\n{{if authors}}**作者：** {{authors}}\n\n{{end}}{{if year}}**年份：** {{year}}\n\n{{end}}{{if DOI}}**DOI：** {{DOI}}\n\n{{end}}{{if abstract}}## 摘要\n\n{{abstract}}\n\n{{end}}{{range tags}}- {{.}}\n{{end}}",
    homeTemplate: DEFAULT_HOME_TEMPLATE,
    readingSyncEnabled: true,
    readingStartPercent: 1,
    readingDonePercent: 95,
    pdf2zhPath: "pdf2zh",
    translationSource: "en",
    translationTarget: "zh",
    translationConcurrency: 1,
    translationDualConcurrency: 4,
    translationSecretNames: [],
    translationBackend: "cli",
    translationServerUrl: "http://127.0.0.1:8890",
    translationServerEngine: "pdf2zh_next",
    translationServerService: "minimax",
    translationServerModel: "DeepSeek-Flash",
    translationServerReasoningEffort: "",
    translationServerApiUrl: "https://api.minimax.cn/v1",
    translationServerSecretName: "MINIMAX_API_KEY",
    citationStyle: "ieee",
    citationForm: "numeric",
    citationLinkBehavior: "card",
    bibliographyHeading: "auto",
    defaultPaperTags: "",
    citeKeyFormat: "",
    paperLibraries: ["文献数据库"],
    defaultPaperLibrary: "文献数据库",
    lastIntakeTime: "",
    onboardingCompleted: false,
    relatedMaxCandidates: 5,
    relatedSimilarityThreshold: 2,
    relatedWriteBack: false
};
const FALLBACK = {
    pluginName: "Zotero 笔记",
    library: "我的文库",
    refresh: "刷新文库",
    search: "搜索标题、作者、年份或标签",
    settings: "设置",
    notebook: "笔记存放笔记本",
    notebookTip: "论文文档将创建在所选笔记本的 Zotero 根文档下。",
    rootName: "根文档名称",
    rootNameTip: "默认是 Zotero；修改后，已有的论文笔记会自动迁移到新的根文档下。",
    autoImport: "启动时自动导入",
    autoImportTip: "自动读取 Zotero 文库索引，不会批量创建思源文档。",
    authorLimit: "作者显示数量",
    authorLimitTip: "文献列表中最多显示的作者数，超出的作者以“等”省略；0 表示不限制。",
    etAl: "等",
    librarySyncInterval: "文库自动同步间隔（分钟）",
    librarySyncIntervalTip: "每隔多少分钟自动从 Zotero 刷新文库索引；0 表示关闭自动同步。",
    noteSyncInterval: "Note 自动回传间隔（分钟）",
    noteSyncIntervalTip: "每隔多少分钟自动把内容有变化的 Note 回传到 Zotero；0 表示关闭。",
    syncMode: "文库同步方式",
    syncModeTip: "增量同步先比对 Zotero 本地版本号，只拉取有变化的条目并识别删除，大幅减少刷新耗时；全量同步每次拉取整个文库。",
    workflowQueueEnabled: "Kimi 研究导入队列",
    workflowQueueEnabledTip: "允许 Kimi Work 通过插件私有任务目录导入文献与 AI 内容；插件不会自行生成日报或覆盖冲突文档。",
    syncIncremental: "增量同步（推荐）",
    syncFull: "全量同步",
    testConnection: "测试 Zotero 连接",
    newNote: "新建笔记",
    openNote: "打开笔记",
    openHome: "打开首页",
    refreshMetadata: "刷新元数据",
    refreshFailed: "刷新元数据失败",
    itemUnavailable: "未从 Zotero 获取到条目数据",
    syncNote: "回传 Note",
    openZotero: "在 Zotero 中选中",
    uncategorized: "未分类条目",
    empty: "暂无文献，请点击刷新或检查 Zotero 连接。",
    loading: "正在从 Zotero 导入…",
    ready: "篇文献",
    cached: "缓存",
    stale: "已从 Zotero 移除",
    selectNotebook: "请先在插件设置中选择笔记本。",
    noAnnotations: "未找到 PDF 标注。",
    libraryManager: "文献库管理",
    newLibrary: "新建文献库",
    openLibrary: "打开",
    setDefaultLibrary: "设为默认",
    defaultLibrary: "默认",
    moveToLibrary: "移动到文献库",
    projectColumn: "所属项目",
    noteColumn: "备注",
    intakeTitle: "一键入库新文献",
    intakeConfirm: "入库",
    intakeNone: "没有新的文献需要入库。",
    intakeDone: "已入库",
    connectionSuccess: "Zotero 10+ 连接成功。",
    connectionFailed: "无法连接 Zotero 10+，请启动 Zotero 并在设置 → 高级中允许其他应用通信。",
    noteCreated: "论文文档和 Note 已创建。",
    metadataRefreshed: "元数据已刷新，Note 内容未修改。",
    syncPreview: "回传预览",
    syncPreviewTip: "以下为实际回传内容的渲染效果预览；下方列出上传后可能丢失的格式。",
    cancel: "取消",
    confirmSync: "确认回传",
    emptyNote: "Note 为空；继续回传会创建或更新为空笔记。",
    syncSuccess: "Note 已回传到 Zotero。",
    syncConflict: "Zotero 笔记已被其他操作修改。为避免覆盖，本次已停止；请处理冲突后重试。",
    authorizationDenied: "未获得 Zotero 写入授权。",
    unsupported: "部分内容未能转换",
    noTitle: "无标题",
    operationFailed: "操作失败",
    autoSyncDone: "Note 自动回传完成",
    migrationDone: "笔记迁移完成",
    migrationFailed: "失败",
    lossTitle: "上传后可能丢失的格式",
    lossNone: "未检测到可能丢失的格式。",
    lossMath: "数学公式（LaTeX）：公式渲染将丢失，仅保留源码文本",
    lossTaskList: "任务列表：勾选框将丢失，仅保留文字",
    lossEmbed: "嵌入内容（iframe、音视频等）：播放器将被移除",
    lossDetails: "折叠块：折叠交互将丢失，内容保留",
    lossHighlight: "高亮文本（==文字==）：高亮样式将丢失，文字保留",
    lossCodeHighlight: "代码块语法高亮：代码内容保留，高亮配色丢失",
    lossInlineStyle: "文字颜色等行内样式：样式将丢失，文字保留",
    lossImageStyle: "图片尺寸与对齐属性：仅保留图片本身与替代文字",
    lossIndent: "段落缩进：缩进样式将丢失，文字保留",
    lossBlockRef: "思源块引用与思源链接：在 Zotero 中无法跳转回思源",
    insertCitation: "插入文献引用",
    importAnnotations: "导入 PDF 标注",
    importAttachments: "导入附件到思源",
    attachmentImportDir: "附件导入目录",
    attachmentImportDirTip: "相对思源工作空间 data 目录的导入位置，默认 assets/zotero；附件按文献条目 key 分子目录存放，重复导入不会产生重复文件；不在 assets/ 下会自动放到 assets/ 下，越界路径会被拒绝并回退到默认值。",
    noAttachmentsToImport: "没有可导入的文件附件",
    openPdf: "在 Zotero 中打开 PDF",
    jumpToAnnotation: "跳回 PDF 标注…",
    openZoteroLink: "在 Zotero 中打开该链接",
    openInZotero: "在 Zotero 中打开",
    paperDatabase: "文献数据库",
    exportDocument: "导出文档",
    recoverNote: "恢复 Note",
    translatePdf: "翻译 PDF",
    citationFormNumeric: "数字式 [1]",
    citationFormAuthorDate: "作者-年份 (Author, 2020)",
    citationFormNarrative: "叙述式 Author (2020)",
    citationLinkBehavior: "引用链接点击行为",
    citationLinkBehaviorTip: "左键点击正文里的引用链接时：仅信息卡（不唤起 Zotero）、Ctrl+点击才跳，或始终跳 Zotero。Ctrl/Cmd+点击在任何模式下都直接唤起 Zotero。",
    citationLinkBehaviorCard: "仅信息卡（默认）",
    citationLinkBehaviorCtrl: "Ctrl+点击才跳",
    citationLinkBehaviorAlways: "始终跳 Zotero",
    annotationPickerTitle: "PDF 标注",
    openAnnotation: "打开标注",
    openAttachmentPdf: "打开 PDF",
    noPdfAttachment: "未找到 PDF 附件。",
    noBoundDocument: "当前文档没有绑定 Zotero 文献。",
    openPaperPdf: "打开本篇 PDF",
    exportContent: "导出引用或当前文档",
    bibliographyHeading: "参考文献",
    undoCitation: "撤销上一次引用操作",
    editCitation: "编辑此引用",
    citationForm: "引用形态",
    citationStyle: "引用样式",
    locateCitation: "定位到文末条目",
    refreshCitations: "刷新本篇引用",
    environmentCheck: "环境自检",
    replayOnboarding: "重新播放使用引导",
    noCitationFound: "没有找到引用",
    citationMissingItem: "该条目已不在 Zotero 文库中",
    readStatus: "阅读状态",
    readStatusUnset: "未设置",
    readProgressUnset: "未设置",
    readingSyncEnabled: "自动同步阅读进度",
    readingSyncEnabledTip: "打开论文首页、打开笔记或刷新 Dock 列表时，从 Zotero 读取最近阅读页码并换算成百分比，自动更新阅读状态与进度；Zotero 不可达或没有可靠进度时保持原值，不会用 0 或空值覆盖。",
    readingStartPercent: "进入「在读」的进度阈值（%）",
    readingStartPercentTip: "进度达到该百分比且未达到已读阈值时标记为在读；0% 始终为未读。需不大于已读阈值。",
    readingDonePercent: "进入「已读」的进度阈值（%）",
    readingDonePercentTip: "进度达到该百分比时标记为已读。自动同步得到的有效进度会覆盖手动设置；关闭自动同步或 Zotero 无可靠进度时保留手动设置。",
    readStatusUnread: "未读",
    readStatusReading: "在读",
    readStatusRead: "已读",
    readStatusShelved: "搁置",
    readProgress: "阅读进度",
    readProgressHint: "进度 0–100；留 0 表示尚未开始。",
    readFilter: "状态筛选",
    readFilterAll: "全部",
    setReadState: "设置阅读状态…",
    batchSetReadState: "批量设置状态",
    readStateSaved: "已更新阅读状态",
    readStatePendingDoc: "篇尚未绑定论文页，先存在插件缓存",
    selectItem: "选择此文献",
    selectedCount: "已选文献",
    more: "更多",
    moreItemActions: "更多文献操作",
    readingStatistics: "阅读统计",
    statsTotals: "总量",
    statsLibraryItems: "文库条目",
    statsBoundNotes: "已绑定论文页",
    statsPaperDocs: "实际论文页文档",
    statsPdfItems: "含 PDF 附件的条目",
    statsAnnotations: "PDF 标注",
    statsCitedItems: "被引用的文献",
    statsCitationLinks: "引用链接总数",
    statsStatusDistribution: "阅读状态分布",
    statsRecentActivity: "近期行为",
    statsActivityNoteCreated: "新建笔记",
    statsActivityNoteSynced: "回传 Note",
    statsActivityAnnotations: "导入标注",
    statsActivityTranslation: "翻译 PDF",
    statsActivityNote: "行为读记只保存在插件私有存储里，不会写进你的笔记本。",
    statsCitationHeat: "引用热度",
    statsNoCitations: "正文里还没有引用链接。",
    statsCrossCheck: "核对口径",
    statsCrossCheckTip: "「实际论文页文档」是思源里 Zotero 根文档下的论文页数量，应与「已绑定论文页」一致；「含 PDF 附件的条目」只统计带本地文件的 PDF，链接型附件不计，取自本地文库缓存，点「刷新文库」后更新。",
    statsExportCsv: "导出统计 CSV",
    statsExported: "统计已导出",
    insertUnavailable: "当前思源版本的编辑器没有可用的插入接口。",
    openDocumentFirst: "请先打开一篇文档再插入引用。",
    selectCitationFirst: "请先在列表里勾选至少一篇文献，再点插入。",
    relatedTab: "相关文献",
    relatedTitle: "相关文献",
    relatedOpen: "相关文献…",
    relatedRefresh: "刷新相关文献",
    relatedAdd: "添加关联",
    relatedEmpty: "暂无相关文献。",
    relatedMaxCandidates: "相关文献候选上限",
    relatedMaxCandidatesTip: "论文页与 Note 的「相关文献」区最多列出多少条候选。",
    relatedSimilarityThreshold: "相似度阈值",
    relatedSimilarityThresholdTip: "共同作者、共享关键词、共享分类的命中数之和达到该值才算候选。",
    relatedWriteBack: "回写 Zotero related",
    relatedWriteBackTip: "默认关闭。开启后会把手动关联写回 Zotero 条目的 related 字段，冲突时报告而不覆盖。",
    relationZotero: "Zotero 关联",
    relationManual: "手动关联",
    relationCitation: "同篇引用",
    relationAuthors: "共同作者",
    relationTags: "共享关键词",
    relationCollections: "共享分类",
    relationLink: "关联",
    relatedSaved: "已更新相关文献",
    relatedConflict: "关联块已被手动修改，未覆盖。",
    relatedWriteBackConflict: "关联已保存，但回写 Zotero 时发现条目已被修改，未覆盖。",
    relatedWriteBackFailed: "关联已保存，但回写 Zotero 失败，请检查写入密钥与 Zotero 连接。",
    save: "保存",
    importSuccess: "文库导入完成",
    openParentFirst: "请先创建论文笔记。",
    openNotePicker: "创建或打开 Zotero Note",
    openZoteroDock: "打开 Zotero 文库",
    syncConnectedCitations: "统一多页引用",
    importPapers: "导入文献",
    advancedImport: "检索或导入 PDF",
    checkZoteroConnection: "检查 Zotero 连接",
    openZoteroSettings: "打开 Zotero 笔记设置",
    editItem: "编辑条目…",
    deleteItem: "删除条目…",
    editItemTitle: "编辑 Zotero 条目",
    editLoading: "正在从 Zotero 读取条目…",
    editLoadFailed: "读取条目失败",
    editFieldTitle: "标题",
    editFieldAuthors: "作者",
    editFieldDate: "日期 / 年份",
    editFieldJournal: "期刊",
    editFieldProceedings: "会议论文集",
    editFieldBookTitle: "书名",
    editFieldUniversity: "授予单位",
    editFieldInstitution: "机构",
    editFieldPublisher: "出版社",
    editFieldPlace: "出版地",
    editFieldVolume: "卷",
    editFieldIssue: "期",
    editFieldPages: "页码",
    editFieldDOI: "DOI",
    editFieldISSN: "ISSN",
    editFieldISBN: "ISBN",
    editFieldURL: "链接",
    editFieldLanguage: "语言",
    editFieldAbstract: "摘要",
    editFieldTags: "标签",
    editAuthorsHint: "每行一位作者：姓, 名；没有逗号时整行作为单字段姓名。",
    editTagsHint: "多个标签用逗号分隔。",
    editConflictTitle: "Zotero 侧条目已被修改",
    editConflictDetail: "为避免覆盖别人在 Zotero 里的修改，本次没有保存。你可以重新加载最新数据，或保留当前修改稍后处理。",
    editReloadLatest: "重新加载最新数据",
    editKeepMine: "保留我的修改",
    editNoChanges: "没有需要保存的修改。",
    itemSaved: "已写回 Zotero",
    editFailed: "写回 Zotero 失败",
    deleteItemTitle: "永久删除 Zotero 条目",
    deletePermanentTitle: "永久删除，无法恢复",
    deletePermanentDetail: "Zotero 本地删除会直接移除条目，不会进入回收站。",
    deleteKeepsSiyuan: "会一并永久删除 Zotero 侧的附件与子条目；思源里的论文首页与笔记页会保留，只在论文首页受管区标注「Zotero 条目已删除」。",
    deleteTargetItem: "要删除的条目",
    deleteChildrenKnown: "将连带删除 Zotero 侧的附件 {attachments} 个、子条目（笔记等）{notes} 个。",
    deleteChildrenUnknown: "将连带删除 Zotero 侧的附件与子条目（如有）。",
    deleteConfirmCheck: "我确认要在 Zotero 中永久删除该条目及其附件与子条目，并知悉此操作不可恢复",
    deleteConfirmTitleLabel: "请输入条目标题以确认永久删除",
    deleteConfirmButton: "永久删除",
    deleteFailed: "删除失败",
    deleteConflict: "Zotero 侧条目已被修改，未执行删除；请取消后重新打开并确认最新版本。",
    itemDeleted: "已永久删除 Zotero 条目",
    deleteMissingVersion: "无法取得 Zotero 条目版本，已停止删除。",
    deletedHomepageNotice: "Zotero 条目已删除",
    deletedHomepageDetail: "该条目已从 Zotero 永久删除；思源中的论文首页与笔记内容已保留。",
    relatedRemove: "移除关联",
    relatedRemoved: "已移除关联",
    resourcePage: "资源页",
    resourceTabItems: "条目",
    resourceTabAttachments: "附件",
    resourceTabNotes: "笔记",
    resourceSelectAll: "全选",
    resourceSelectClear: "清空",
    resourceSelected: "已选",
    resourceImported: "已导入",
    resourceNotImported: "未导入",
    resourceLinkOnly: "仅链接，不可导入",
    resourceTranslated: "译稿",
    resourceNoteHome: "论文首页",
    resourceNotePage: "笔记页",
    resourceDeletedItem: "Zotero 条目已删除",
    resourceEmptyItems: "暂无文献条目。",
    resourceEmptyAttachments: "暂无 Zotero 附件。",
    resourceEmptyNotes: "暂无思源里的论文首页或笔记页。",
    resourceClose: "关闭",
    resourceImportPreparing: "正在准备导入…",
    resourceImportProgress: "正在导入 {current}/{total}：{name}",
    resourceImportDone: "导入完成",
    resourceImportSuccess: "成功",
    resourceImportSkipped: "跳过",
    resourceImportFailed: "失败",
    resourceRefreshSummary: "刷新元数据：成功 {success}，跳过 {skipped}，失败 {failed}",
    resourceOpenFailed: "有 {count} 篇文献打开失败",
    deleteBatchTarget: "将永久删除以下 {count} 个条目：",
    deleteBatchConfirmCheck: "我确认要在 Zotero 中永久删除以上 {count} 个条目及其附件与子条目，并知悉此操作不可恢复",
    deleteBatchConfirmPhrase: "永久删除 {count} 个条目",
    deleteBatchConfirmTitleLabel: "请输入「{phrase}」以确认永久删除",
    deleteBatchDeleted: "已永久删除 Zotero 条目 {count} 个",
    deleteRunning: "正在删除…",
    deletePartialTitle: "部分删除未完成",
    deletePartialFailure: "已删除 {deleted} 个条目；{title}（{key}）未删除：{reason}"
};
const PLUGIN_ICONS = `
<symbol id="zoteroNotesIconNote" viewBox="0 0 16 16"><path d="M4 1.5h5.3L13 5.2v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.3 1.5V5.2H13" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M5.8 11.4h4.4M5.8 8.7h4.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></symbol>
<symbol id="zoteroNotesIconRefresh" viewBox="0 0 16 16"><path d="M13.4 8a5.4 5.4 0 1 1-1.58-3.82" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M13.6 1.7v2.8h-2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="zoteroNotesIconUpload" viewBox="0 0 16 16"><path d="M8 10.4V3.4M5 6.4l3-3 3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.6 10.8v1.7a1 1 0 0 0 1 1h8.8a1 1 0 0 0 1-1v-1.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></symbol>
<symbol id="zoteroNotesIconZotero" viewBox="0 0 16 16"><path d="M3.2 2.5h9.6v1.9L7 12.4h5.8v1.9H3.2v-1.9L9 4.4H3.2z" fill="currentColor"/></symbol>
<symbol id="zoteroNotesIconPdf" viewBox="0 0 16 16"><path d="M3.2 1.8h6l3.6 3.6v8.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.2 1.8v3.6h3.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M4.9 12.8V8.3h1.4a1.15 1.15 0 0 1 0 2.3H4.9" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="zoteroNotesIconAnnotation" viewBox="0 0 16 16"><path d="M3.1 12.9l.9-3.1 6.6-6.6a1.2 1.2 0 0 1 1.7 0l.5.5a1.2 1.2 0 0 1 0 1.7L6.2 12z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.8 4l2.2 2.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M3.1 12.9l3.1-.9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></symbol>`;

function element(tag, className, content) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (content !== undefined && content !== null) result.textContent = String(content);
    return result;
}

// 宿主菜单项的图标是 <use xlink:href="#iconX">；宿主没有 iconNote/iconZotero/iconText，
// 这三个改用插件自带的 symbol 或语义相近的宿主图标，否则补进菜单的入口会没有图标。
const MENU_ICON_ALIASES = {
    iconNote: "zoteroNotesIconNote",
    iconZotero: "zoteroNotesIconZotero",
    iconText: "iconFont",
    iconTrash: "iconTrashcan"
};

function resolveMenuIcon(icon) {
    const name = String(icon || "").trim().replace(/^#/, "");
    if (!name) return "";
    return MENU_ICON_ALIASES[name] || name;
}

function menuIconHref(icon) {
    const name = resolveMenuIcon(icon);
    return name ? `#${name}` : "";
}

// 阅读状态由插件侧维护（Zotero 没有这个概念）：状态是枚举，进度是 0–100 的整数。
// 落点以论文页文档属性为准，插件私有存储只做缓存。
function normalizeReadStatus(value) {
    const raw = cleanText(value).toLocaleLowerCase();
    return READ_STATUSES.includes(raw) ? raw : "";
}

function normalizeReadProgress(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    if (!text) return null;
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) return null;
    return Math.min(100, Math.max(0, Math.round(numeric)));
}

function readStateFromAttrs(attrs) {
    return {
        status: normalizeReadStatus(attrs?.[ATTR_READ_STATUS]),
        progress: normalizeReadProgress(attrs?.[ATTR_READ_PROGRESS])
    };
}

function normalizeReadingStateCache(raw) {
    const result = {};
    // 缓存文件损坏成数组时不能按索引生成 "0"/"1" 这样的假键。
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
    for (const [key, value] of Object.entries(raw)) {
        if (!key || !value || typeof value !== "object") continue;
        result[key] = {
            status: normalizeReadStatus(value.status),
            progress: normalizeReadProgress(value.progress),
            updatedAt: Number(value.updatedAt) || 0
        };
    }
    return result;
}

// Zotero 不存百分比：按 (lastPageIndex + 1) / totalPages 四舍五入得到 0–100。
// lastPageIndex 是 0 起始的页索引，totalPages 来自 Zotero 自己的全文索引元数据。
function computeReadingProgress(lastPageIndex, totalPages) {
    if (lastPageIndex === null || lastPageIndex === undefined || lastPageIndex === "") return null;
    if (totalPages === null || totalPages === undefined || totalPages === "") return null;
    const index = Number(lastPageIndex);
    const total = Number(totalPages);
    if (!Number.isFinite(index) || !Number.isFinite(total)) return null;
    if (!Number.isInteger(index) || !Number.isInteger(total)) return null;
    if (index < 0 || total < 1) return null;
    const page = Math.min(total, index + 1);
    return Math.min(100, Math.max(0, Math.round((page / total) * 100)));
}

function deriveReadStatusFromProgress(progress, settings) {
    const value = normalizeReadProgress(progress);
    if (value === null) return "";
    if (value <= 0) return "unread";
    const done = clampInteger(settings?.readingDonePercent, 1, 100, DEFAULT_SETTINGS.readingDonePercent);
    const start = Math.min(clampInteger(settings?.readingStartPercent, 1, 100, DEFAULT_SETTINGS.readingStartPercent), done);
    if (value >= done) return "read";
    if (value >= start) return "reading";
    return "unread";
}

// /settings 里只有 lastPageIndex_u_<附件 key>（PDF 为数字页索引，EPUB 为 CFI 字符串）是可信的阅读进度来源。
function parseLastPageIndexSettings(raw) {
    let payload = raw;
    if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch { return new Map(); }
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload) && payload.data && typeof payload.data === "object") {
        const hasDirect = Object.keys(payload).some((name) => /^lastPageIndex_[ug]_/.test(name));
        if (!hasDirect) payload = payload.data;
    }
    const result = new Map();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return result;
    for (const [name, entry] of Object.entries(payload)) {
        const match = /^lastPageIndex_[ug]_([A-Za-z0-9]+)$/.exec(String(name));
        if (!match) continue;
        const value = entry && typeof entry === "object" && !Array.isArray(entry) && Object.prototype.hasOwnProperty.call(entry, "value")
            ? entry.value
            : entry;
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) result.set(match[1], Math.floor(value));
        else if (typeof value === "string" && /^\d+$/.test(value.trim())) result.set(match[1], Number(value.trim()));
    }
    return result;
}

const ACTIVITY_TYPES = ["note-created", "note-synced", "annotations-imported", "translation"];
const ACTIVITY_LABEL_KEYS = {
    "note-created": "statsActivityNoteCreated",
    "note-synced": "statsActivityNoteSynced",
    "annotations-imported": "statsActivityAnnotations",
    translation: "statsActivityTranslation"
};
const ACTIVITY_RETENTION_DAYS = 90;
const ACTIVITY_WINDOW_DAYS = 30;
const CITATION_LINK_SOURCE = "zotero:\\/\\/select\\/library\\/items\\/([A-Za-z0-9]+)";
const CITATION_LINK_HREF = /\]\((zotero:\/\/select\/library\/items\/[^)\s]+)\)/g;

function isEscapedAt(text, index) {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) backslashes += 1;
    return backslashes % 2 === 1;
}

// 引用链接的标签里可能带方括号：数字形态在 kramdown 与导出 Markdown 里写成 [\[1\]]，重编号时又写成 [[1]]。
// 旧的 \[([^\]\n]*)\]\(…\) 两种都匹配不到，而且会把同一行里相邻的两个链接并成一个。
// 这里先定位 ](zotero://…) 再向前按括号配对找标签起点，标签内的转义方括号不参与配对。
function findCitationLabelStart(text, closeIndex) {
    let depth = 1;
    for (let i = closeIndex - 1; i >= 0; i -= 1) {
        const char = text[i];
        if (char === "\n") return -1;
        if ((char === "]" || char === "[") && !isEscapedAt(text, i)) {
            depth += char === "]" ? 1 : -1;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function findCitationLinks(markdown) {
    const text = String(markdown || "");
    const links = [];
    const pattern = new RegExp(CITATION_LINK_HREF.source, "g");
    let match;
    while ((match = pattern.exec(text))) {
        const closeIndex = match.index;
        const openIndex = findCitationLabelStart(text, closeIndex);
        if (openIndex < 0) continue;
        links.push({
            start: openIndex,
            end: closeIndex + match[0].length,
            label: text.slice(openIndex + 1, closeIndex),
            href: match[1]
        });
    }
    return links;
}

function unescapeCitationLabel(label) {
    return String(label || "").replace(/\\(.)/g, "$1");
}

// 逐个替换链接；replacer 返回 null 表示保持原样。从后往前替换，前面的偏移才不会变。
function replaceCitationLinks(markdown, replacer) {
    const text = String(markdown || "");
    const links = findCitationLinks(text);
    let result = text;
    for (let i = links.length - 1; i >= 0; i -= 1) {
        const link = links[i];
        const replacement = replacer(link);
        if (replacement === null || replacement === undefined) continue;
        result = result.slice(0, link.start) + replacement + result.slice(link.end);
    }
    return result;
}

function normalizeActivityLog(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((entry) => entry && typeof entry === "object" && ACTIVITY_TYPES.includes(entry.type) && Number.isFinite(Number(entry.at)))
        .map((entry) => ({ type: entry.type, at: Number(entry.at) }));
}

function pruneActivityLog(entries, now, retentionDays = ACTIVITY_RETENTION_DAYS) {
    const cutoff = now - retentionDays * 86400000;
    return normalizeActivityLog(entries).filter((entry) => entry.at >= cutoff);
}

function summarizeActivity(entries, now, windowDays = ACTIVITY_WINDOW_DAYS) {
    const since = now - windowDays * 86400000;
    const counts = {};
    ACTIVITY_TYPES.forEach((type) => { counts[type] = 0; });
    normalizeActivityLog(entries).forEach((entry) => {
        if (entry.at >= since && entry.at <= now) counts[entry.type] += 1;
    });
    const total = ACTIVITY_TYPES.reduce((sum, type) => sum + counts[type], 0);
    return { windowDays, since, counts, total };
}

function summarizeReadStatus(items, stateOf) {
    const counts = { unread: 0, reading: 0, read: 0, shelved: 0, unset: 0 };
    const rows = Array.isArray(items) ? items : [];
    rows.forEach((item) => {
        const status = normalizeReadStatus(stateOf ? stateOf(item.key) : "");
        if (status) counts[status] += 1;
        else counts.unset += 1;
    });
    return { ...counts, total: rows.length };
}

function countCitationKeys(markdowns) {
    const counts = {};
    const pattern = new RegExp(CITATION_LINK_SOURCE, "g");
    (Array.isArray(markdowns) ? markdowns : []).forEach((markdown) => {
        const text = String(markdown || "");
        pattern.lastIndex = 0;
        let match = pattern.exec(text);
        while (match) {
            counts[match[1]] = (counts[match[1]] || 0) + 1;
            match = pattern.exec(text);
        }
    });
    return counts;
}

function csvCell(value) {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildStatisticsCsv(rows) {
    const lines = [["分类", "指标", "数值"].join(",")];
    (Array.isArray(rows) ? rows : []).forEach((row) => lines.push(row.map(csvCell).join(",")));
    return `${lines.join("\n")}\n`;
}

function statisticsExportPath(now = Date.now()) {
    const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
    return `/data/storage/petal/${PLUGIN_NAME}/exports/reading-stats-${stamp}.csv`;
}

function escapeHTML(value) {
    const text = value === null || value === undefined ? "" : String(value);
    return text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

function sqlQuote(value) {
    return String(value === null || value === undefined ? "" : value).replace(/'/g, "''");
}

function readStateAttrs(state) {
    return {
        [ATTR_READ_STATUS]: state?.status || "",
        [ATTR_READ_PROGRESS]: state?.progress === null || state?.progress === undefined ? "" : String(state.progress)
    };
}

function errorMessage(error) {
    if (error instanceof Error) return error.message;
    return String(error || "Unknown error");
}

function cleanText(value) {
    return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
}

const PDF2ZH_SERVER_ERROR_MESSAGES = {
    API_CONFIG_MISSING: "翻译服务缺少必填配置（密钥或接口地址），请检查插件翻译设置与思源密钥库。",
    API_AUTH_FAILED: "翻译服务认证失败：模型服务商拒绝了 API 密钥，请检查思源密钥库中的密钥是否正确。",
    API_MODEL_REQUIRED: "翻译服务缺少模型名称，请在插件设置的「翻译」中填写模型。",
    API_URL_INVALID: "翻译服务接口地址无效，请在插件设置的「翻译」中填写有效的 http/https 地址。"
};

function pdf2zhServerTargetLang(value) {
    const raw = cleanText(value);
    const normalized = raw.toLowerCase();
    if (!normalized || normalized === "zh" || normalized === "zh-cn" || normalized === "zh_cn") return "zh-CN";
    if (normalized === "zh-tw" || normalized === "zh_tw") return "zh-TW";
    return raw;
}

function translationAbortError(message = "翻译已取消") {
    const error = new Error(message);
    error.name = "AbortError";
    return error;
}

// 附件导入目录相对于思源工作空间的 data 目录。规范化后必须落在 assets/ 下，
// 这样返回的路径就是思源可直接引用的 assets 相对路径；任何越界写法回退到默认目录。
function normalizeAttachmentImportDir(value) {
    const fallback = DEFAULT_ATTACHMENT_IMPORT_DIR;
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return fallback;
    const normalized = raw.replace(/\\/g, "/");
    if (/^[A-Za-z]:(?:\/|$)/.test(normalized) || normalized.startsWith("//")) return fallback;
    const segments = [];
    for (const part of normalized.split("/")) {
        let segment = part.trim();
        if (!segment || segment === ".") continue;
        if (segment === "..") return fallback;
        segment = segment.replace(/[. ]+$/g, "");
        if (!segment) continue;
        if (segment === "..") return fallback;
        if (/[<>:"|?*\u0000-\u001f]/.test(segment)) return fallback;
        segments.push(segment);
    }
    if (!segments.length) return fallback;
    if (segments[0].toLowerCase() !== "assets") segments.unshift("assets");
    return segments.join("/");
}

function safeAttachmentFilename(filename, fallback = "attachment") {
    const raw = String(filename || "").replace(/\\/g, "/");
    let base = raw.split("/").filter(Boolean).pop() || "";
    base = base.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/g, "");
    if (!base || base === "." || base === "..") base = fallback;
    if (base.length > 160) {
        const dot = base.lastIndexOf(".");
        const ext = dot > 0 && base.length - dot <= 12 ? base.slice(dot) : "";
        base = base.slice(0, 160 - ext.length) + ext;
    }
    return base;
}

function safePathSegment(value, fallback = "item") {
    const segment = String(value || "").trim()
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replace(/^\.+/, "")
        .replace(/[. ]+$/g, "");
    if (!segment || segment === "." || segment === "..") return fallback;
    return segment.slice(0, 80);
}

function attachmentMarkdownLink(assetPath, filename) {
    const label = String(filename || String(assetPath || "").split("/").pop() || "attachment")
        .replace(/\\/g, "\\\\")
        .replace(/\[/g, "\\[")
        .replace(/\]/g, "\\]");
    const target = String(assetPath || "").replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
    return `[${label}](${target})`;
}

function normalizeAttachmentLedger(raw) {
    const entries = {};
    const source = raw && typeof raw === "object" && raw.entries && typeof raw.entries === "object" ? raw.entries : {};
    for (const [key, entry] of Object.entries(source)) {
        if (!entry || typeof entry !== "object") continue;
        const assetPath = cleanText(entry.assetPath).replace(/\\/g, "/").replace(/^\/+/, "");
        const attachmentKey = cleanText(entry.attachmentKey);
        if (!assetPath || !attachmentKey) continue;
        entries[key] = {
            attachmentKey,
            itemKey: cleanText(entry.itemKey),
            serverID: cleanText(entry.serverID),
            assetPath,
            filename: cleanText(entry.filename) || assetPath.split("/").pop(),
            importedFilename: cleanText(entry.importedFilename) || assetPath.split("/").pop(),
            size: Number(entry.size) || 0,
            hash: cleanText(entry.hash),
            sourceModified: Number(entry.sourceModified) || 0,
            importedAt: Number(entry.importedAt) || 0,
            translation: entry.translation === true
        };
    }
    return { version: 1, entries };
}

function homeManagedMarkdown(markdown) {
    return `{{{row\n${String(markdown || "").trim()}\n}}}`;
}

function isLegacyHomepageBlocks(blocks, item) {
    const list = (Array.isArray(blocks) ? blocks : []).filter(Boolean);
    if (!list.length) return false;
    const type = (block) => cleanText(block.type);
    const markdown = (block) => String(block.markdown || "").trim();
    const plain = (block) => String(block.content || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
    const isHeading = (block, text) => type(block) === "h" && markdown(block).replace(/^#+\s*/, "").trim() === text;
    let index = 0;
    if (index < list.length && type(list[index]) === "p" && /^\[Note\]\(siyuan:\/\/blocks\/[^)]+\)$/.test(markdown(list[index]))) index += 1;
    if (index >= list.length || !isHeading(list[index], "基本信息")) return false;
    index += 1;
    const quote = list[index];
    if (!quote || type(quote) !== "b") return false;
    const quoteLines = markdown(quote).split("\n").map((line) => line.trim()).filter(Boolean);
    const labels = ["标题", "作者", "年份", "期刊", "DOI"];
    if (quoteLines.length !== labels.length) return false;
    if (!labels.every((label, i) => new RegExp(`^> - \\*\\*${label}：\\*\\*`).test(quoteLines[i]))) return false;
    index += 1;
    if (index >= list.length || !isHeading(list[index], "概要")) return false;
    index += 1;
    const abstractBlocks = [];
    while (index < list.length && type(list[index]) === "p") {
        abstractBlocks.push(list[index]);
        index += 1;
    }
    const expectedAbstract = cleanText(item?.data?.abstractNote || "").replace(/\s+/g, " ").trim();
    const actualAbstract = abstractBlocks.map(plain).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    if (expectedAbstract !== actualAbstract) return false;
    if (index >= list.length || !isHeading(list[index], "标签")) return false;
    index += 1;
    if (index < list.length && type(list[index]) === "l") index += 1;
    if (index >= list.length || !isHeading(list[index], "文件")) return false;
    index += 1;
    const table = list[index];
    if (!table || type(table) !== "t") return false;
    const tableHead = markdown(table).split("\n")[0].replace(/\s+/g, "");
    if (tableHead !== "|文件名|本地绝对路径|在Zotero中选中附件|在Zotero中直接打开|") return false;
    index += 1;
    return index === list.length;
}

function normalizeDocMarkdown(markdown) {
    // 思源导出会附加 YAML 头、文档标题、脚注定义，并把表格/下划线重新排版；
    // 这里统一去掉这些导出痕迹，只比较正文语义，供「旧首页是否纯插件生成」判断使用。
    let text = String(markdown || "")
        .replace(/\r\n/g, "\n")
        .replace(/[\u200b\ufeff]/g, "");
    let title = "";
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(text);
    if (frontMatter) {
        const titleMatch = /^title:\s*(.+?)\s*$/m.exec(frontMatter[1]);
        if (titleMatch) title = titleMatch[1];
        text = text.slice(frontMatter[0].length);
    }
    const lines = [];
    let inFootnote = false;
    for (const line of text.split("\n")) {
        if (/^\[\^[^\]]+\]:/.test(line)) {
            inFootnote = true;
            continue;
        }
        if (inFootnote) {
            if (/^\s+\S/.test(line) || !line.trim()) continue;
            inFootnote = false;
        }
        lines.push(line);
    }
    let normalized = lines.map((line) => line.replace(/\[\^[^\]]+\]/g, "")).join("\n");
    if (title) {
        const trimmed = normalized.replace(/^\n+/, "");
        const heading = `# ${title}`;
        if (trimmed === heading) normalized = "";
        else if (trimmed.startsWith(`${heading}\n`)) normalized = trimmed.slice(heading.length + 1);
        else normalized = trimmed;
    }
    normalized = normalized
        .replace(/\\([\\`*_{}\[\]()#+\-.!|>~])/g, "$1")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
    return normalized
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => {
            if (!line) return false;
            return !(/^\|?[\s:|-]+\|?$/.test(line) && line.includes("-"));
        })
        .map((line) => {
            if (line.startsWith("|") && line.endsWith("|")) {
                return `|${line.slice(1, -1).split("|").map((cell) => cell.trim().replace(/\s+/g, " ")).join("|")}|`;
            }
            return line.replace(/\s+/g, " ");
        })
        .join("\n");
}

function formatByteSize(value) {
    const bytes = Number(value) || 0;
    if (bytes <= 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatLocalTimestamp(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function filePathFromZoteroUrl(raw) {
    const value = String(raw || "").trim();
    if (!value) return "";
    if (!/^file:\/\//i.test(value)) return value;
    try {
        let filePath = decodeURIComponent(new URL(value).pathname).replace(/^\/+/, "");
        if (!/^[A-Za-z]:\//.test(filePath) && /^file:\/\/\//i.test(value)) filePath = `/${filePath}`.replace(/^\/\//, "/");
        return filePath;
    } catch {
        return value.replace(/^file:\/\//i, "");
    }
}

// 轻量 PDF 页数估算：优先读 /Type /Pages 下的 /Count，读不到就数 /Type /Page 对象数。
// 只用于首页展示，解析失败返回 0（显示为「-」），不阻塞元数据刷新。
function pdfPageCountFromBytes(bytes) {
    if (!bytes || !bytes.byteLength) return 0;
    const limit = Math.min(bytes.byteLength, 64 * 1024 * 1024);
    const text = new TextDecoder("latin1").decode(bytes.subarray(0, limit));
    let pages = 0;
    for (const match of text.matchAll(/\/Type\s*\/Pages\b([\s\S]{0,400}?)\/Count\s+(\d+)/g)) {
        pages = Math.max(pages, Number(match[2]) || 0);
    }
    if (pages) return pages;
    for (const match of text.matchAll(/\/Count\s+(\d+)[\s\S]{0,400}?\/Type\s*\/Pages\b/g)) {
        pages = Math.max(pages, Number(match[1]) || 0);
    }
    if (pages) return pages;
    const singles = [...text.matchAll(/\/Type\s*\/Page(?!s)\b/g)].length;
    return singles > 0 ? singles : 0;
}

function isTranslationFilename(value) {
    const text = String(value || "").toLowerCase();
    if (!text) return false;
    if (/(?:-mono|-dual)\.pdf$/i.test(text.trim())) return true;
    if (/\.zh(?:-cn)?\.pdf$/i.test(text.trim())) return true;
    return /[\._-]zh(?:-cn)?[\._-]/.test(text) && /\.pdf/.test(text);
}

function markdownText(value) {
    return cleanText(value)
        .replace(/\\/g, "\\\\")
        .replace(/([`*_[\]<>])/g, "\\$1")
        .replace(/\r?\n/g, " ");
}

function tableText(value) {
    return markdownText(value).replace(/\|/g, "\\|");
}

function markdownLinkText(value) {
    return tableText(value);
}

function safeDocumentTitle(value, itemKey) {
    const title = cleanText(value)
        .replace(/[\\/:*?"<>|]/g, " - ")
        .replace(/\s+/g, " ")
        .replace(/[. ]+$/g, "")
        .slice(0, 160)
        .trim();
    return title || `Untitled ${itemKey}`;
}

function clampInteger(value, min, max, fallback) {
    const number = Number.parseInt(value, 10);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

function authorList(item) {
    return (item?.data?.creators || [])
        .filter((creator) => !creator.creatorType || creator.creatorType === "author")
        .map((creator) => cleanText(creator.name) || cleanText(`${creator.firstName || ""} ${creator.lastName || ""}`))
        .filter(Boolean);
}

function itemTitle(item) {
    return cleanText(item?.data?.title) || cleanText(item?.meta?.creatorSummary) || item?.key || "Untitled";
}

function itemYear(item) {
    const match = cleanText(item?.data?.date).match(/(?:19|20)\d{2}/);
    return match ? match[0] : "";
}

const ITEM_EDITOR_FIELDS = [
    { key: "title", labelKey: "editFieldTitle", kind: "text" },
    { key: "creators", labelKey: "editFieldAuthors", kind: "creators" },
    { key: "date", labelKey: "editFieldDate", kind: "text" },
    { key: "publicationTitle", labelKey: "editFieldJournal", kind: "text" },
    { key: "proceedingsTitle", labelKey: "editFieldProceedings", kind: "text" },
    { key: "bookTitle", labelKey: "editFieldBookTitle", kind: "text" },
    { key: "university", labelKey: "editFieldUniversity", kind: "text" },
    { key: "institution", labelKey: "editFieldInstitution", kind: "text" },
    { key: "publisher", labelKey: "editFieldPublisher", kind: "text" },
    { key: "place", labelKey: "editFieldPlace", kind: "text" },
    { key: "volume", labelKey: "editFieldVolume", kind: "text" },
    { key: "issue", labelKey: "editFieldIssue", kind: "text" },
    { key: "pages", labelKey: "editFieldPages", kind: "text" },
    { key: "DOI", labelKey: "editFieldDOI", kind: "text" },
    { key: "ISSN", labelKey: "editFieldISSN", kind: "text" },
    { key: "ISBN", labelKey: "editFieldISBN", kind: "text" },
    { key: "url", labelKey: "editFieldURL", kind: "text" },
    { key: "language", labelKey: "editFieldLanguage", kind: "text" },
    { key: "abstractNote", labelKey: "editFieldAbstract", kind: "textarea" },
    { key: "tags", labelKey: "editFieldTags", kind: "tags" }
];
// Zotero 本地 API 的 /itemTypeFields 不可用时按条目类型回退到这些常用字段；
// 只要接口返回了字段清单，就以接口为准（当前数据里已有值的字段始终展示，避免看不到旧值）。
const FALLBACK_ITEM_TYPE_FIELDS = {
    journalArticle: ["title", "creators", "date", "publicationTitle", "volume", "issue", "pages", "DOI", "ISSN", "url", "language", "abstractNote", "tags"],
    book: ["title", "creators", "date", "publisher", "place", "ISBN", "volume", "pages", "url", "language", "abstractNote", "tags"],
    bookSection: ["title", "creators", "date", "bookTitle", "publisher", "place", "pages", "ISBN", "url", "language", "abstractNote", "tags"],
    conferencePaper: ["title", "creators", "date", "proceedingsTitle", "publisher", "place", "pages", "DOI", "url", "language", "abstractNote", "tags"],
    thesis: ["title", "creators", "date", "university", "place", "url", "language", "abstractNote", "tags"],
    report: ["title", "creators", "date", "institution", "place", "pages", "url", "language", "abstractNote", "tags"],
    preprint: ["title", "creators", "date", "publisher", "DOI", "url", "language", "abstractNote", "tags"],
    webpage: ["title", "creators", "date", "url", "language", "abstractNote", "tags"],
    default: ["title", "creators", "date", "publicationTitle", "publisher", "DOI", "url", "language", "abstractNote", "tags"]
};

function itemEditFieldSpecs(itemType, data, supportedFields) {
    const available = Array.isArray(supportedFields) && supportedFields.length ? new Set(supportedFields) : null;
    const fallback = FALLBACK_ITEM_TYPE_FIELDS[itemType] || FALLBACK_ITEM_TYPE_FIELDS.default;
    return ITEM_EDITOR_FIELDS.filter((spec) => {
        if (spec.kind === "creators" || spec.kind === "tags") return true;
        const hasValue = cleanText(data?.[spec.key]) !== "";
        if (available) return available.has(spec.key) || hasValue;
        return fallback.includes(spec.key) || hasValue;
    });
}

function authorCreators(creators = []) {
    return (Array.isArray(creators) ? creators : []).filter((creator) => !creator?.creatorType || creator.creatorType === "author");
}

function creatorTextLine(creator = {}) {
    if (cleanText(creator.name)) return cleanText(creator.name);
    const last = cleanText(creator.lastName);
    const first = cleanText(creator.firstName);
    return first ? `${last}, ${first}` : last;
}

function creatorsToText(creators = []) {
    return authorCreators(creators).map(creatorTextLine).filter(Boolean).join("\n");
}

function parseCreatorsText(text, existing = []) {
    const others = (Array.isArray(existing) ? existing : []).filter((creator) => creator?.creatorType && creator.creatorType !== "author");
    const authors = String(text || "").split(/\r?\n/).map((line) => line.replace(/，/g, ",").trim()).filter(Boolean).map((line) => {
        const comma = line.indexOf(",");
        if (comma >= 0) {
            const lastName = line.slice(0, comma).trim();
            const firstName = line.slice(comma + 1).trim();
            return firstName ? { creatorType: "author", lastName, firstName } : { creatorType: "author", lastName };
        }
        return { creatorType: "author", name: line };
    });
    return [...authors, ...others];
}

function tagsToText(tags = []) {
    return (Array.isArray(tags) ? tags : []).map((tag) => cleanText(typeof tag === "string" ? tag : tag?.tag)).filter(Boolean).join(", ");
}

function parseTagsText(text, existing = []) {
    const existingMap = new Map();
    (Array.isArray(existing) ? existing : []).forEach((tag) => {
        const name = cleanText(typeof tag === "string" ? tag : tag?.tag);
        if (name && !existingMap.has(name)) existingMap.set(name, tag);
    });
    const seen = new Set();
    const tags = [];
    String(text || "").split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean).forEach((name) => {
        if (seen.has(name)) return;
        seen.add(name);
        const previous = existingMap.get(name);
        tags.push(previous && typeof previous === "object" && previous.type ? { tag: name, type: previous.type } : { tag: name });
    });
    return tags;
}

// 只把真正改动过的字段放进 PATCH 请求，避免把缓存里的旧值或 Zotero 不支持的字段写回去。
function itemEditPatch(loaded, values) {
    const patch = {};
    const data = loaded?.data || {};
    (loaded?.fields || []).forEach((spec) => {
        const raw = values && Object.prototype.hasOwnProperty.call(values, spec.key) ? values[spec.key] : "";
        if (spec.kind === "creators") {
            const text = String(raw ?? "").replace(/\r\n/g, "\n").trim();
            if (text === creatorsToText(data.creators).trim()) return;
            patch.creators = parseCreatorsText(text, data.creators);
            return;
        }
        if (spec.kind === "tags") {
            const next = parseTagsText(raw, data.tags);
            const original = (Array.isArray(data.tags) ? data.tags : []).map((tag) => cleanText(typeof tag === "string" ? tag : tag?.tag)).filter(Boolean);
            if (next.map((tag) => tag.tag).join("\u0000") === original.join("\u0000")) return;
            patch.tags = next;
            return;
        }
        const value = spec.key === "abstractNote" ? String(raw ?? "").replace(/\r\n/g, "\n").trim() : String(raw ?? "").trim();
        const original = String(data[spec.key] ?? "").trim();
        if (value !== original) patch[spec.key] = value;
    });
    return patch;
}

function itemAuthors(item) {
    return authorList(item).join(", ");
}

function isRegularItem(item) {
    const data = item?.data || {};
    return !data.parentItem && !["note", "attachment", "annotation"].includes(data.itemType);
}

function safeExternalURL(value) {
    const url = cleanText(value);
    return /^(?:https?|zotero|siyuan|file|mailto):/i.test(url) ? url : "";
}

function createWriteToken() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

function libraryFingerprint(library) {
    const collections = [...(library.collections || [])].sort((a, b) => a.key.localeCompare(b.key));
    const items = [...(library.items || [])].sort((a, b) => a.key.localeCompare(b.key));
    return stableStringify({ serverID: library.serverID, collections, items });
}

function diffObjectVersions(cachedObjects, newVersions) {
    const cached = cachedObjects || {};
    const versions = newVersions && typeof newVersions === "object" ? newVersions : {};
    const changed = [];
    const deleted = [];
    Object.entries(versions).forEach(([key, version]) => {
        if (!cached[key] || cached[key].version !== version) changed.push(key);
    });
    Object.keys(cached).forEach((key) => {
        if (!(key in versions)) deleted.push(key);
    });
    return { changed, deleted };
}

function composeLibraryFromObjects(serverID, itemObjects, collectionObjects, importedAt) {
    const allItems = Object.values(itemObjects || {});
    const items = allItems.filter(isRegularItem).map((item) => ({
        ...item,
        attachments: allItems.filter((child) => child?.data?.parentItem === item.key && child?.data?.itemType === "attachment"),
        stale: false
    }));
    items.sort((a, b) => itemTitle(a).localeCompare(itemTitle(b), undefined, { sensitivity: "base" }));
    const latest = allItems.reduce((result, item) => {
        const modified = Date.parse(item.data?.dateModified || "");
        return Number.isFinite(modified) ? Math.max(result, modified) : result;
    }, importedAt || 0);
    return {
        serverID: serverID || "",
        itemObjects: itemObjects || {},
        collectionObjects: collectionObjects || {},
        collections: Object.values(collectionObjects || {}),
        items,
        importedAt: latest
    };
}

// 读取 Zotero 的 Total-Results 响应头；响应对象没有 headers（或 headers 没有 get）时按「未知」处理，不能抛错。
function totalResultsHeader(response) {
    const value = response?.headers?.get?.("Total-Results");
    return typeof value === "string" ? value : null;
}

// 「含 PDF 附件的条目」的口径：只有导入/链接的本地 PDF 才算，链接型（imported_url）不算。
function isPdfAttachment(data) {
    if (!data || typeof data !== "object") return false;
    return cleanText(data.contentType) === "application/pdf" && ["imported_file", "linked_file"].includes(cleanText(data.linkMode));
}

// 文库缓存里已经带着全部附件（/items 不只返回顶层条目），所以这个集合可以完全离线算出来。
// 缓存里一个附件都没有时返回 null，交给调用方回落到 Zotero 分页，避免把「缓存不全」误当成「零附件」。
function pdfParentsFromItemObjects(itemObjects) {
    if (!itemObjects || typeof itemObjects !== "object" || Array.isArray(itemObjects)) return null;
    const values = Object.values(itemObjects);
    const attachments = values.filter((item) => cleanText(item?.data?.itemType) === "attachment");
    if (!attachments.length) return null;
    const pdfParents = new Set();
    attachments.forEach((attachment) => {
        const data = attachment.data || {};
        if (isPdfAttachment(data) && data.parentItem) pdfParents.add(data.parentItem);
    });
    return pdfParents;
}

// 缓存里附件记录有多少条；与 Zotero 的附件总数对账，用来识别「缓存只含部分附件」。
// 注意与 isFileAttachment / pdfAttachments（打开 PDF、导入标注用）口径不同：这里只服务统计口径。
function attachmentCountFromItemObjects(itemObjects) {
    if (!itemObjects || typeof itemObjects !== "object" || Array.isArray(itemObjects)) return null;
    return Object.values(itemObjects).filter((item) => cleanText(item?.data?.itemType) === "attachment").length;
}

function cacheToLibrary(cache) {
    if (!cache || typeof cache !== "object") return null;
    if (cache.itemObjects && cache.collectionObjects) {
        const library = composeLibraryFromObjects(cache.serverID, cache.itemObjects, cache.collectionObjects, 0);
        library.importedAt = cache.importedAt || 0;
        return library;
    }
    if (Array.isArray(cache.items) && Array.isArray(cache.collections)) {
        const itemObjects = {};
        cache.items.forEach((item) => {
            if (!item?.key) return;
            const { attachments, ...rest } = item;
            itemObjects[item.key] = rest;
            (attachments || []).forEach((attachment) => {
                if (attachment?.key) itemObjects[attachment.key] = attachment;
            });
        });
        const collectionObjects = {};
        cache.collections.forEach((collection) => {
            if (collection?.key) collectionObjects[collection.key] = collection;
        });
        const library = composeLibraryFromObjects(cache.serverID, itemObjects, collectionObjects, 0);
        library.importedAt = cache.importedAt || 0;
        return library;
    }
    return null;
}

function stableHash(value) {
    const text = String(value || "");
    let hash = 5381;
    for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
}

function isDirectChildOfRoot(hpath, rootHPath) {
    if (!hpath || !rootHPath) return false;
    const prefix = `${rootHPath}/`;
    if (!hpath.startsWith(prefix)) return false;
    return !hpath.slice(prefix.length).includes("/");
}

function collisionTitle(title, itemKey) {
    const suffix = `[${itemKey}]`;
    return title.endsWith(suffix) ? title : `${title} ${suffix}`;
}

// 回传到 Zotero 时剥掉 Note 正文开头由模板写入的论文题名标题：
// 同步会先写 <h1>SiYuan Note</h1> 标记，两个一级标题并存没有意义。
// 只在标题文字与条目题名一致时才剥，避免误删用户自己写的首个标题。
function stripLeadingTitleHeading(markdown, title) {
    const expected = cleanText(title);
    const text = String(markdown || "");
    if (!expected) return text;
    const match = /^[ \t\u3000]*#[ \t]+([^\n]*?)[ \t]*#*[ \t]*(?:\r?\n+|$)/.exec(text);
    if (!match) return text;
    if (cleanText(match[1]).toLocaleLowerCase() !== expected.toLocaleLowerCase()) return text;
    return text.slice(match[0].length);
}

function prepareNoteMarkdown(exported, options = {}) {
    return stripLeadingTitleHeading(
        String(exported || "").replace(/^# Note(?:\r?\n){2}/, ""),
        options.stripTitle
    )
        .replace(/<p class="indent--\d+">([\s\S]*?)<\/p>/g, "$1")
        .replace(/[​-‍﻿]/g, "")
        .split(/\r?\n/)
        .map((line) => /^[\s　]*$/.test(line) ? "" : line)
        .join("\n");
}

function analyzeFormatLosses(markdown, html) {
    const md = String(markdown || "");
    const markup = String(html || "");
    const losses = [];
    if (/<math[\s>]|<svg[\s>]|language-math/i.test(markup)
        || /\$\$[\s\S]+?\$\$|\\\(|\\\[/.test(md)
        || /(^|[^\w$])\$[^\s$][^$\n]*?\$/.test(md)) losses.push("Math");
    if (/<input[^>]*type="checkbox"/i.test(markup) || /^\s*[-*]\s+\[[ xX]\]/m.test(md)) losses.push("TaskList");
    if (/<(?:iframe|video|audio|object|embed)[\s>]/i.test(markup)) losses.push("Embed");
    if (/<(?:details|summary)[\s>]/i.test(markup)) losses.push("Details");
    if (/==[^=\n]+==/.test(md)) losses.push("Highlight");
    if (/<pre[\s>]|<code[\s>]/i.test(markup)) losses.push("CodeHighlight");
    if (/<(?:span|div|p|font)[^>]*\sstyle=/i.test(markup)) losses.push("InlineStyle");
    if (/<img[^>]*\s(?:width|height|style)=/i.test(markup)) losses.push("ImageStyle");
    if (/<p class="indent--\d+"/i.test(md)) losses.push("Indent");
    if (/siyuan:\/\//i.test(markup) || /\(\(/.test(md)) losses.push("BlockRef");
    return losses;
}


const AGENT_OUTPUT_SCHEMA = {
    type: "object",
    properties: {
        ok: { type: "boolean", description: "Whether the operation succeeded or is waiting for the user." },
        status: { type: "string", description: "completed, awaiting_confirmation, awaiting_user_action, invalid_args, not_found, ambiguous, or failed." },
        action: { type: "string" },
        summary: { type: "string", description: "Human-readable result summary." },
        data: { type: "object", description: "Structured result payload." },
        next: { type: "string", description: "Suggested next step for the agent." },
        error: { type: "string" }
    },
    required: ["ok", "status"]
};

// 写效果按实际 handler 是否写用户数据判定：写 Zotero、思源文档/块/属性/资源、插件设置、队列/文件或读取进度回写。
// 核心能力没有 action 参数，值为 "*" 表示整个能力声明 localWrite；领域能力列出会写数据的 action，其余 action 仅声明 localRead。
const AGENT_WRITE_ACTIONS = {
    ensure_papers: "*",
    write_documents: "*",
    refresh_library: "*",
    translate_paper: "*",
    zotero_library: ["export_statistics_csv"],
    zotero_ui: ["open_paper_database", "open_intake_dialog"],
    zotero_paper: ["open_home", "open_note", "refresh_metadata", "refresh_homepage", "recover_binding", "sync_note", "auto_sync_notes", "apply_default_tags", "apply_default_tags_all"],
    zotero_item: ["delete", "import_annotations", "update", "move_to_library", "remove_from_library"],
    zotero_attachments: ["import"],
    zotero_related: ["add", "remove", "refresh", "write_back"],
    zotero_reading: ["set_state", "set_state_batch", "sync_progress", "sync_library_progress"],
    zotero_citations: ["insert", "set_form", "edit", "set_style", "refresh_document", "refresh_tree", "sync_connected", "undo"],
    zotero_export: ["document", "citations"],
    zotero_import: ["papers", "import_identifier", "import_pdf"],
    zotero_libraries: ["create", "set_default", "open_database", "sync_item", "sync_all", "intake_candidates", "intake"],
    zotero_settings: ["update", "complete_onboarding"],
    zotero_translation: ["submit", "cancel", "cancel_all"],
    zotero_workflow: []
};

const AGENT_LOCATOR_PROPERTIES = {
    itemKey: { type: "string", description: "Zotero item key; exact match." },
    doi: { type: "string", description: "DOI; may include doi: or https://doi.org/ prefix." },
    title: { type: "string", description: "Paper title or fragment; exact, substring, and token matching; ambiguous matches return candidates." },
    docId: { type: "string", description: "SiYuan document ID of a bound paper homepage or Note; also used as default context." }
};

function agentFailure(code, message, next = "", extra = {}) {
    const error = new Error(message);
    error.agentError = { code, message, next, extra };
    return error;
}

function agentDoiKey(value) {
    return cleanText(value)
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
        .replace(/^doi:\s*/i, "")
        .trim()
        .toLocaleLowerCase();
}

function agentTitleKey(value) {
    const text = cleanText(value);
    let normalized = text;
    try { normalized = text.normalize("NFKC"); } catch {}
    return normalized.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

class ZoteroNotesPlugin extends Plugin {
    async onload() {
        this.abortController = new AbortController();
        this.library = { serverID: "", collections: [], items: [], importedAt: 0 };
        this.bindings = {};
        this.writeKeys = {};
        this.expanded = new Set();
        this.searchQuery = "";
        this.readFilter = "all";
        this.selectedItems = new Set();
        this.readingState = {};
        this.readingSyncAt = new Map();
        this.readingSyncInflight = new Map();
        this.readingSyncLibraryAt = 0;
        this.lastPageIndexCache = null;
        this.totalPagesCache = new Map();
        this.toastIds = new Set();
        this.activityLog = [];
        this.relatedManual = {};
        this.attachmentLedger = normalizeAttachmentLedger(null);
        this.operationQueue = Promise.resolve();
        this.refreshing = false;
        this.dockElement = null;
        this.librarySyncTimer = null;
        this.noteSyncTimer = null;
        this.initTranslationState();
        this.addIcons(PLUGIN_ICONS);
        const [settings, cache, bindings, writeKeys, readingState, activityLog, relatedManual, attachmentLedger] = await Promise.all([
            this.loadData("settings.json"),
            this.loadData("library-cache.json"),
            this.loadData("bindings.json"),
            this.loadData("zotero-write-keys.json"),
            this.loadData("reading-state.json"),
            this.loadData("activity-log.json"),
            this.loadData("related-manual.json"),
            this.loadData("attachment-ledger.json")
        ]);
        this.settings = this.normalizeSettings(settings);
        this.bindings = bindings && typeof bindings === "object" ? bindings : {};
        this.writeKeys = writeKeys && typeof writeKeys === "object" ? writeKeys : {};
        this.readingState = normalizeReadingStateCache(readingState);
        this.activityLog = normalizeActivityLog(activityLog);
        this.relatedManual = normalizeManualRelations(relatedManual);
        this.attachmentLedger = normalizeAttachmentLedger(attachmentLedger);
        const cachedLibrary = cacheToLibrary(cache);
        if (cachedLibrary) this.library = cachedLibrary;
        this.initSetting();
        this.addDock({
            config: {
                position: "LeftTop",
                size: { width: 320, height: 0 },
                icon: "iconBookmark",
                title: this.t("pluginName")
            },
            data: {},
            type: "zotero-notes-dock",
            init: (dock) => {
                this.dockElement = dock.element;
                this.buildDock();
                this.render();
                this.syncReadingProgressForLibrary();
            },
            destroy: () => {
                this.dockElement = null;
            }
        });
        this.addTopBar({
            icon: "iconBookmark",
            title: this.t("pluginName"),
            position: "right",
            contextMenu: (menu) => this.populateMainMenu(menu),
            callback: (event) => this.openMainMenu(event)
        });
        this.registerInteractionCommands();
        this.registerAgentActions();
        this.citationUndo = new Map();
        this.citationContext = null;
        this.zoteroLinkContext = null;
        this.citationContextHandler = (event) => this.handleContextMenu(event);
        this.zoteroLinkClickHandler = (event) => this.handleZoteroLinkClick(event);
        if (typeof window !== "undefined") {
            window.addEventListener("contextmenu", this.citationContextHandler, true);
            window.addEventListener("click", this.zoteroLinkClickHandler, true);
            this.toastDismissHandler = () => this.dismissToast();
            window.addEventListener("pointerdown", this.toastDismissHandler, true);
        }
        this.registerHomepageEvents();
        this.startAutoSync();
    }

    registerInteractionCommands() {
        this.recoveryRequired = this.recoveryRequired || new Set();
        const slash = (id, filter, label, callback) => ({
            id,
            filter,
            html: `<div class="b3-list-item__first"><span class="b3-list-item__text">${label}</span><span class="b3-list-item__meta">Zotero</span></div>`,
            callback
        });
        this.protyleSlash = [
            slash("zotero-notes-citation", ["/zotero", "/citation", "/引用"], "插入 Zotero 引用", (protyle) => {
                if (protyle?.block?.rootID) this.currentProtyle = protyle;
                this.openCitationSelector();
            }),
            slash("zotero-notes-note", ["/znote", "/note", "/笔记"], "创建或打开 Zotero Note", (protyle) => {
                if (protyle?.block?.rootID) this.currentProtyle = protyle;
                this.openNotePicker();
            }),
            slash("zotero-notes-export", ["/zexport", "/export", "/导出"], "导出 Zotero 内容", (protyle) => {
                if (protyle?.block?.rootID) this.currentProtyle = protyle;
                this.openExportDialog();
            })
        ];
        const command = (operation) => () => Promise.resolve().then(operation).catch((error) => this.notify(errorMessage(error), FAILURE_MESSAGE_MS));
        const commands = [
            ["insertCitation", () => this.openCitationSelector()],
            ["exportContent", () => this.openExportDialog()],
            ["openNotePicker", () => this.openNotePicker()],
            ["openZoteroDock", () => this.focusDock()],
            ["syncConnectedCitations", () => this.syncCurrentCitationTree()],
            ["importPapers", () => this.openImportDialog()],
            ["advancedImport", () => this.openAdvancedImportDialog()],
            ["checkZoteroConnection", () => this.checkZoteroConnection()],
            ["environmentCheck", () => this.openEnvironmentCheck()],
            ["replayOnboarding", () => this.openOnboarding()],
            ["openPaperPdf", () => this.openActiveDocumentPdf()],
            ["jumpToAnnotation", () => this.openActiveDocumentAnnotations()],
            ["openZoteroSettings", () => this.openSetting()],
            ["readingStatistics", () => this.openStatisticsDialog()],
            ["resourcePage", () => this.openResourcePage()]
        ];
        for (const [langKey, operation] of commands) this.addCommand({ langKey, hotkey: "", callback: command(operation) });
        this.addCommand({ langKey: "undoCitation", hotkey: "Ctrl+Alt+Z", callback: command(() => this.undoLastCitation()) });
        this.registerDocumentMenus();
    }

    notePickerItems(query = "") {
        const normalized = cleanText(query).toLocaleLowerCase();
        if (!normalized) return this.library.items.slice(0, 100);
        return this.library.items.filter((item) => {
            const data = item.data || {};
            const tags = (data.tags || []).map((tag) => tag.tag || tag).join(" ");
            return `${itemTitle(item)} ${itemAuthors(item)} ${itemYear(item)} ${tags} ${item.key}`.toLocaleLowerCase().includes(normalized);
        }).slice(0, 100);
    }

    openNotePicker() {
        const dialog = new Dialog({
            title: this.t("openNotePicker"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body"><input class="b3-text-field fn__block" data-note-search placeholder="搜索标题、作者、年份或标签"/><div class="siyuan-plugin-zotero-notes__picker" data-note-results></div></div>`,
            width: "min(680px, calc(100vw - 24px))",
            height: "min(560px, calc(100dvh - 64px))"
        });
        this.prepareDialog(dialog);
        const input = dialog.element.querySelector("[data-note-search]");
        const results = dialog.element.querySelector("[data-note-results]");
        const render = () => {
            results.replaceChildren();
            for (const item of this.notePickerItems(input.value)) {
                const button = element("button", "siyuan-plugin-zotero-notes__picker-item");
                button.type = "button";
                const title = element("strong", "siyuan-plugin-zotero-notes__picker-title", itemTitle(item));
                const meta = element("span", "siyuan-plugin-zotero-notes__meta", `${itemAuthors(item)} · ${itemYear(item)}`);
                button.append(title, meta);
                button.addEventListener("click", () => {
                    dialog.destroy();
                    this.enqueue(() => this.createOrOpen(item));
                });
                results.append(button);
            }
        };
        input.addEventListener("input", render);
        render();
        input.focus();
    }

    focusDock(options = {}) {
        this.render();
        if (options.skipSyncProgress !== true && this.library?.items?.length) this.syncReadingProgressForLibrary();
        // Dock 面板关闭时，宿主的 dock 图标才是把面板唤出来的入口；已经打开时不能再点，否则会被切回去。
        const items = typeof document !== "undefined" && typeof document.querySelectorAll === "function"
            ? [...document.querySelectorAll(".dock__item")]
            : [];
        const dockItem = items.find((item) => String(item?.getAttribute?.("data-type") || "").endsWith("zotero-notes-dock"));
        if (dockItem && !dockItem.classList?.contains?.("dock__item--active")) dockItem.click();
        this.dockElement?.focus?.();
    }

    async checkZoteroConnection() {
        const result = await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
        if (!result.serverID) throw new Error("Zotero 10+ required");
        showMessage(this.t("connectionSuccess"));
    }

    populateMainMenu(menu) {
        menu.addItem({ icon: "iconBookmark", label: this.t("openZoteroDock"), click: () => this.focusDock() });
        menu.addItem({ icon: "iconNote", label: this.t("openNotePicker"), click: () => this.openNotePicker() });
        menu.addItem({ icon: "iconRefresh", label: this.t("refresh"), click: () => this.refreshLibrary(true) });
        menu.addItem({ icon: "iconLink", label: this.t("insertCitation"), click: () => this.openCitationSelector() });
        menu.addItem({ icon: "iconDownload", label: this.t("exportContent"), click: () => this.openExportDialog() });
        menu.addItem({ icon: "iconList", label: this.t("syncConnectedCitations"), click: () => this.enqueue(() => this.syncCurrentCitationTree()) });
        menu.addItem({ icon: "iconDatabase", label: this.t("paperDatabase"), click: () => this.enqueue(() => this.openPaperDatabase()) });
        menu.addItem({ icon: "iconGraph", label: this.t("readingStatistics"), click: () => this.enqueue(() => this.openStatisticsDialog()) });
        menu.addItem({ icon: "iconFolder", label: this.t("libraryManager"), click: () => this.openLibraryManager() });
        menu.addItem({ icon: "iconDownload", label: this.t("intakeTitle"), click: () => this.enqueue(() => this.intakeNewPapers()) });
        menu.addItem({ icon: "iconUpload", label: this.t("importPapers"), click: () => this.openImportDialog() });
        menu.addItem({ icon: "iconSearch", label: this.t("advancedImport"), click: () => this.openAdvancedImportDialog() });
        menu.addItem({ icon: "iconSettings", label: this.t("settings"), click: () => this.openSetting() });
    }

    openMenuAt(build, event) {
        const position = { x: event?.clientX || 0, y: event?.clientY || 0 };
        // 思源在同一次点击事件的后续阶段会关闭当前菜单（removeImmediately 会清空菜单项），
        // 而 Menu 构造函数本身又会先移除旧菜单；因此必须把「创建 + 填充 + 打开」
        // 整体延后到事件派发结束之后，否则菜单项会被清空、菜单不会显示。
        setTimeout(() => {
            const menu = build();
            if (menu) menu.open(position);
        }, 0);
    }

    openMainMenu(event) {
        this.openMenuAt(() => {
            const menu = new Menu("zotero-notes-main-menu");
            this.populateMainMenu(menu);
            return menu;
        }, event);
    }

    registerDocumentMenus() {
        const content = (event) => this.addDocumentMenuItems(event?.detail?.protyle?.block?.rootID, event?.detail?.menu);
        const doctree = (event) => {
            if (event?.detail?.type !== "doc" || event.detail.items?.length !== 1) return;
            return this.addDocumentMenuItems(event.detail.items[0]?.id, event.detail.menu);
        };
        this.documentMenuHandlers = {
            "open-menu-content": content,
            "click-editortitleicon": content,
            "open-menu-doctree": doctree
        };
        for (const [name, handler] of Object.entries(this.documentMenuHandlers)) this.eventBus.on(name, handler);
    }

    handleContextMenu(event) {
        this.citationContext = this.citationContextAnchor(event);
        this.captureZoteroLink(event);
        if (!this.freshZoteroLink() && this.isEditorContextMenu(event)) this.appendEditorMenuItems();
    }

    isEditorContextMenu(event) {
        return !!event?.target?.closest?.(".protyle");
    }

    // 宿主的菜单项是 .b3-menu 直属 .b3-menu__items 里的 <button class="b3-menu__item">（图标 svg + .b3-menu__label）。
    // 直接往 .b3-menu 上挂 div 会被撑成整行宽、也点不准，所以补项必须同构。
    hostMenuItemsContainer(menu) {
        const children = menu?.children ? [...menu.children] : [];
        return children.find((child) => child?.classList?.contains?.("b3-menu__items")) || menu || null;
    }

    buildHostMenuItem(entry) {
        const item = element("button", "b3-menu__item");
        item.type = "button";
        const href = menuIconHref(entry.icon);
        if (href && typeof document.createElementNS === "function") {
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("class", "b3-menu__icon");
            const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
            use.setAttribute("href", href);
            use.setAttribute("xlink:href", href);
            svg.append(use);
            item.append(svg);
        }
        item.append(element("span", "b3-menu__label", entry.label));
        return item;
    }

    appendHostMenuEntries(menu, entries) {
        const container = this.hostMenuItemsContainer(menu);
        if (!container || typeof container.append !== "function") return 0;
        const existing = [...menu.querySelectorAll(".b3-menu__label")].map((el) => (el.textContent || "").trim());
        let added = 0;
        entries.forEach((entry) => {
            if (!entry?.label || existing.includes(entry.label)) return;
            const item = this.buildHostMenuItem(entry);
            item.addEventListener("click", () => {
                entry.run();
                this.closeHostMenu(menu);
            });
            container.append(item);
            existing.push(entry.label);
            added += 1;
        });
        return added;
    }

    // 思源 3.8.12 在编辑器块菜单上不再发出 open-menu-content，插件项只能像链接菜单那样补进已打开的菜单。
    appendEditorMenuItems() {
        const docId = getActiveEditor()?.protyle?.block?.rootID || "";
        if (!docId) return;
        setTimeout(() => {
            if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
            const menu = [...document.querySelectorAll(".b3-menu")].find((el) => el.getBoundingClientRect().width > 0);
            if (!menu) return;
            this.appendHostMenuEntries(menu, this.documentMenuEntries(docId).entries);
        }, 0);
    }

    documentMenuEntries(docId, options = {}) {
        const entries = [];
        const bindingEntry = Object.entries(this.bindings).find(([, binding]) => binding.parentDocId === docId || binding.noteDocId === docId);
        if (!bindingEntry) {
            entries.push(
                { icon: "iconLink", label: this.t("insertCitation"), run: () => this.openCitationSelector() },
                { icon: "iconDownload", label: this.t("exportDocument"), run: () => this.openExportDialog() },
                { icon: "iconList", label: this.t("syncConnectedCitations"), run: () => this.enqueue(() => this.syncConnectedCollection(docId)) }
            );
            return { entries, bindingKey: "" };
        }
        const [bindingKey, binding] = bindingEntry;
        const item = this.library.items.find((candidate) => candidate.key === binding.itemKey);
        if (!item) return { entries, bindingKey };
        if (!options.skipInsertCitation) entries.push({ icon: "iconLink", label: this.t("insertCitation"), run: () => this.openCitationSelector() });
        const needsRecovery = this.recoveryRequired.has(item.key);
        entries.push(
            { icon: "iconNote", label: needsRecovery ? this.t("recoverNote") : this.t("openNote"), run: () => this.enqueue(() => this.createOrOpen(item)) },
            { icon: "iconRefresh", label: this.t("refreshMetadata"), run: () => this.enqueue(() => this.refreshMetadata(item)) },
            { icon: "iconUpload", label: this.t("syncNote"), run: () => this.runDetached(() => this.previewNoteSync(item)) },
            { icon: "iconNote", label: this.t("importAnnotations"), run: () => this.enqueue(() => this.importAnnotations(item)) },
            { icon: "zoteroNotesIconPdf", label: this.t("openPdf"), run: () => this.runDetached(() => this.openItemPdf(item)) },
            { icon: "zoteroNotesIconAnnotation", label: this.t("jumpToAnnotation"), run: () => this.runDetached(() => this.openAnnotationPicker(item)) },
            { icon: "iconLanguage", label: this.t("translatePdf"), run: () => this.openTranslationDialog(item) },
            { icon: "iconFolder", label: this.t("moveToLibrary"), run: () => this.openMoveLibraryDialog(item) },
            { icon: "iconBookmark", label: this.t("setReadState"), run: () => this.openReadingStateDialog([item.key]) },
            { icon: "iconEdit", label: this.t("editItem"), run: () => this.runDetached(() => this.openItemEditDialog(item)) },
            { icon: "iconLink", label: this.t("relatedOpen"), run: () => this.openRelatedDialog(item) },
            { icon: "iconZotero", label: this.t("openZotero"), run: () => window.open(`zotero://select/library/items/${item.key}`) },
            { icon: "iconTrash", label: this.t("deleteItem"), run: () => this.runDetached(() => this.openDeleteItemDialog(item)) }
        );
        return { entries, bindingKey };
    }

    async addDocumentMenuItems(docId, menu) {
        if (!docId || !menu) return;
        try {
            const link = this.freshZoteroLink();
            if (link) menu.addItem({ icon: resolveMenuIcon("iconZotero"), label: this.t("openZoteroLink"), click: () => this.openZoteroUri(link.href) });
            const anchor = this.freshCitationAnchor();
            if (anchor) {
                anchor.docId = docId;
                menu.addItem({ icon: resolveMenuIcon("iconEdit"), label: `${this.t("editCitation")}…`, click: () => this.enqueue(() => this.editCitationAt(anchor)) });
                menu.addItem({
                    icon: resolveMenuIcon("iconText"),
                    label: this.t("citationForm"),
                    submenu: [
                        { label: this.t("citationFormNumeric"), click: () => this.enqueue(() => this.setCitationFormAt(anchor, "numeric")) },
                        { label: this.t("citationFormAuthorDate"), click: () => this.enqueue(() => this.setCitationFormAt(anchor, "author-date")) },
                        { label: this.t("citationFormNarrative"), click: () => this.enqueue(() => this.setCitationFormAt(anchor, "narrative")) }
                    ]
                });
                menu.addItem({ icon: "iconSettings", label: `${this.t("citationStyle")}…`, click: () => this.openCitationStyleDialog() });
                menu.addItem({ icon: "iconDown", label: this.t("locateCitation"), click: () => this.enqueue(() => this.locateCitationInBibliography(anchor)) });
                menu.addItem({ icon: "iconRefresh", label: this.t("refreshCitations"), click: () => this.enqueue(() => this.refreshDocumentCitations(docId)) });
            }
            const { entries, bindingKey } = this.documentMenuEntries(docId, { skipInsertCitation: !!anchor });
            entries.forEach((entry) => menu.addItem({ icon: resolveMenuIcon(entry.icon), label: entry.label, click: entry.run }));
            if (bindingKey) this.lastDocumentMenuBinding = bindingKey;
        } catch (error) {
            console.warn("Zotero document menu failed", errorMessage(error));
        }
    }


    agentHostSuccess(action, summary, data = {}, next = "", status = "completed") {
        const payload = data && typeof data === "object" && !Array.isArray(data) ? data : { value: data };
        const envelope = {
            ok: true,
            status,
            action,
            summary,
            data: payload,
            next: next || "操作已完成；如无后续需求可结束。"
        };
        return { result: JSON.stringify(envelope), structuredContent: envelope };
    }

    agentHostFailure(action, code, message, next = "", extra = {}) {
        const envelope = {
            ok: false,
            status: code,
            code,
            action,
            error: message,
            ...(extra && typeof extra === "object" && !Array.isArray(extra) ? extra : {}),
            next: next || "请检查输入或依赖状态后重试；不要猜测目标。"
        };
        return { error: message, structuredContent: envelope };
    }

    async runAgentCapability(action, allowed, handlers, args = {}) {
        const requested = cleanText(args?.action);
        if (!requested) {
            return this.agentHostFailure("", "invalid_args", `缺少 action，可选：${allowed.join(", ")}`, `请传入 action 参数（${allowed.join(" / ")}）。`);
        }
        if (!allowed.includes(requested)) {
            return this.agentHostFailure(requested, "invalid_args", `不支持的 action：${requested}。可选：${allowed.join(", ")}`, `请改用以下 action 之一：${allowed.join(" / ")}。`);
        }
        try {
            const handler = handlers?.[requested];
            if (typeof handler !== "function") throw agentFailure("failed", `能力未实现 action：${requested}`, "请检查插件版本或反馈该问题。");
            const outcome = await handler(args || {});
            if (outcome && outcome.structuredContent) return outcome;
            return this.agentHostSuccess(
                requested,
                outcome?.summary || "已完成",
                outcome?.data || {},
                outcome?.next || "",
                outcome?.status || "completed"
            );
        } catch (error) {
            const info = error?.agentError;
            if (info) {
                return this.agentHostFailure(requested, info.code || "failed", info.message || errorMessage(error), info.next || "", info.extra || {});
            }
            return this.agentHostFailure(requested, "failed", errorMessage(error));
        }
    }

    agentActionEffects(actions, writeActions = []) {
        const writes = new Set(writeActions);
        const map = {};
        for (const action of actions) {
            map[action] = writes.has(action)
                ? { localRead: true, localWrite: true }
                : { localRead: true };
        }
        return map;
    }

    agentCapabilitySpec(name, title, description, inputSchema, handler, options = {}) {
        const rawHandler = typeof handler === "function" ? handler : async () => ({ summary: "已完成" });
        const actionEnum = Array.isArray(inputSchema?.properties?.action?.enum) ? inputSchema.properties.action.enum : null;
        const declaredWrites = AGENT_WRITE_ACTIONS[name];
        const writeActions = Array.isArray(declaredWrites) ? declaredWrites : [];
        const effects = options.effects && typeof options.effects === "object"
            ? { ...options.effects }
            : (actionEnum
                ? { localRead: true, localWrite: writeActions.length > 0 }
                : { localRead: true, localWrite: declaredWrites === "*" });
        const actionEffects = options.actionEffects && typeof options.actionEffects === "object" && !Array.isArray(options.actionEffects)
            ? { ...options.actionEffects }
            : (actionEnum ? this.agentActionEffects(actionEnum, writeActions) : null);
        return {
            name,
            title,
            description,
            inputSchema: { type: "object", ...(inputSchema || {}) },
            outputSchema: AGENT_OUTPUT_SCHEMA,
            // Host rule: plugin browser capabilities skip confirmation only for actions explicitly declared read-only.
            // Write actions must declare localWrite so the host restores its confirm gate; destructive dialog gating stays in the plugin.
            effects,
            ...(actionEffects ? { actionEffects } : {}),
            handler: async (args) => {
                try {
                    const outcome = await rawHandler(args || {});
                    if (outcome && outcome.structuredContent) return outcome;
                    return this.agentHostSuccess(
                        name,
                        outcome?.summary || "已完成",
                        outcome?.data || {},
                        outcome?.next || "",
                        outcome?.status || "completed"
                    );
                } catch (error) {
                    const info = error?.agentError;
                    if (info) {
                        return this.agentHostFailure(name, info.code || "failed", info.message || errorMessage(error), info.next || "", info.extra || {});
                    }
                    return this.agentHostFailure(name, "failed", errorMessage(error));
                }
            }
        };
    }

    agentText(value, name, options = {}) {
        const { required = false, allowEmpty = true } = options;
        if (value === undefined || value === null) {
            if (required) throw agentFailure("invalid_args", `${name} 必填`);
            return "";
        }
        if (typeof value !== "string") throw agentFailure("invalid_args", `${name} 必须是字符串`);
        const text = cleanText(value);
        if ((required || !allowEmpty) && !text) throw agentFailure("invalid_args", `${name} 不能为空`);
        return text;
    }

    agentChoice(value, name, allowed, options = {}) {
        const { required = true } = options;
        const text = this.agentText(value, name, { required });
        if (!required && !text) return "";
        if (!allowed.includes(text)) {
            throw agentFailure("invalid_args", `${name} 必须是 ${allowed.join(" / ")} 之一，实际为 ${text || "空"}`);
        }
        return text;
    }

    agentNumber(value, name, options = {}) {
        const { required = false, nullable = false, integer = false, min = -Infinity, max = Infinity } = options;
        if (value === undefined || value === null) {
            if (nullable) return null;
            if (required) throw agentFailure("invalid_args", `${name} 必填`);
            return undefined;
        }
        if (typeof value !== "number" || !Number.isFinite(value)) throw agentFailure("invalid_args", `${name} 必须是数字`);
        if (integer && !Number.isInteger(value)) throw agentFailure("invalid_args", `${name} 必须是整数`);
        if (value < min || value > max) throw agentFailure("invalid_args", `${name} 必须在 ${min}–${max} 之间`);
        return value;
    }

    agentBoolean(value, name, options = {}) {
        const { required = false } = options;
        if (value === undefined || value === null) {
            if (required) throw agentFailure("invalid_args", `${name} 必填`);
            return undefined;
        }
        if (typeof value !== "boolean") throw agentFailure("invalid_args", `${name} 必须是布尔值`);
        return value;
    }

    agentStringList(value, name, options = {}) {
        const { required = false, max = 100, allowEmpty = false } = options;
        if (value === undefined || value === null) {
            if (required) throw agentFailure("invalid_args", `${name} 必填`);
            return [];
        }
        if (!Array.isArray(value)) throw agentFailure("invalid_args", `${name} 必须是数组`);
        if (value.length > max) throw agentFailure("invalid_args", `${name} 最多 ${max} 项`);
        if (required && !value.length) throw agentFailure("invalid_args", `${name} 至少需要 1 项`);
        return value.map((entry, index) => this.agentText(entry, `${name}[${index}]`, { required: !allowEmpty, allowEmpty }));
    }

    agentPlainObject(value, name, options = {}) {
        const { required = false } = options;
        if (value === undefined || value === null) {
            if (required) throw agentFailure("invalid_args", `${name} 必填`);
            return null;
        }
        if (typeof value !== "object" || Array.isArray(value)) throw agentFailure("invalid_args", `${name} 必须是对象`);
        return value;
    }

    agentItems() {
        const items = Array.isArray(this.library?.items) ? this.library.items.filter((item) => item?.key) : [];
        if (items.length) return items;
        const objects = this.library?.itemObjects && typeof this.library.itemObjects === "object" ? Object.values(this.library.itemObjects) : [];
        return objects.filter((item) => item?.key && item?.data && !["attachment", "annotation", "note"].includes(item.data.itemType));
    }

    agentItemSummary(item) {
        return {
            itemKey: item?.key || "",
            title: item ? itemTitle(item) : "",
            authors: item ? itemAuthors(item) : "",
            year: item ? itemYear(item) : "",
            doi: cleanText(item?.data?.DOI || item?.data?.doi)
        };
    }

    agentAmbiguous(label, matches) {
        return agentFailure(
            "ambiguous",
            `${label}匹配到 ${matches.length} 篇文献，无法确定目标`,
            "请从 data.candidates 中选择 itemKey，或提供更精确的标题/DOI 后重试；不要自行猜测。",
            { candidates: matches.map((item) => this.agentItemSummary(item)) }
        );
    }

    async resolveAgentItem(args = {}) {
        const itemKey = this.agentText(args.itemKey, "itemKey");
        const doi = this.agentText(args.doi, "doi");
        const title = this.agentText(args.title, "title");
        const docId = this.agentText(args.docId, "docId");
        const items = this.agentItems();
        if (itemKey) {
            const item = items.find((candidate) => candidate.key === itemKey);
            if (!item) throw agentFailure("not_found", `文献 ${itemKey} 不存在于当前文库`, "请先刷新文库，或核对 itemKey 是否输入正确。");
            return item;
        }
        if (doi) {
            const want = agentDoiKey(doi);
            const matches = want ? items.filter((candidate) => agentDoiKey(candidate?.data?.DOI || candidate?.data?.doi) === want) : [];
            if (!matches.length) throw agentFailure("not_found", `未找到 DOI 为 ${doi} 的文献`, "请核对 DOI，或先用 title 搜索候选。");
            if (matches.length > 1) throw this.agentAmbiguous(`DOI ${doi} `, matches);
            return matches[0];
        }
        if (title) {
            const query = agentTitleKey(title);
            if (!query) throw agentFailure("invalid_args", "title 不能为空");
            const tokens = query.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
            const exact = [];
            const partial = [];
            for (const candidate of items) {
                const value = agentTitleKey(itemTitle(candidate));
                if (!value) continue;
                if (value === query) exact.push(candidate);
                else if (value.includes(query) || query.includes(value)) partial.push(candidate);
                else if (tokens.length && tokens.every((token) => value.includes(token))) partial.push(candidate);
            }
            const matches = exact.length ? exact : partial;
            if (!matches.length) throw agentFailure("not_found", `未找到标题匹配「${title}」的文献`, "请先用 list_items 按关键词检索，确认准确标题或 itemKey。");
            if (matches.length > 1) throw this.agentAmbiguous(`标题「${title}」`, matches);
            return matches[0];
        }
        if (docId) {
            const item = this.boundItemForDocument?.(docId);
            if (!item) throw agentFailure("not_found", `文档 ${docId} 没有绑定 Zotero 文献`, "请换用 itemKey/doi/title，或打开已绑定的论文页后重试。");
            return item;
        }
        let active = null;
        try { active = this.activeDocumentItem?.(); } catch {}
        if (active?.key) return active;
        let selected = null;
        try { selected = this.selectedItem?.(); } catch {}
        if (selected?.key) return selected;
        throw agentFailure("invalid_args", "未提供定位信息，且当前没有已绑定文档或 Dock 选中项", "请传入 itemKey / doi / title，或先打开已绑定的论文文档、在 Dock 中选中条目。");
    }

    async resolveAgentItems(args = {}, options = {}) {
        const max = options.max || 100;
        const finish = (resolved) => {
            const seen = new Set();
            return resolved.filter((item) => {
                if (!item?.key || seen.has(item.key)) return false;
                seen.add(item.key);
                return true;
            });
        };
        if (args.items !== undefined) {
            if (!Array.isArray(args.items)) throw agentFailure("invalid_args", "items 必须是数组");
            if (!args.items.length) throw agentFailure("invalid_args", "items 至少需要 1 项");
            if (args.items.length > max) throw agentFailure("invalid_args", `items 最多 ${max} 项`);
            const resolved = [];
            for (let index = 0; index < args.items.length; index += 1) {
                const locator = args.items[index];
                if (!locator || typeof locator !== "object" || Array.isArray(locator)) {
                    throw agentFailure("invalid_args", `items[${index}] 必须是包含 itemKey/doi/title/docId 的对象`);
                }
                try {
                    resolved.push(await this.resolveAgentItem(locator));
                } catch (error) {
                    if (!error?.agentError) throw error;
                    const info = error.agentError;
                    throw agentFailure(info.code, `items[${index}]：${info.message}`, info.next, info.extra);
                }
            }
            return finish(resolved);
        }
        if (args.itemKeys !== undefined) {
            const keys = this.agentStringList(args.itemKeys, "itemKeys", { required: true, max });
            const resolved = [];
            for (let index = 0; index < keys.length; index += 1) {
                try {
                    resolved.push(await this.resolveAgentItem({ itemKey: keys[index] }));
                } catch (error) {
                    if (!error?.agentError) throw error;
                    const info = error.agentError;
                    throw agentFailure(info.code, `itemKeys[${index}]：${info.message}`, info.next, info.extra);
                }
            }
            return finish(resolved);
        }
        return finish([await this.resolveAgentItem(args)]);
    }

    resolveAgentTargetItem(args = {}) {
        const nested = args.target && typeof args.target === "object" && !Array.isArray(args.target) ? args.target : {};
        return this.resolveAgentItem({
            itemKey: args.targetItemKey !== undefined ? args.targetItemKey : nested.itemKey,
            doi: args.targetDoi !== undefined ? args.targetDoi : nested.doi,
            title: args.targetTitle !== undefined ? args.targetTitle : nested.title
        });
    }

    openStrongConfirmDialog(options = {}) {
        const phrase = String(options.phrase || "确认操作").trim();
        const targets = Array.isArray(options.targets) ? options.targets.filter((entry) => entry && (entry.title || entry.key)) : [];
        const dialog = new Dialog({
            title: options.title || "确认操作",
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body siyuan-plugin-zotero-notes__delete-dialog-body">
                    <div class="siyuan-plugin-zotero-notes__delete-warning">
                        <strong>${escapeHTML(options.warningTitle || "此操作会覆盖或替换已有内容")}</strong>
                        <p>${escapeHTML(options.warningDetail || "请确认目标无误；确认前不会执行任何写入。")}</p>
                        ${options.warningNote ? `<p>${escapeHTML(options.warningNote)}</p>` : ""}
                    </div>
                    ${targets.length ? `<ul class="siyuan-plugin-zotero-notes__delete-list" data-strong-confirm-list>${targets.map((entry) => `<li><strong>${escapeHTML(entry.title || "")}</strong> <span class="siyuan-plugin-zotero-notes__meta">${escapeHTML(entry.key || "")}</span></li>`).join("")}</ul>` : ""}
                    <label class="siyuan-plugin-zotero-notes__delete-check">
                        <input type="checkbox" data-strong-confirm-check>
                        <span>${escapeHTML(options.checkLabel || "我已确认上述目标，并了解此操作可能覆盖已有内容")}</span>
                    </label>
                    <label class="siyuan-plugin-zotero-notes__edit-field">
                        <span class="siyuan-plugin-zotero-notes__edit-label">${escapeHTML(options.phraseLabel || `请输入「${phrase}」以确认`)}</span>
                        <input class="b3-text-field siyuan-plugin-zotero-notes__edit-input" type="text" data-strong-confirm-title autocomplete="off" placeholder="${escapeHTML(phrase)}">
                    </label>
                    <div class="siyuan-plugin-zotero-notes__edit-banner" data-strong-confirm-banner hidden></div>
                </div>
                <div class="b3-dialog__action siyuan-plugin-zotero-notes__dialog-action">
                    <button class="b3-button b3-button--cancel" data-strong-confirm-cancel>${escapeHTML(options.cancelLabel || this.t("cancel"))}</button>
                    <button class="b3-button siyuan-plugin-zotero-notes__delete-confirm" data-strong-confirm-button disabled>${escapeHTML(options.confirmLabel || "确认")}</button>
                </div>`,
            width: "min(600px, calc(100vw - 24px))",
            destroyCallback: () => {
                if (typeof options.onCancel === "function") {
                    try { options.onCancel(); } catch {}
                }
            }
        });
        this.prepareDialog(dialog);
        const check = dialog.element.querySelector("[data-strong-confirm-check]");
        const titleInput = dialog.element.querySelector("[data-strong-confirm-title]");
        const cancel = dialog.element.querySelector("[data-strong-confirm-cancel]");
        const confirm = dialog.element.querySelector("[data-strong-confirm-button]");
        const banner = dialog.element.querySelector("[data-strong-confirm-banner]");
        const state = { busy: false, blocked: false, confirmed: false };
        const satisfied = () => !!check?.checked && String(titleInput?.value || "").trim() === phrase;
        const syncButton = () => {
            if (!confirm) return;
            confirm.disabled = state.busy || state.blocked || !satisfied();
            confirm.textContent = state.busy ? (options.runningLabel || "正在执行…") : (options.confirmLabel || "确认");
        };
        const showError = (message) => {
            if (!banner) return;
            banner.className = "siyuan-plugin-zotero-notes__edit-banner siyuan-plugin-zotero-notes__edit-banner--error";
            banner.innerHTML = `<strong>${escapeHTML(options.errorTitle || "操作失败")}</strong><div>${escapeHTML(message)}</div>`;
            banner.hidden = false;
            try { banner.scrollIntoView?.({ block: "nearest" }); } catch {}
        };
        check?.addEventListener("change", syncButton);
        titleInput?.addEventListener("input", syncButton);
        cancel?.addEventListener("click", () => dialog.destroy());
        confirm?.addEventListener("click", () => {
            if (state.busy || state.blocked || !satisfied()) return;
            state.busy = true;
            state.confirmed = true;
            syncButton();
            if (banner) banner.hidden = true;
            Promise.resolve()
                .then(() => options.onConfirm?.())
                .then((result) => {
                    state.busy = false;
                    syncButton();
                    dialog.destroy();
                    const message = typeof options.successMessage === "function" ? options.successMessage(result) : options.successMessage;
                    if (message) showMessage(message, 6000);
                })
                .catch((error) => {
                    state.busy = false;
                    syncButton();
                    showError(errorMessage(error));
                    this.reportFailure?.(error);
                });
        });
        syncButton();
        return dialog;
    }


    async agentEnvironmentReport() {
        const rows = [];
        let zoteroOK = false;
        let zoteroDetail = "";
        try {
            const result = await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
            zoteroOK = !!result?.serverID;
            zoteroDetail = zoteroOK ? `文库 ID ${result.serverID}` : "未返回文库 ID";
        } catch (error) {
            zoteroDetail = errorMessage(error);
        }
        rows.push({ key: "zotero", label: "Zotero 连接", ok: zoteroOK, detail: zoteroDetail });
        let pdfOK = false;
        let pdfDetail = "";
        const executable = cleanText(this.settings?.pdf2zhPath) || "pdf2zh";
        try {
            const runner = typeof this.processRunner === "function" ? this.processRunner : this.defaultProcessRunner?.bind(this);
            if (typeof runner !== "function") throw new Error("pdf2zh 运行器不可用");
            const result = await runner(executable, ["--help"], { signal: AbortSignal.timeout(15000) });
            pdfOK = !result || result.code === 0;
            pdfDetail = pdfOK ? "可执行" : `退出码 ${result?.code}`;
        } catch (error) {
            pdfDetail = errorMessage(error);
        }
        rows.push({ key: "pdf2zh", label: "pdf2zh 可执行文件", ok: pdfOK, detail: `${executable} · ${pdfDetail}` });
        const secrets = Array.isArray(this.settings?.translationSecretNames) ? this.settings.translationSecretNames : [];
        rows.push({ key: "secrets", label: "翻译密钥名称", ok: secrets.length > 0, detail: secrets.length ? secrets.join(", ") : "未配置（仅翻译时需要）" });
        const itemCount = Array.isArray(this.library?.items) ? this.library.items.length : 0;
        rows.push({ key: "items", label: "文库条目", ok: true, detail: `${itemCount} 篇` });
        const bindingCount = Object.keys(this.bindings || {}).length;
        rows.push({ key: "bindings", label: "论文文档绑定", ok: bindingCount > 0, detail: `${bindingCount} 篇` });
        return {
            rows,
            checks: {
                zotero: { ok: zoteroOK, detail: zoteroDetail },
                pdf2zh: { ok: pdfOK, detail: pdfDetail, executable },
                secrets: { ok: secrets.length > 0, names: secrets },
                items: { count: itemCount },
                bindings: { count: bindingCount }
            }
        };
    }

    async agentAttachmentImportPlan(items) {
        const ledger = await this.attachmentLedgerData();
        const entries = ledger?.entries || {};
        const serverID = cleanText(this.library?.serverID);
        const plan = [];
        for (const item of items || []) {
            if (!item?.key) continue;
            const attachments = await this.itemFileAttachments(item);
            for (const attachment of attachments) {
                const attachmentKey = cleanText(attachment?.key || attachment?.data?.key);
                if (!attachmentKey) continue;
                const data = attachment.data || {};
                const filename = cleanText(data.filename || data.title) || `${attachmentKey}.pdf`;
                const previous = entries[this.attachmentLedgerKey(item.key, attachmentKey, serverID)] || null;
                let action = previous?.assetPath ? "unchanged" : "import";
                let hash = "";
                let size = 0;
                let error = "";
                if (previous?.assetPath) {
                    try {
                        const source = await this.readZoteroAttachment(attachment);
                        const bytes = source.bytes instanceof Uint8Array ? source.bytes : new Uint8Array(source.bytes || []);
                        hash = this.attachmentBytesHash(bytes);
                        size = bytes.byteLength;
                        action = previous.hash !== hash || Number(previous.size) !== size ? "overwrite" : "unchanged";
                    } catch (readError) {
                        action = "failed";
                        error = errorMessage(readError);
                    }
                }
                plan.push({
                    itemKey: item.key,
                    itemTitle: itemTitle(item),
                    attachmentKey,
                    filename,
                    contentType: cleanText(data.contentType),
                    linkMode: cleanText(data.linkMode),
                    previousAssetPath: cleanText(previous?.assetPath),
                    action,
                    hash,
                    size,
                    error
                });
            }
        }
        return plan;
    }

    agentLibraryCapabilitySpecs() {
        const actions = ["list_items", "get_item", "list_collections", "statistics", "export_statistics_csv", "check_connection", "environment_check", "binding_check"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            query: { type: "string", description: "Search text for title, authors, year, tags, DOI, or item key." },
            status: { type: "string", enum: ["all", "unset", ...READ_STATUSES], description: "Reading status filter for list_items." },
            limit: { type: "integer", minimum: 1, maximum: 200 },
            offset: { type: "integer", minimum: 0 },
            collectionKey: { type: "string", description: "Filter list_items by Zotero collection key." }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_library",
                "Zotero library and diagnostics",
                "Inspect the Zotero library: list_items (search/filter/paginate), get_item (metadata, binding, attachments, read state), list_collections, statistics, export_statistics_csv, check_connection, environment_check (Zotero/pdf2zh/secrets/items/bindings), binding_check. Args: {action, ...}. Single-item actions accept itemKey/doi/title/docId, or use the current bound document / Dock selection. Use refresh_library to refresh the cache.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_library", actions, {
                    list_items: async (a) => {
                        const query = this.agentText(a.query, "query");
                        const status = this.agentChoice(a.status ?? "all", "status", ["all", "unset", ...READ_STATUSES], { required: false }) || "all";
                        const limit = this.agentNumber(a.limit, "limit", { integer: true, min: 1, max: 200 }) ?? 50;
                        const offset = this.agentNumber(a.offset, "offset", { integer: true, min: 0 }) ?? 0;
                        const collectionKey = this.agentText(a.collectionKey, "collectionKey");
                        const normalizedQuery = agentTitleKey(query);
                        const filtered = this.agentItems().filter((item) => {
                            if (status !== "all") {
                                const current = this.readStateFor(item.key).status || "unset";
                                if (current !== status) return false;
                            }
                            if (collectionKey && !(Array.isArray(item.data?.collections) && item.data.collections.includes(collectionKey))) return false;
                            if (normalizedQuery) {
                                const tags = (item.data?.tags || []).map((tag) => cleanText(typeof tag === "string" ? tag : tag?.tag)).join(" ");
                                const haystack = agentTitleKey(`${itemTitle(item)} ${itemAuthors(item)} ${itemYear(item)} ${tags} ${cleanText(item.data?.DOI || item.data?.doi)} ${item.key}`);
                                if (!haystack.includes(normalizedQuery)) return false;
                            }
                            return true;
                        });
                        const page = filtered.slice(offset, offset + limit).map((item) => {
                            const binding = this.bindings?.[this.bindingKey(item.key)] || null;
                            const state = this.readStateFor(item.key);
                            return {
                                ...this.agentItemSummary(item),
                                itemType: cleanText(item.data?.itemType),
                                tags: (item.data?.tags || []).map((tag) => cleanText(typeof tag === "string" ? tag : tag?.tag)).filter(Boolean),
                                collections: Array.isArray(item.data?.collections) ? item.data.collections : [],
                                bound: !!(binding?.parentDocId || binding?.noteDocId),
                                parentDocId: cleanText(binding?.parentDocId),
                                noteDocId: cleanText(binding?.noteDocId),
                                readState: { status: state.status, progress: state.progress },
                                hasPdf: this.pdfAttachments(item).length > 0
                            };
                        });
                        return {
                            summary: `找到 ${filtered.length} 篇文献，返回 ${page.length} 篇`,
                            data: { total: filtered.length, offset, limit, items: page },
                            next: "使用 itemKey 调用其它能力；结果被截断时可增大 offset 或缩小查询。"
                        };
                    },
                    get_item: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const data = item.data || {};
                        const binding = this.bindings?.[this.bindingKey(item.key)] || null;
                        const state = this.readStateFor(item.key);
                        const attachments = (Array.isArray(item.attachments) ? item.attachments : []).map((attachment) => {
                            const info = attachment.data || {};
                            return {
                                attachmentKey: cleanText(attachment.key),
                                title: cleanText(info.title),
                                filename: cleanText(info.filename),
                                contentType: cleanText(info.contentType),
                                linkMode: cleanText(info.linkMode),
                                isPdf: info.contentType === "application/pdf" || /\.pdf$/i.test(info.filename || ""),
                                isFile: this.isFileAttachment(attachment)
                            };
                        });
                        return {
                            summary: `${itemTitle(item)}（${item.key}）`,
                            data: {
                                item: {
                                    ...this.agentItemSummary(item),
                                    key: item.key,
                                    itemType: cleanText(data.itemType),
                                    publicationTitle: cleanText(data.publicationTitle),
                                    publisher: cleanText(data.publisher),
                                    date: cleanText(data.date),
                                    url: cleanText(data.url),
                                    abstractNote: cleanText(data.abstractNote),
                                    tags: (data.tags || []).map((tag) => cleanText(typeof tag === "string" ? tag : tag?.tag)).filter(Boolean),
                                    collections: Array.isArray(data.collections) ? data.collections : []
                                },
                                readState: { ...state, label: this.readStatusLabel(state) },
                                binding: binding ? {
                                    parentDocId: cleanText(binding.parentDocId),
                                    noteDocId: cleanText(binding.noteDocId),
                                    noteKey: cleanText(binding.noteKey),
                                    library: cleanText(binding.library),
                                    path: cleanText(binding.path),
                                    stale: binding.stale === true,
                                    zoteroDeleted: binding.zoteroDeleted === true
                                } : null,
                                attachments,
                                manualRelations: this.manualRelationKeys(item.key)
                            },
                            next: "可继续调用 zotero_item、zotero_related、zotero_reading 或 zotero_citations 操作该文献。"
                        };
                    },
                    list_collections: async () => {
                        const collections = Array.isArray(this.library?.collections) ? this.library.collections : Object.values(this.library?.collectionObjects || {});
                        const rows = collections.map((collection) => {
                            const key = cleanText(collection?.key || collection?.data?.key);
                            const name = cleanText(collection?.data?.name ?? collection?.name) || key;
                            const parentKey = cleanText(collection?.data?.parentCollection ?? collection?.parentCollection);
                            const count = (this.library?.items || []).filter((item) => Array.isArray(item.data?.collections) && item.data.collections.includes(key)).length;
                            return { collectionKey: key, name, parentKey: parentKey === "false" ? "" : parentKey, itemCount: count };
                        }).filter((row) => row.collectionKey);
                        return {
                            summary: `共 ${rows.length} 个分类`,
                            data: { collections: rows },
                            next: "可用 collectionKey 过滤 zotero_library list_items。"
                        };
                    },
                    statistics: async () => {
                        const stats = await this.collectStatistics();
                        return {
                            summary: `文库 ${stats.totals?.items || 0} 篇，已绑定论文文档 ${stats.totals?.boundPapers || 0} 篇`,
                            data: stats,
                            next: "如需文件，可调用 zotero_library export_statistics_csv。"
                        };
                    },
                    export_statistics_csv: async () => {
                        const stats = await this.collectStatistics();
                        const result = await this.exportStatisticsCsv(stats);
                        return {
                            summary: `已导出统计 CSV：${result.path}（${result.rows} 行）`,
                            data: result,
                            next: "文件已写入思源数据目录；可将 path 告知用户。"
                        };
                    },
                    check_connection: async () => {
                        const result = await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
                        if (!result?.serverID) throw agentFailure("failed", "Zotero 10+ required", "请确认本机 Zotero 已启动并启用本地 API（需要 Zotero 10+）。");
                        return {
                            summary: `Zotero 连接正常（文库 ID ${result.serverID}）`,
                            data: { connected: true, serverID: cleanText(result.serverID) },
                            next: "连接正常，可继续刷新或查询文库。"
                        };
                    },
                    environment_check: async () => {
                        const report = await this.agentEnvironmentReport();
                        const failed = report.rows.filter((row) => !row.ok && !["secrets", "bindings"].includes(row.key));
                        return {
                            summary: failed.length ? `环境自检发现 ${failed.length} 项异常` : "环境自检完成，关键检查均通过",
                            data: report,
                            next: "根据 checks 中未通过的项修复配置；翻译密钥与绑定项在首次使用前为空属于正常情况。"
                        };
                    },
                    binding_check: async () => {
                        const issues = await this.inspectBindingIssues();
                        const rows = issues.map((issue) => ({
                            itemKey: issue.item?.key || issue.itemKey || "",
                            title: itemTitle(issue.item),
                            parentDocId: cleanText(issue.binding?.parentDocId),
                            noteDocId: cleanText(issue.binding?.noteDocId),
                            parentMissing: issue.inspection?.boundParentExists === false,
                            noteMissing: issue.inspection?.boundNoteExists === false,
                            path: cleanText(issue.binding?.path)
                        }));
                        return {
                            summary: rows.length ? `发现 ${rows.length} 个失效绑定` : "未发现失效绑定",
                            data: { issues: rows, count: rows.length },
                            next: rows.length ? "可对具体条目调用 zotero_paper inspect_binding / recover_binding 进行恢复。" : "绑定状态正常。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentUiCapabilitySpecs() {
        const actions = [
            "open_dock", "open_resource_page", "open_zotero_link", "open_settings", "open_environment_check", "open_onboarding", "open_secrets",
            "open_binding_issues", "open_note_picker", "open_citation_selector", "open_citation_style_dialog", "open_export_dialog",
            "open_import_dialog", "open_advanced_import_dialog", "open_item_edit_dialog", "open_related_dialog",
            "open_reading_state_dialog", "open_translation_dialog", "open_move_library_dialog", "open_library_manager",
            "open_statistics_dialog", "open_paper_database", "open_annotation_picker", "open_intake_dialog"
        ];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys for batch UI actions." },
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators for batch UI actions." },
            name: { type: "string", description: "Paper library database name for open_paper_database." },
            href: { type: "string", description: "A zotero:// link for open_zotero_link (any zotero:// URL, e.g. citation/select/open-pdf link)." }
        };
        const opened = (summary, next, data = {}) => ({
            status: "awaiting_user_action",
            summary,
            data: { opened: true, ...data },
            next: next || "请在思源界面中继续操作；完成后可再调用对应能力读取或写入。"
        });
        return [
            this.agentCapabilitySpec(
                "zotero_ui",
                "Open Zotero plugin UI entry points",
                "Open plugin UI surfaces when a human needs to interact: dock, resource page, settings, environment check, onboarding, secrets variables, binding issues, note picker, citation selector/style, export/import dialogs, item edit, related, reading state, translation, move library, library manager, statistics, paper database, annotation picker, intake dialog. Prefer direct domain capabilities when the agent can complete the task without UI.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_ui", actions, {
                    open_dock: async () => {
                        this.focusDock({ skipSyncProgress: true });
                        return opened("已打开/聚焦 Zotero 文库面板", "可在面板中选择条目后继续使用其它能力。");
                    },
                    open_resource_page: async () => {
                        this.openResourcePage();
                        return opened("已打开 Zotero 资源页");
                    },
                    open_zotero_link: async (a) => {
                        const href = this.agentText(a.href, "href", { required: true });
                        if (!/^zotero:\/\//i.test(href)) throw agentFailure("invalid_args", "href 必须是 zotero:// 链接", "请传入引用、条目、PDF 或标注的 zotero:// 链接。");
                        let isOpened = false;
                        try {
                            isOpened = this.openZoteroUri(href);
                        } catch (error) {
                            throw agentFailure("failed", `打开 Zotero 链接失败：${errorMessage(error)}`, "请确认思源桌面端允许打开 zotero:// 链接。");
                        }
                        if (!isOpened) throw agentFailure("failed", "无法打开 Zotero 链接", "请确认链接格式有效且思源桌面端可调用系统链接。");
                        return opened("已在 Zotero 中打开该链接", "Zotero 已处理该链接；如需继续操作请回到思源。", { href });
                    },
                    open_settings: async () => {
                        if (typeof this.openSetting !== "function") throw agentFailure("unavailable", "当前宿主未提供插件设置入口", "请从思源插件设置中打开本插件设置。");
                        await this.openSetting();
                        return opened("已打开 Zotero 笔记插件设置");
                    },
                    open_environment_check: async () => {
                        const pending = this.openEnvironmentCheck();
                        if (pending && typeof pending.catch === "function") pending.catch((error) => this.notify?.(errorMessage(error), FAILURE_MESSAGE_MS));
                        return opened("已打开环境自检对话框", "如需结构化结果，请直接调用 zotero_library environment_check。");
                    },
                    open_onboarding: async () => {
                        this.openOnboarding();
                        return opened("已打开使用引导");
                    },
                    open_secrets: async () => {
                        this.openSecretsVariables();
                        return opened("已尝试打开思源「密钥和变量」设置", "密钥值只能由用户在思源设置中填写；请不要向智能体提供密钥值。");
                    },
                    open_binding_issues: async () => {
                        await this.openBindingIssueDialog();
                        return opened("已打开失效绑定检查");
                    },
                    open_note_picker: async () => {
                        this.openNotePicker();
                        return opened("已打开笔记选择器", "如需直接创建或打开，可调用 zotero_paper open_note 并传入定位信息。");
                    },
                    open_citation_selector: async () => {
                        this.openCitationSelector();
                        return opened("已打开引用选择器", "如需直接插入，可调用 zotero_citations insert。");
                    },
                    open_citation_style_dialog: async () => {
                        this.openCitationStyleDialog();
                        return opened("已打开引用样式对话框", "如需直接切换，可调用 zotero_citations set_style。");
                    },
                    open_export_dialog: async () => {
                        this.openExportDialog();
                        return opened("已打开导出对话框", "如需直接导出，可调用 zotero_export document / citations。");
                    },
                    open_import_dialog: async () => {
                        this.openImportDialog();
                        return opened("已打开导入文献对话框", "如需直接导入，可调用 zotero_import papers。");
                    },
                    open_advanced_import_dialog: async () => {
                        this.openAdvancedImportDialog();
                        return opened("已打开检索 / PDF 导入对话框", "如需直接检索或解析 PDF，可调用 zotero_import lookup / import_identifier / extract_pdf。");
                    },
                    open_item_edit_dialog: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        this.openItemEditDialog(item);
                        return opened(`已打开条目编辑对话框：${itemTitle(item)}`, "用户在界面保存后才写入 Zotero；如需智能体直接写入，请用 zotero_item update。", { itemKey: item.key });
                    },
                    open_related_dialog: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        this.openRelatedDialog(item);
                        return opened(`已打开相关文献对话框：${itemTitle(item)}`, "如需直接操作，可用 zotero_related list/add/remove。", { itemKey: item.key });
                    },
                    open_reading_state_dialog: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        this.openReadingStateDialog(items.map((item) => item.key), { persist: false });
                        return opened(`已打开阅读状态对话框（${items.length} 条）`, "如需直接设置，可用 zotero_reading set_state。", { itemKeys: items.map((item) => item.key) });
                    },
                    open_translation_dialog: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        this.openTranslationDialog(item);
                        return opened(`已打开翻译对话框：${itemTitle(item)}`, "如需直接开始翻译，可用 translate_paper 或 zotero_translation submit。", { itemKey: item.key });
                    },
                    open_move_library_dialog: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = this.bindings?.[this.bindingKey(item.key)];
                        if (!binding?.parentDocId) throw agentFailure("not_found", "该文献尚未创建论文页，无法移动文库", "请先调用 zotero_paper open_home/open_note 创建论文页，或直接使用 zotero_item move_to_library。");
                        this.openMoveLibraryDialog(item);
                        return opened(`已打开移动文库对话框：${itemTitle(item)}`, "如需智能体直接移动，可用 zotero_item move_to_library。", { itemKey: item.key });
                    },
                    open_library_manager: async () => {
                        this.openLibraryManager();
                        return opened("已打开文献库管理器", "如需直接操作，可用 zotero_libraries list/create/set_default/open_database。");
                    },
                    open_statistics_dialog: async () => {
                        this.openStatisticsDialog();
                        return opened("已打开阅读统计对话框", "如需结构化数据，可用 zotero_library statistics。");
                    },
                    open_paper_database: async (a) => {
                        const name = this.agentText(a.name, "name");
                        await this.openPaperDatabase(name);
                        return { summary: `已打开文献数据库${name ? `：${name}` : ""}`, data: { opened: true, name }, next: "数据库文档已在思源中打开。" };
                    },
                    open_annotation_picker: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const annotations = await this.fetchAnnotations(item);
                        if (!annotations.length) throw agentFailure("not_found", "该文献没有可跳转的 PDF 标注", "可先用 zotero_item list_annotations 确认是否存在标注。");
                        const pending = this.openAnnotationPicker(item);
                        if (pending && typeof pending.catch === "function") pending.catch((error) => this.notify?.(errorMessage(error), FAILURE_MESSAGE_MS));
                        return opened(`已打开标注选择器：${itemTitle(item)}（${annotations.length} 条）`, "如需直接跳转，可用 zotero_item open_annotation 并传入 annotationKey。", { itemKey: item.key, count: annotations.length });
                    },
                    open_intake_dialog: async () => {
                        const result = await this.intakeNewPapers();
                        const candidates = Number(result?.candidates) || 0;
                        if (candidates > 0) {
                            return opened(`已打开新增文献导入对话框（${candidates} 条候选）`, "如需智能体直接导入，可用 zotero_libraries intake_candidates 查询候选，再调用 intake 传入 keys。", { candidates });
                        }
                        return { summary: "没有待导入的新增文献或已更新基线", data: result || {}, next: "如需查看候选，可用 zotero_libraries intake_candidates。" };
                    }
                }, args)
            )
        ];
    }


    agentPaperCapabilitySpecs() {
        const actions = ["open_home", "open_note", "refresh_metadata", "refresh_homepage", "inspect_binding", "recover_binding", "preview_note_sync", "sync_note", "auto_sync_notes", "apply_default_tags", "apply_default_tags_all"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Batch item locators for open_home, open_note, or refresh_metadata (mirrors the resource page batch actions)." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Batch item keys for open_home, open_note, or refresh_metadata." },
            recoveryAction: { type: "string", enum: ["rebuild-note", "rebind-note", "rebuild-paper", "rebind-paper"], description: "Recovery action for recover_binding." }
        };
        const requireBinding = (item, withNote = false) => {
            const binding = this.bindings?.[this.bindingKey(item.key)];
            if (!binding?.parentDocId) {
                throw agentFailure("not_found", `文献 ${item.key} 尚未绑定论文页`, "请先调用 zotero_paper open_home 或 open_note 创建论文页与 Note。");
            }
            if (withNote && !binding.noteDocId) {
                throw agentFailure("not_found", `文献 ${item.key} 尚未绑定 Note`, "请先调用 zotero_paper open_note 创建或打开 Note。");
            }
            return binding;
        };
        const isBatchRequest = (a) => Array.isArray(a?.items) || Array.isArray(a?.itemKeys);
        const runBatch = async (a, operation) => {
            const items = await this.resolveAgentItems(a, { max: 100 });
            const results = [];
            for (const item of items) {
                try {
                    const outcome = await operation(item);
                    results.push({ itemKey: item.key, title: itemTitle(item), ok: true, ...(outcome || {}) });
                } catch (error) {
                    const info = error?.agentError;
                    results.push({ itemKey: item.key, title: itemTitle(item), ok: false, code: info?.code || "failed", error: info?.message || errorMessage(error) });
                }
            }
            const failed = results.filter((row) => !row.ok).length;
            return { results, count: results.length, failed };
        };
        const openPaperTarget = async (item, target) => {
            const label = target === "home" ? "论文首页" : "Note";
            const binding = this.bindings?.[this.bindingKey(item.key)];
            if (binding?.parentDocId) {
                const inspection = await this.inspectBindingDocuments(binding, item);
                if (!inspection.boundParentExists || !inspection.boundNoteExists) {
                    const pending = this.openBindingRecovery(item, binding, inspection);
                    if (pending && typeof pending.catch === "function") pending.catch((error) => this.notify?.(errorMessage(error), FAILURE_MESSAGE_MS));
                    return { status: "awaiting_user_action", recoveryMode: inspection.recoveryMode, inspection };
                }
            }
            const result = await this.createOrOpen(item, { openTarget: target });
            if (result?.status === "failed") throw agentFailure("failed", `无法创建或打开${label}（请先在设置中选择笔记本）`, "调用 zotero_settings update 设置 notebook 后重试。");
            if (result?.status === "recovery-required") throw agentFailure("failed", "论文绑定需要恢复", "调用 zotero_paper inspect_binding 查看详情，再调用 recover_binding。");
            return { status: "opened", ...(result || {}) };
        };
        const refreshMetadataForAgent = async (item) => {
            const result = await this.refreshMetadata(item, { notify: false });
            if (!result || result.status === "skipped") throw agentFailure("not_found", "无法刷新元数据：条目未绑定论文页或 Zotero 不可用", "请先创建论文页并确认 Zotero 已启动；可调用 zotero_paper open_home 后重试。");
            if (result.status === "failed") throw agentFailure("failed", result.error || "刷新元数据失败", "请检查 Zotero 连接后重试。");
            return { itemKey: item.key, ...result };
        };
        return [
            this.agentCapabilitySpec(
                "zotero_paper",
                "Paper homepage and Note lifecycle",
                "Manage a paper's SiYuan homepage and Note: open_home, open_note, refresh_metadata (fresh Zotero metadata + homepage), refresh_homepage, inspect_binding, recover_binding (rebuild/rebind paper or Note), preview_note_sync (markdown + sanitized warnings + format losses), sync_note (write Note back to Zotero), auto_sync_notes, apply_default_tags, apply_default_tags_all. Locate by itemKey/doi/title/docId or current bound document/Dock selection.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_paper", actions, {
                    open_home: async (a) => {
                        const target = "home";
                        if (isBatchRequest(a)) {
                            const batch = await runBatch(a, (item) => openPaperTarget(item, target));
                            return {
                                summary: `已批量处理 ${batch.count} 篇论文首页${batch.failed ? `，失败 ${batch.failed} 篇` : ""}`,
                                data: batch,
                                next: batch.failed ? "检查 results 中 ok=false 的项后重试；需要恢复绑定的条目可调用 inspect_binding / recover_binding。" : "论文首页已打开；可继续调用 open_note 或 refresh_metadata。"
                            };
                        }
                        const item = await this.resolveAgentItem(a);
                        const outcome = await openPaperTarget(item, target);
                        if (outcome.status === "awaiting_user_action") {
                            return {
                                status: "awaiting_user_action",
                                summary: `检测到 ${itemTitle(item)} 的绑定文档缺失，已打开恢复对话框`,
                                data: { itemKey: item.key, recoveryMode: outcome.recoveryMode, inspection: outcome.inspection },
                                next: "请用户在恢复对话框中选择动作；或直接调用 zotero_paper recover_binding 并指定 recoveryAction。"
                            };
                        }
                        return {
                            summary: `已打开论文首页：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...outcome },
                            next: "首页会自动刷新元数据；可继续调用 refresh_metadata 或 open_note。"
                        };
                    },
                    open_note: async (a) => {
                        const target = "note";
                        if (isBatchRequest(a)) {
                            const batch = await runBatch(a, (item) => openPaperTarget(item, target));
                            return {
                                summary: `已批量处理 ${batch.count} 篇论文 Note${batch.failed ? `，失败 ${batch.failed} 篇` : ""}`,
                                data: batch,
                                next: batch.failed ? "检查 results 中 ok=false 的项后重试；需要恢复绑定的条目可调用 inspect_binding / recover_binding。" : "Note 已打开；可继续调用 preview_note_sync 预览回传。"
                            };
                        }
                        const item = await this.resolveAgentItem(a);
                        const outcome = await openPaperTarget(item, target);
                        if (outcome.status === "awaiting_user_action") {
                            return {
                                status: "awaiting_user_action",
                                summary: `检测到 ${itemTitle(item)} 的绑定文档缺失，已打开恢复对话框`,
                                data: { itemKey: item.key, recoveryMode: outcome.recoveryMode, inspection: outcome.inspection },
                                next: "请用户在恢复对话框中选择动作；或直接调用 zotero_paper recover_binding 并指定 recoveryAction。"
                            };
                        }
                        return {
                            summary: `已打开/创建 Note：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...outcome },
                            next: "可继续调用 zotero_paper preview_note_sync 预览回传，再调用 sync_note 写回 Zotero。"
                        };
                    },
                    refresh_metadata: async (a) => {
                        if (isBatchRequest(a)) {
                            const batch = await runBatch(a, (item) => refreshMetadataForAgent(item));
                            return {
                                summary: `已批量刷新 ${batch.count} 篇文献元数据与首页${batch.failed ? `，失败 ${batch.failed} 篇` : ""}`,
                                data: batch,
                                next: batch.failed ? "检查 results 中 ok=false 的项后重试；确认 Zotero 已启动且条目已绑定论文页。" : "元数据与首页已更新；可用 inspect_binding 核对绑定。"
                            };
                        }
                        const item = await this.resolveAgentItem(a);
                        const result = await refreshMetadataForAgent(item);
                        return {
                            summary: `已刷新元数据与首页：${itemTitle(item)}`,
                            data: result,
                            next: "如需仅刷新首页内容而不拉取最新元数据，可调用 refresh_homepage。"
                        };
                    },
                    refresh_homepage: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const result = await this.refreshHomepage(item, { fresh: true, notify: false });
                        if (!result || result.status === "skipped") throw agentFailure("not_found", "无法刷新首页：条目未绑定论文页或 Zotero 不可用", "请先创建论文页并确认 Zotero 已启动后重试。");
                        if (result.status === "failed") throw agentFailure("failed", result.error || "刷新首页失败", "请检查 Zotero 连接后重试。");
                        return {
                            summary: `已刷新论文首页：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...result },
                            next: "首页受管区已更新，用户手写内容保持不变。"
                        };
                    },
                    inspect_binding: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = requireBinding(item);
                        const inspection = await this.inspectBindingDocuments(binding, item);
                        return {
                            summary: inspection.boundParentExists && inspection.boundNoteExists ? "绑定文档完整" : "发现绑定文档缺失，需要恢复",
                            data: {
                                itemKey: item.key,
                                title: itemTitle(item),
                                binding: {
                                    parentDocId: cleanText(binding.parentDocId),
                                    noteDocId: cleanText(binding.noteDocId),
                                    noteKey: cleanText(binding.noteKey),
                                    path: cleanText(binding.path),
                                    library: cleanText(binding.library)
                                },
                                inspection
                            },
                            next: inspection.boundParentExists && inspection.boundNoteExists ? "可调用 recover_binding 重新绑定或直接打开文档。" : "根据缺失情况调用 recover_binding，并选择 rebuild-note/rebind-note/rebuild-paper/rebind-paper。"
                        };
                    },
                    recover_binding: async (a) => {
                        const recoveryAction = this.agentChoice(a.recoveryAction, "recoveryAction", ["rebuild-note", "rebind-note", "rebuild-paper", "rebind-paper"], { required: true });
                        const item = await this.resolveAgentItem(a);
                        const binding = requireBinding(item);
                        const inspection = await this.inspectBindingDocuments(binding, item);
                        const result = await this.recoverBindingDocument(item, binding, recoveryAction, inspection);
                        return {
                            summary: `已执行绑定恢复（${recoveryAction}）：${itemTitle(item)}`,
                            data: { itemKey: item.key, recoveryAction, binding: result },
                            next: "可调用 zotero_paper inspect_binding 再次核对绑定文档是否完整。"
                        };
                    },
                    preview_note_sync: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = requireBinding(item, true);
                        const preview = await this.prepareNoteSyncPreview(binding, item);
                        const warnings = Array.isArray(preview.sanitized?.warnings) ? preview.sanitized.warnings : [];
                        const losses = analyzeFormatLosses(preview.rawMarkdown, preview.convertedHTML);
                        return {
                            summary: `回传预览已生成：${itemTitle(item)}（${losses.length ? `可能丢失 ${losses.length} 类格式` : "未检测到已知格式丢失"}）`,
                            data: {
                                itemKey: item.key,
                                noteDocId: binding.noteDocId,
                                rawMarkdown: preview.rawMarkdown,
                                markdown: preview.markdown,
                                warnings,
                                losses
                            },
                            next: "把 warnings/losses 告知用户；确认后调用 zotero_paper sync_note 写回 Zotero。"
                        };
                    },
                    sync_note: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = requireBinding(item, true);
                        if (typeof this.openNoteSyncPreviewDialog !== "function") throw agentFailure("unavailable", "当前插件版本不支持回传预览确认对话框", "请更新插件后重试。");
                        const preview = await this.enqueueStrict(() => this.prepareNoteSyncPreview(binding, item));
                        const pending = this.openNoteSyncPreviewDialog(item, binding, preview);
                        if (pending && typeof pending.catch === "function") pending.catch(() => {});
                        const warnings = Array.isArray(preview?.sanitized?.warnings) ? preview.sanitized.warnings : [];
                        const losses = analyzeFormatLosses(preview?.rawMarkdown || "", preview?.convertedHTML || "");
                        return {
                            status: "awaiting_confirmation",
                            summary: `已打开回传预览对话框：${itemTitle(item)}，等待用户确认回传`,
                            data: { itemKey: item.key, noteDocId: binding.noteDocId, noteKey: cleanText(binding.noteKey), warnings, losses, requiresConfirmation: true, confirmationMode: "note-sync-preview" },
                            next: "请在回传预览对话框检查渲染与格式丢失提示，点击「确认回传」后才会写入 Zotero；取消或关闭则不会回传。"
                        };
                    },
                    auto_sync_notes: async () => {
                        if (typeof this.openNoteSyncPreviewDialog !== "function" || typeof this.agentAutoSyncEntries !== "function") throw agentFailure("unavailable", "当前插件版本不支持逐篇回传预览确认", "请更新插件后重试。");
                        const pending = await this.agentAutoSyncEntries();
                        const entries = Array.isArray(pending?.entries) ? pending.entries : [];
                        const initialFailed = Number(pending?.failed) || 0;
                        if (!entries.length) {
                            return {
                                summary: initialFailed ? `没有待回传的 Note，另有 ${initialFailed} 篇读取失败` : "没有需要回传的 Note（内容与上次回传一致）",
                                data: { changed: 0, uploaded: 0, failed: initialFailed, itemKeys: [] },
                                next: initialFailed ? "检查读取失败的 Note 文档后重试。" : "所有已绑定 Note 均已与 Zotero 同步。"
                            };
                        }
                        const first = entries[0];
                        let firstPreview;
                        try {
                            firstPreview = await this.enqueueStrict(() => this.prepareNoteSyncPreview(first.binding, first.item));
                        } catch (error) {
                            throw agentFailure("failed", `无法生成回传预览：${errorMessage(error)}`, "请确认 Note 文档可读取后重试。");
                        }
                        const run = (async () => {
                            let uploaded = 0;
                            let failed = initialFailed;
                            for (let index = 0; index < entries.length; index += 1) {
                                const entry = entries[index];
                                let preview = index === 0 ? firstPreview : null;
                                if (!preview) {
                                    try {
                                        preview = await this.enqueueStrict(() => this.prepareNoteSyncPreview(entry.binding, entry.item));
                                    } catch {
                                        failed += 1;
                                        continue;
                                    }
                                }
                                let outcome;
                                try {
                                    outcome = await this.openNoteSyncPreviewDialog(entry.item, entry.binding, preview);
                                } catch {
                                    failed += 1;
                                    continue;
                                }
                                if (outcome?.status === "synced") uploaded += 1;
                                else if (outcome?.status === "failed") failed += 1;
                                else return { status: "cancelled", uploaded, failed, remaining: entries.length - index - 1 };
                            }
                            return { status: uploaded || failed ? "completed" : "unchanged", uploaded, failed };
                        })();
                        if (run && typeof run.catch === "function") run.catch(() => {});
                        return {
                            status: "awaiting_confirmation",
                            summary: `已打开回传预览对话框（共 ${entries.length} 篇 Note 有改动，将逐篇确认回传），等待用户确认`,
                            data: { itemKeys: entries.map((entry) => entry.item.key), count: entries.length, requiresConfirmation: true, confirmationMode: "note-sync-preview" },
                            next: "请在回传预览对话框检查渲染与格式丢失提示后点击「确认回传」；每篇确认后才会写入 Zotero，取消当前对话框会停止后续回传。"
                        };
                    },
                    apply_default_tags: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = requireBinding(item);
                        const applied = await this.applyDefaultPaperTags(binding.parentDocId);
                        return {
                            summary: applied ? `已为论文页补充默认标签：${itemTitle(item)}` : "论文页已包含默认标签，无需变更",
                            data: { itemKey: item.key, parentDocId: binding.parentDocId, applied: !!applied, tags: this.settings?.defaultPaperTags || "" },
                            next: "如需修改默认标签，可先用 zotero_settings update 更新 defaultPaperTags，再调用 apply_default_tags_all。"
                        };
                    },
                    apply_default_tags_all: async () => {
                        const result = await this.applyDefaultPaperTagsToAll();
                        return {
                            summary: `已为 ${result.applied || 0} 篇论文文档应用默认标签${result.errors?.length ? `，失败 ${result.errors.length} 条` : ""}`,
                            data: result,
                            next: result.errors?.length ? "检查 errors 中失败的文档后重试。" : "默认标签已应用到全部绑定论文页。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentItemCapabilitySpecs() {
        const actions = ["preview_delete", "delete", "open_pdf", "list_annotations", "open_annotation", "import_annotations", "open_in_zotero", "get_edit_fields", "update", "move_to_library", "remove_from_library"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators for batch operations." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys for batch operations." },
            annotationKey: { type: "string", description: "Annotation key for open_annotation." },
            fields: { type: "object", additionalProperties: { type: "string" }, description: "Zotero field key -> new text value for update (title, creators, date, publicationTitle, DOI, abstractNote, tags, ...)." },
            expectedVersion: { type: "integer", minimum: 0, description: "Optional optimistic concurrency version from get_edit_fields." },
            library: { type: "string", description: "Target paper library name for move_to_library / remove_from_library." }
        };
        const fieldValue = (loaded, spec) => {
            if (spec.kind === "creators") return creatorsToText(loaded.data.creators);
            if (spec.kind === "tags") return tagsToText(loaded.data.tags);
            return String(loaded.data[spec.key] ?? "");
        };
        return [
            this.agentCapabilitySpec(
                "zotero_item",
                "Zotero item actions",
                "Act on Zotero items: preview_delete, delete (single or batch via itemKeys/items; opens the existing strong delete confirmation dialog and never deletes before user confirmation), open_pdf, list_annotations, open_annotation, import_annotations, open_in_zotero, get_edit_fields, update (PATCH fields with version protection), move_to_library, remove_from_library. Locate by itemKey/doi/title/docId or current bound document/Dock selection.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_item", actions, {
                    preview_delete: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const rows = items.map((item) => ({ ...this.agentItemSummary(item), ...this.itemDeleteChildSummary(item) }));
                        return {
                            summary: `待删除预览：${rows.length} 条文献`,
                            data: { items: rows },
                            next: "确认无误后调用 zotero_item delete；会打开强二次确认对话框，用户在界面确认前不会删除。"
                        };
                    },
                    delete: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const dialog = this.openDeleteItemDialog(items);
                        if (!dialog) throw agentFailure("failed", "无法打开删除确认对话框", "请确认列表非空且思源界面可用后重试。");
                        return {
                            status: "awaiting_confirmation",
                            summary: `已打开删除确认对话框（${items.length} 条文献），等待用户确认`,
                            data: { targets: items.map((item) => this.agentItemSummary(item)), count: items.length, requiresConfirmation: true },
                            next: "等待用户在删除确认对话框中勾选确认项并逐字输入确认短语后点击删除；确认前不会向 Zotero 发送 DELETE。"
                        };
                    },
                    open_pdf: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const result = await this.openItemPdf(item);
                        if (result?.status === "aborted") throw agentFailure("not_found", "该文献没有可打开的 PDF 附件", "可先用 zotero_attachments list 检查附件。");
                        return {
                            summary: `已在 Zotero 中打开 PDF：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...(result || {}) },
                            next: "如需读取标注，可调用 zotero_item list_annotations。"
                        };
                    },
                    list_annotations: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const annotations = await this.fetchAnnotations(item);
                        const rows = annotations.map((annotation) => {
                            const data = annotation.data || {};
                            const page = cleanText(data.pageLabel || data.annotationPageLabel) || (data.position?.pageIndex >= 0 ? String(data.position.pageIndex + 1) : "?");
                            return {
                                annotationKey: cleanText(annotation.key),
                                attachmentKey: cleanText(annotation.attachmentKey),
                                page,
                                text: cleanText(data.annotationText || data.text || data.annotationType),
                                comment: cleanText(data.annotationComment || data.comment),
                                type: cleanText(data.annotationType),
                                color: cleanText(data.color),
                                uri: this.annotationUri(annotation)
                            };
                        });
                        return {
                            summary: rows.length ? `找到 ${rows.length} 条 PDF 标注` : "该文献没有 PDF 标注",
                            data: { itemKey: item.key, annotations: rows, count: rows.length },
                            next: rows.length ? "使用 annotationKey 调用 open_annotation 跳转，或调用 import_annotations 写入 Note。" : "如果标注在 Zotero 中尚未同步，请先在 Zotero 打开 PDF。"
                        };
                    },
                    open_annotation: async (a) => {
                        const annotationKey = this.agentText(a.annotationKey, "annotationKey", { required: true });
                        const item = await this.resolveAgentItem(a);
                        const annotations = await this.fetchAnnotations(item);
                        const annotation = annotations.find((entry) => cleanText(entry.key) === annotationKey);
                        if (!annotation) {
                            throw agentFailure("not_found", `未找到标注 ${annotationKey}`, "先用 zotero_item list_annotations 获取可用的 annotationKey。", {
                                availableAnnotationKeys: annotations.map((entry) => cleanText(entry.key)).filter(Boolean)
                            });
                        }
                        const uri = this.annotationUri(annotation);
                        let opened = false;
                        try {
                            opened = this.openZoteroUri(uri);
                        } catch (error) {
                            throw agentFailure("failed", `打开 Zotero 标注失败：${errorMessage(error)}`, "请确认思源桌面端允许打开 zotero:// 链接。");
                        }
                        if (!opened) throw agentFailure("failed", "无法打开 Zotero 标注链接", "请确认标注 URI 有效且思源桌面端可调用系统链接。");
                        return {
                            summary: `已在 Zotero 中跳转到标注 ${annotationKey}`,
                            data: { itemKey: item.key, annotationKey, uri, page: cleanText(annotation.data?.pageLabel || annotation.data?.annotationPageLabel) },
                            next: "标注已在 Zotero 中打开；如需插入笔记，可调用 import_annotations。"
                        };
                    },
                    import_annotations: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = this.bindings?.[this.bindingKey(item.key)];
                        if (!binding?.noteDocId) throw agentFailure("not_found", "该文献尚未绑定 Note，无法导入标注", "请先调用 zotero_paper open_note 创建或打开 Note。");
                        const result = await this.importAnnotations(item);
                        if (result?.status === "aborted") throw agentFailure("not_found", "该文献没有可导入的 PDF 标注", "先在 Zotero 中创建标注后再重试。");
                        const count = Number(result?.count);
                        return {
                            summary: Number.isFinite(count) ? `已导入 ${count} 条标注到 Note` : "已导入 PDF 标注到 Note",
                            data: { itemKey: item.key, noteDocId: binding.noteDocId, count: Number.isFinite(count) ? count : null },
                            next: "标注已写入 Note 的受管区块；可继续 preview_note_sync / sync_note 回传 Zotero。"
                        };
                    },
                    open_in_zotero: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const uri = `zotero://select/library/items/${item.key}`;
                        let opened = false;
                        try {
                            opened = this.openZoteroUri(uri);
                        } catch (error) {
                            throw agentFailure("failed", `打开 Zotero 条目失败：${errorMessage(error)}`, "请确认思源桌面端允许打开 zotero:// 链接。");
                        }
                        if (!opened) throw agentFailure("failed", "无法打开 Zotero 条目链接", "请确认条目 key 有效且思源桌面端可调用系统链接。");
                        return {
                            summary: `已在 Zotero 中选中条目：${itemTitle(item)}`,
                            data: { itemKey: item.key, uri, opened: true },
                            next: "Zotero 已定位到该条目。"
                        };
                    },
                    get_edit_fields: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const loaded = await this.loadItemForEdit(item);
                        const fields = loaded.fields.map((spec) => ({
                            key: spec.key,
                            label: this.t(spec.labelKey),
                            kind: spec.kind,
                            value: fieldValue(loaded, spec)
                        }));
                        return {
                            summary: `已读取可编辑字段（${fields.length} 项，版本 ${loaded.version}）`,
                            data: { itemKey: item.key, version: loaded.version, itemType: loaded.itemType, fields },
                            next: "把要修改的字段放入 fields（字符串值，作者每行一人，标签逗号分隔）并调用 update；传入 expectedVersion 可避免覆盖并发修改。"
                        };
                    },
                    update: async (a) => {
                        const rawFields = this.agentPlainObject(a.fields, "fields", { required: true });
                        const entries = Object.entries(rawFields);
                        if (!entries.length) throw agentFailure("invalid_args", "fields 至少需要 1 个字段");
                        const item = await this.resolveAgentItem(a);
                        const loaded = await this.loadItemForEdit(item);
                        const allowed = new Map(loaded.fields.map((spec) => [spec.key, spec]));
                        const unknownKeys = entries.map(([key]) => key).filter((key) => !allowed.has(key));
                        if (unknownKeys.length) {
                            throw agentFailure("invalid_args", `不支持编辑字段：${unknownKeys.join(", ")}`, `可用字段：${[...allowed.keys()].join(", ")}；可先调用 get_edit_fields 查看当前字段与值。`, { allowedFields: [...allowed.keys()] });
                        }
                        const values = {};
                        loaded.fields.forEach((spec) => { values[spec.key] = fieldValue(loaded, spec); });
                        entries.forEach(([key, value]) => {
                            if (typeof value !== "string") throw agentFailure("invalid_args", `fields.${key} 必须是字符串`);
                            values[key] = value;
                        });
                        const patch = itemEditPatch(loaded, values);
                        if (!Object.keys(patch).length) {
                            return {
                                summary: "字段没有变化，未写入 Zotero",
                                data: { itemKey: item.key, changed: false, changedFields: [] },
                                next: "如需修改，请传入与当前值不同的 fields 后重试。"
                            };
                        }
                        const expectedVersion = this.agentNumber(a.expectedVersion, "expectedVersion", { integer: true, min: 0 });
                        if (expectedVersion !== undefined && expectedVersion !== loaded.version) {
                            throw agentFailure("conflict", `条目版本不匹配：当前版本 ${loaded.version}，请求版本 ${expectedVersion}`, "请先调用 get_edit_fields 重新读取最新字段与版本后再更新。");
                        }
                        let result;
                        try {
                            result = await this.writeItemEdit(item.key, expectedVersion ?? loaded.version, patch);
                        } catch (error) {
                            if (error?.status === 412) {
                                throw agentFailure("conflict", "Zotero 条目在读取后已被修改（412），未写入", "请先调用 get_edit_fields 重新读取最新字段，合并后再重试 update。");
                            }
                            throw error;
                        }
                        if (result?.status === "unchanged") {
                            return { summary: "字段没有变化，未写入 Zotero", data: { itemKey: item.key, changed: false }, next: "无需继续操作。" };
                        }
                        return {
                            summary: `已更新 Zotero 条目：${itemTitle(item)}`,
                            data: { itemKey: item.key, changed: true, changedFields: Object.keys(patch), version: result?.item?.version ?? loaded.version + 1, item: this.agentItemSummary(result?.item || item) },
                            next: "首页元数据已同步刷新；如需撤销，可再次 update 传回旧值。"
                        };
                    },
                    move_to_library: async (a) => {
                        const libraryName = this.agentText(a.library, "library", { required: true });
                        const item = await this.resolveAgentItem(a);
                        const binding = this.bindings?.[this.bindingKey(item.key)];
                        if (!binding?.parentDocId) throw agentFailure("not_found", "该文献尚未创建论文页，无法移动文库", "请先调用 zotero_paper open_home/open_note 创建论文页后再移动。");
                        const available = Array.isArray(this.settings?.paperLibraries) && this.settings.paperLibraries.length ? this.settings.paperLibraries : [...DEFAULT_SETTINGS.paperLibraries];
                        if (!available.includes(libraryName)) {
                            throw agentFailure("invalid_args", `文库「${libraryName}」不存在`, `可用文库：${available.join(", ")}；可先用 zotero_libraries create 创建。`, { availableLibraries: available });
                        }
                        const previous = binding.library || this.settings?.defaultPaperLibrary || DEFAULT_SETTINGS.defaultPaperLibrary;
                        if (previous !== libraryName) await this.removePaperFromLibrary(item, previous);
                        binding.library = libraryName;
                        await this.saveBinding(binding);
                        await this.syncPaperDatabase(item, libraryName);
                        return {
                            summary: `已将「${itemTitle(item)}」移动到文献库：${libraryName}`,
                            data: { itemKey: item.key, previousLibrary: previous, library: libraryName },
                            next: "数据库行已同步到目标文献库。"
                        };
                    },
                    remove_from_library: async (a) => {
                        const libraryName = this.agentText(a.library, "library", { required: true });
                        const item = await this.resolveAgentItem(a);
                        const removed = await this.removePaperFromLibrary(item, libraryName);
                        if (!removed) throw agentFailure("not_found", `条目不在文献库「${libraryName}」中，或该文献库/数据库不存在`, "可先用 zotero_libraries list 查看可用文献库；如需迁移请用 move_to_library。");
                        return {
                            summary: `已从文献库「${libraryName}」移除数据库行：${itemTitle(item)}`,
                            data: { itemKey: item.key, library: libraryName, removed: true },
                            next: "仅移除了该文献库的数据库行，未删除论文页或 Zotero 条目。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentDocumentId(args = {}, options = {}) {
        const { required = true } = options;
        const explicit = this.agentText(args.docId, "docId");
        let active = "";
        try { active = cleanText(this.getExportEditor?.()?.protyle?.block?.rootID); } catch {}
        const docId = explicit || active;
        if (!docId && required) throw agentFailure("invalid_args", "未提供 docId，且当前没有打开的文档", "请传入 docId，或在思源中打开目标文档后重试。");
        return docId;
    }

    async agentCitationSites(docId) {
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT id, markdown FROM blocks WHERE root_id = '${sqlQuote(docId)}' AND markdown LIKE '%zotero://select/library/items/%'`
        });
        const sites = [];
        for (const row of Array.isArray(rows) ? rows : []) {
            const blockId = cleanText(row?.id);
            for (const link of findCitationLinks(row?.markdown || "")) {
                if (/[?&]bib=1\b/.test(link.href)) continue;
                if (!this.citationCardEligible(link.href)) continue;
                const keys = this.citationLinkKeys(link.href);
                if (!keys.length) continue;
                sites.push({
                    blockId,
                    text: unescapeCitationLabel(link.label),
                    href: link.href,
                    keys,
                    form: this.citationLinkForm(link.href)
                });
            }
        }
        return sites;
    }

    async resolveAgentCitationAnchor(args = {}, docId) {
        const blockIdArg = this.agentText(args.blockId, "blockId");
        let wantedKeys = [];
        if (args.itemKeys !== undefined) {
            wantedKeys = this.agentStringList(args.itemKeys, "itemKeys", { max: 50 });
        } else if (["itemKey", "doi", "title", "items"].some((key) => args[key] !== undefined && args[key] !== null && args[key] !== "")) {
            const items = await this.resolveAgentItems(args, { max: 50 });
            wantedKeys = items.map((item) => item.key);
        }
        if (!blockIdArg && !wantedKeys.length) {
            throw agentFailure("invalid_args", "需要 blockId，或 itemKeys/items 指定引用条目", "可先调用 zotero_citations list_sites 获取 blockId 与 keys。");
        }
        const sites = await this.agentCitationSites(docId);
        const normalizeKeys = (keys) => [...new Set(keys)].sort().join(",");
        const candidateView = (site) => ({ blockId: site.blockId, itemKeys: site.keys, text: site.text, form: site.form });
        let pool = sites;
        if (blockIdArg) {
            pool = pool.filter((site) => site.blockId === blockIdArg);
            if (!pool.length) throw agentFailure("not_found", `文档中未找到包含引用的块 ${blockIdArg}`, "可先调用 zotero_citations list_sites 获取 blockId 与引用信息。");
        }
        if (wantedKeys.length) {
            const wanted = normalizeKeys(wantedKeys);
            pool = pool.filter((site) => normalizeKeys(site.keys) === wanted);
            if (!pool.length) throw agentFailure("not_found", `未找到引用条目 ${wantedKeys.join(", ")} 对应的引用`, "请核对 itemKeys，或先用 zotero_citations list_sites 查看现有引用。");
        }
        if (!blockIdArg) {
            const blocks = [...new Set(pool.map((site) => site.blockId))];
            if (blocks.length > 1) {
                throw agentFailure("ambiguous", `匹配到 ${blocks.length} 个引用块，无法确定目标`, "请从 data.candidates 中选择 blockId 后重试；不要自行猜测。", {
                    candidates: pool.map(candidateView)
                });
            }
        }
        if (pool.length > 1) {
            throw agentFailure("ambiguous", `块 ${blockIdArg || pool[0].blockId} 中有 ${pool.length} 处匹配的引用，无法确定目标`, "请提供更精确的 blockId 或 itemKeys；不要自行猜测。", {
                candidates: pool.map(candidateView)
            });
        }
        const site = pool[0];
        return { docId, blockId: site.blockId, keys: [...site.keys], text: site.text, href: site.href, form: site.form };
    }

    agentTranslationJob(itemKey) {
        const job = this.translationJobs?.get?.(itemKey);
        if (!job) return null;
        const result = job.result && typeof job.result === "object"
            ? { key: cleanText(job.result.key), exists: job.result.exists === true }
            : null;
        return {
            itemKey,
            status: cleanText(job.status),
            mode: cleanText(job.mode),
            error: cleanText(job.error),
            progress: Number.isFinite(Number(job.progress)) ? Number(job.progress) : null,
            message: cleanText(job.message),
            queuePosition: job.queuePosition ?? null,
            result
        };
    }

    agentReadLocalPdf(args = {}) {
        const rawPath = this.agentText(args.path, "path", { required: true });
        const fs = this.nodeRequire("fs");
        const path = this.nodeRequire("path");
        let stat;
        try {
            stat = fs.statSync(rawPath);
        } catch (error) {
            throw agentFailure("not_found", `无法读取 PDF 文件：${errorMessage(error)}`, "请确认 path 是本机可读的 PDF 文件路径。");
        }
        if (typeof stat?.isFile === "function" && !stat.isFile()) {
            throw agentFailure("invalid_args", "path 不是文件", "请传入 PDF 文件路径而不是目录。");
        }
        if (Number(stat?.size || 0) > 64 * 1024 * 1024) {
            throw agentFailure("invalid_args", "PDF 超过 64 MiB 限制", "请压缩或拆分 PDF 后重试。");
        }
        let bytes;
        try {
            bytes = new Uint8Array(fs.readFileSync(rawPath));
        } catch (error) {
            throw agentFailure("failed", `读取 PDF 失败：${errorMessage(error)}`, "请检查文件权限后重试。");
        }
        return { bytes, filename: path.basename(rawPath), path: rawPath };
    }

    agentAttachmentsCapabilitySpecs() {
        const actions = ["list", "preview_import", "import", "ledger"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys." }
        };
        const hasLocator = (a) => ["itemKey", "doi", "title", "docId", "items", "itemKeys"].some((key) => a[key] !== undefined && a[key] !== null && a[key] !== "");
        const countPlan = (plan) => {
            const counts = { import: 0, overwrite: 0, unchanged: 0, failed: 0, total: plan.length };
            plan.forEach((entry) => {
                if (Object.prototype.hasOwnProperty.call(counts, entry?.action)) counts[entry.action] += 1;
            });
            return counts;
        };
        const runImport = async (items) => {
            const results = [];
            for (const item of items) {
                const outcome = await this.importItemAttachments(item);
                results.push({ itemKey: item.key, title: itemTitle(item), ...(outcome || {}) });
            }
            return results;
        };
        return [
            this.agentCapabilitySpec(
                "zotero_attachments",
                "Zotero attachments and SiYuan asset import",
                "List Zotero file attachments, preview the attachment import plan, import attachments into SiYuan assets, and read the attachment ledger. Overwrite imports (hash/size changed against ledger) require the user's strong confirmation dialog before anything is uploaded or deleted. Locate by itemKey/doi/title/docId or current bound document/Dock selection; batch via items/itemKeys.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_attachments", actions, {
                    list: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const ledger = await this.attachmentLedgerData();
                        const entries = ledger?.entries || {};
                        const serverID = cleanText(this.library?.serverID);
                        const attachments = [];
                        for (const item of items) {
                            const list = await this.itemFileAttachments(item);
                            for (const attachment of list) {
                                const data = attachment.data || {};
                                const attachmentKey = cleanText(attachment.key || data.key);
                                if (!attachmentKey) continue;
                                const ledgerEntry = entries[this.attachmentLedgerKey(item.key, attachmentKey, serverID)] || null;
                                const filename = cleanText(data.filename || data.title) || attachmentKey;
                                const isPdf = cleanText(data.contentType) === "application/pdf" || /\.pdf$/i.test(filename);
                                const translated = ledgerEntry?.translation === true || isTranslationFilename(`${data.title || ""} ${data.filename || ""}`);
                                attachments.push({
                                    itemKey: item.key,
                                    itemTitle: itemTitle(item),
                                    attachmentKey,
                                    filename,
                                    title: cleanText(data.title),
                                    contentType: cleanText(data.contentType),
                                    linkMode: cleanText(data.linkMode),
                                    isPdf,
                                    translated,
                                    ledger: ledgerEntry ? {
                                        assetPath: cleanText(ledgerEntry.assetPath),
                                        filename: cleanText(ledgerEntry.filename),
                                        size: Number(ledgerEntry.size) || 0,
                                        hash: cleanText(ledgerEntry.hash),
                                        importedAt: Number(ledgerEntry.importedAt) || 0,
                                        translation: ledgerEntry.translation === true
                                    } : null
                                });
                            }
                        }
                        return {
                            summary: attachments.length ? `找到 ${attachments.length} 个文件附件（${items.length} 条文献）` : "没有找到文件附件",
                            data: { items: items.map((item) => this.agentItemSummary(item)), attachments, count: attachments.length },
                            next: attachments.length ? "可调用 preview_import 查看导入计划；覆盖导入会要求用户强确认。" : "若附件在 Zotero 中尚未同步，请先在 Zotero 打开该条目。"
                        };
                    },
                    preview_import: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const plan = await this.agentAttachmentImportPlan(items);
                        const counts = countPlan(plan);
                        return {
                            summary: plan.length ? `导入计划：新增 ${counts.import}，覆盖 ${counts.overwrite}，未变化 ${counts.unchanged}${counts.failed ? `，读取失败 ${counts.failed}` : ""}` : "没有可导入的文件附件",
                            data: { plan, counts, items: items.map((item) => this.agentItemSummary(item)) },
                            next: counts.overwrite ? "计划包含覆盖导入项；调用 import 时会先打开强确认对话框，用户确认前不会上传或替换任何资源。" : "确认计划后可调用 zotero_attachments import 执行导入。"
                        };
                    },
                    import: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const plan = await this.agentAttachmentImportPlan(items);
                        if (!plan.length) throw agentFailure("not_found", "没有可导入的文件附件", "请先在 Zotero 中为该文献添加附件，或刷新文库后重试。");
                        const counts = countPlan(plan);
                        const overwrite = plan.filter((entry) => entry.action === "overwrite");
                        if (overwrite.length) {
                            const dialog = this.openStrongConfirmDialog({
                                title: "确认覆盖导入",
                                warningTitle: "覆盖导入会替换思源中已有的附件资源",
                                warningDetail: `${overwrite.length} 个附件的哈希或大小与台账记录不同，覆盖导入会上传新文件并删除旧资源。`,
                                warningNote: "确认前不会上传或删除任何思源资源；取消则全部不执行。",
                                targets: overwrite.map((entry) => ({ title: `${entry.itemTitle} · ${entry.filename}`, key: entry.attachmentKey })),
                                checkLabel: "我已确认要覆盖导入上述附件，并了解旧资源会被替换。",
                                phrase: "覆盖导入",
                                phraseLabel: "请输入「覆盖导入」以确认",
                                confirmLabel: "确认覆盖导入",
                                runningLabel: "正在导入…",
                                successMessage: (results) => {
                                    const list = Array.isArray(results) ? results : [];
                                    const imported = list.reduce((sum, row) => sum + (Number(row.imported) || 0), 0);
                                    const failed = list.reduce((sum, row) => sum + (Number(row.failed) || 0), 0);
                                    return `覆盖导入完成：新增或更新 ${imported}${failed ? `，失败 ${failed}` : ""}`;
                                },
                                onConfirm: () => runImport(items)
                            });
                            if (!dialog) throw agentFailure("failed", "无法打开覆盖导入确认对话框", "请确认插件界面可用后重试。");
                            return {
                                status: "awaiting_confirmation",
                                summary: `已打开覆盖导入确认对话框（${overwrite.length} 个附件），等待用户确认`,
                                data: {
                                    targets: overwrite.map((entry) => ({ itemKey: entry.itemKey, attachmentKey: entry.attachmentKey, filename: entry.filename })),
                                    counts,
                                    phrase: "覆盖导入",
                                    requiresConfirmation: true
                                },
                                next: "等待用户在强确认对话框中勾选并逐字输入「覆盖导入」后确认；确认前不会上传或删除任何思源资源。"
                            };
                        }
                        const results = await runImport(items);
                        const imported = results.reduce((sum, row) => sum + (Number(row.imported) || 0), 0);
                        const skipped = results.reduce((sum, row) => sum + (Number(row.skipped) || 0), 0);
                        const failed = results.reduce((sum, row) => sum + (Number(row.failed) || 0), 0);
                        return {
                            summary: `附件导入完成：新增或更新 ${imported}，未变化 ${skipped}${failed ? `，失败 ${failed}` : ""}`,
                            data: { results, imported, skipped, failed, plan },
                            next: failed ? "检查 results 中 failed 项的错误信息后重试。" : "附件已写入思源 assets 目录并记录台账。"
                        };
                    },
                    ledger: async (a) => {
                        const ledger = await this.attachmentLedgerData();
                        let rows = Object.entries(ledger?.entries || {}).map(([ledgerKey, entry]) => ({
                            ledgerKey,
                            serverID: cleanText(entry?.serverID),
                            itemKey: cleanText(entry?.itemKey),
                            attachmentKey: cleanText(entry?.attachmentKey),
                            assetPath: cleanText(entry?.assetPath),
                            filename: cleanText(entry?.filename),
                            size: Number(entry?.size) || 0,
                            hash: cleanText(entry?.hash),
                            translation: entry?.translation === true,
                            importedAt: Number(entry?.importedAt) || 0
                        }));
                        if (hasLocator(a)) {
                            const items = await this.resolveAgentItems(a, { max: 100 });
                            const keys = new Set(items.map((item) => item.key));
                            rows = rows.filter((row) => keys.has(row.itemKey));
                        }
                        return {
                            summary: rows.length ? `台账共 ${rows.length} 条附件记录` : "附件台账为空",
                            data: { entries: rows, count: rows.length },
                            next: rows.length ? "assetPath 为思源 assets 相对路径，可用于核对或引用。" : "调用 zotero_attachments import 后才会产生台账记录。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentRelatedCapabilitySpecs() {
        const actions = ["list", "add", "remove", "refresh", "write_back"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators for write_back." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys for write_back." },
            target: { type: "object", properties: AGENT_LOCATOR_PROPERTIES, description: "Target item locator for add/remove." },
            targetItemKey: { type: "string", description: "Target item key for add/remove." },
            targetDoi: { type: "string", description: "Target DOI for add/remove." },
            targetTitle: { type: "string", description: "Target title for add/remove." },
            limit: { type: "integer", minimum: 1, maximum: 50, description: "Maximum related candidates for list." }
        };
        const resolveTarget = async (a) => {
            const explicit = ["targetItemKey", "targetDoi", "targetTitle"].some((key) => a[key] !== undefined && a[key] !== null && a[key] !== "")
                || (a.target && typeof a.target === "object" && !Array.isArray(a.target));
            if (!explicit) throw agentFailure("invalid_args", "缺少目标文献定位信息", "请传入 targetItemKey、targetDoi、targetTitle 或 target 对象。");
            return this.resolveAgentTargetItem(a);
        };
        return [
            this.agentCapabilitySpec(
                "zotero_related",
                "Zotero related papers",
                "Inspect and edit related-paper candidates: list (Zotero relations + manual links + citation co-occurrence + similarity), add/remove manual relation (also writes managed relation link blocks), refresh related sections in paper homepage/Note, and write_back manual relations to Zotero related field when relatedWriteBack setting is enabled. Locate by itemKey/doi/title/docId or current bound document/Dock selection; target via target* fields.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_related", actions, {
                    list: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const limit = this.agentNumber(a.limit, "limit", { integer: true, min: 1, max: 50 });
                        const candidates = await this.relatedCandidates(item, limit ? { limit } : {});
                        const rows = candidates.map((candidate) => ({
                            ...this.agentItemSummary(candidate.item),
                            types: Array.isArray(candidate.types) ? candidate.types : [],
                            score: Number(candidate.score) || 0,
                            shared: candidate.shared || {},
                            manual: (candidate.types || []).includes("manual")
                        }));
                        return {
                            summary: rows.length ? `找到 ${rows.length} 篇相关文献` : "未找到相关文献候选",
                            data: { itemKey: item.key, candidates: rows, manualKeys: this.manualRelationKeys(item.key), count: rows.length },
                            next: rows.length ? "可用目标定位调用 add 建立关联，或 remove 移除手动关联。" : "可放宽相关文献相似度阈值，或用 add 手动关联已存在的条目。"
                        };
                    },
                    add: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const target = await resolveTarget(a);
                        if (item.key === target.key) throw agentFailure("invalid_args", "不能把文献关联到自身", "请选择另一篇文献作为 target。");
                        const outcome = await this.linkDocuments(item, target);
                        const conflict = outcome?.status === "conflict";
                        return {
                            summary: conflict ? `已建立本地关联，但互链块被手改过未覆盖：${itemTitle(item)} ↔ ${itemTitle(target)}` : `已关联：${itemTitle(item)} ↔ ${itemTitle(target)}`,
                            data: { itemKey: item.key, targetKey: target.key, ...(outcome || {}) },
                            next: conflict ? "请检查相关文献互链块是否被手动修改；可调用 refresh 重新生成受管相关文献区。" : "关联已写入页面互链块并会在相关文献候选中显示。"
                        };
                    },
                    remove: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const target = await resolveTarget(a);
                        if (item.key === target.key) throw agentFailure("invalid_args", "不能移除文献与自身的关联", "请选择另一篇文献作为 target。");
                        const linked = this.manualRelationKeys(item.key).includes(target.key) || this.manualRelationKeys(target.key).includes(item.key);
                        if (!linked) throw agentFailure("not_found", `「${itemTitle(item)}」与「${itemTitle(target)}」之间没有手动关联`, "可先调用 zotero_related list 查看现有候选与 manual 标记。");
                        const outcome = await this.removeManualRelation(item.key, target.key);
                        const refreshes = [];
                        for (const subject of [item, target]) {
                            if (!this.bindings?.[this.bindingKey(subject.key)]?.parentDocId) continue;
                            try {
                                refreshes.push({ itemKey: subject.key, ...(await this.refreshRelated(subject)) });
                            } catch (error) {
                                refreshes.push({ itemKey: subject.key, status: "failed", error: errorMessage(error) });
                            }
                        }
                        return {
                            summary: `已移除手动关联：${itemTitle(item)} ↔ ${itemTitle(target)}`,
                            data: { itemKey: item.key, targetKey: target.key, ...(outcome || {}), refreshes },
                            next: "相关文献受管区已刷新；如页面互链块仍需清理，请在思源中手动删除对应块。"
                        };
                    },
                    refresh: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const outcome = await this.refreshRelated(item);
                        if (!outcome || outcome.status === "aborted") throw agentFailure("not_found", `文献 ${item.key} 尚未绑定论文页`, "请先调用 zotero_paper open_home/open_note 创建论文页后重试。");
                        const writeBack = Array.isArray(outcome.writeBack) ? outcome.writeBack : [];
                        const conflicts = writeBack.filter((entry) => entry?.status === "conflict").length;
                        const failures = writeBack.filter((entry) => entry?.status === "failed").length;
                        return {
                            summary: `已刷新相关文献区：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...outcome },
                            next: conflicts ? "Zotero 相关文献回写遇到版本冲突（412），请在 Zotero 中确认后重试 write_back。" : failures ? "部分相关文献回写失败，可稍后重试 write_back。" : "相关文献区已更新，用户手写内容未改动。"
                        };
                    },
                    write_back: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        if (!this.settings?.relatedWriteBack) {
                            return {
                                summary: "相关文献回写未启用，未写入 Zotero",
                                data: { enabled: false, outcomes: [], itemKeys: items.map((item) => item.key) },
                                next: "可先调用 zotero_settings get 查看设置，再用 zotero_settings update 将 relatedWriteBack 设为 true 后重试。"
                            };
                        }
                        const outcomes = await this.writeBackRelatedItems(items);
                        const written = outcomes.filter((entry) => entry.status === "written").length;
                        const conflicts = outcomes.filter((entry) => entry.status === "conflict").length;
                        const failed = outcomes.filter((entry) => entry.status === "failed").length;
                        const skipped = outcomes.filter((entry) => ["skipped", "disabled"].includes(entry.status)).length;
                        return {
                            summary: `相关文献回写完成：写入 ${written}${conflicts ? `，冲突 ${conflicts}` : ""}${failed ? `，失败 ${failed}` : ""}${skipped ? `，跳过 ${skipped}` : ""}`,
                            data: { enabled: true, outcomes },
                            next: conflicts ? "冲突条目在 Zotero 中被修改过（412）；请重新刷新相关文献后再试。" : failed ? "失败条目可稍后重试；请确认 Zotero 本地写入授权有效。" : "手动关联已合并写入 Zotero 条目的 related 字段。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentReadingCapabilitySpecs() {
        const actions = ["get_state", "set_state", "set_state_batch", "refresh_state", "sync_progress", "sync_library_progress"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys." },
            status: { type: ["string", "null"], enum: ["", ...READ_STATUSES], description: "Reading status; empty string clears." },
            progress: { type: ["number", "null"], minimum: 0, maximum: 100, description: "Reading progress 0-100; null clears." }
        };
        const readPatch = (a) => {
            const patch = {};
            const hasStatus = Object.prototype.hasOwnProperty.call(a, "status");
            const hasProgress = Object.prototype.hasOwnProperty.call(a, "progress");
            if (!hasStatus && !hasProgress) throw agentFailure("invalid_args", "至少提供 status 或 progress", "status 可选 unread / reading / read / shelved / 空字符串；progress 为 0–100 或 null。");
            if (hasStatus) {
                const raw = a.status === null ? "" : this.agentText(a.status, "status");
                if (raw && !READ_STATUSES.includes(raw)) throw agentFailure("invalid_args", `status 必须是 ${READ_STATUSES.join(" / ")} 或空字符串`, "请使用有效阅读状态。");
                patch.status = raw;
            }
            if (hasProgress) {
                patch.progress = this.agentNumber(a.progress, "progress", { nullable: true, integer: true, min: 0, max: 100 });
            }
            return patch;
        };
        const stateSummary = (state) => `${this.readStatusLabel(state)}${state?.progress !== null && state?.progress !== undefined ? ` · ${state.progress}%` : ""}`;
        return [
            this.agentCapabilitySpec(
                "zotero_reading",
                "Paper reading state and progress",
                "Read and update paper reading status/progress (document attributes are authoritative), refresh from attributes, sync progress computed from Zotero PDF lastPageIndex for one item or the whole library. Locate by itemKey/doi/title/docId or current bound document/Dock selection; batch via items/itemKeys.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_reading", actions, {
                    get_state: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const state = await this.refreshReadingState(item.key, { persist: false });
                        const binding = this.bindings?.[this.bindingKey(item.key)];
                        return {
                            summary: `阅读状态：${stateSummary(state)}`,
                            data: { itemKey: item.key, title: itemTitle(item), state, statusLabel: this.readStatusLabel(state), bound: !!binding?.parentDocId, parentDocId: cleanText(binding?.parentDocId), updatedAt: Number(state?.updatedAt) || 0 },
                            next: "可用 set_state 修改阅读状态或进度。"
                        };
                    },
                    set_state: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const patch = readPatch(a);
                        const saved = await this.setReadingState(item.key, patch);
                        return {
                            summary: `已保存阅读状态：${itemTitle(item)} → ${stateSummary(saved.state)}`,
                            data: { itemKey: item.key, ...saved, statusLabel: this.readStatusLabel(saved.state) },
                            next: saved.attrsWritten ? "阅读状态已写入论文页文档属性。" : "条目尚未创建论文页；状态已缓存，创建论文页后会补写文档属性。"
                        };
                    },
                    set_state_batch: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 100 });
                        const patch = readPatch(a);
                        const results = await this.setReadingStateBatch(items.map((item) => item.key), patch);
                        const rows = results.map((result, index) => ({
                            itemKey: items[index]?.key || result.key,
                            title: items[index] ? itemTitle(items[index]) : "",
                            ...result,
                            statusLabel: this.readStatusLabel(result.state)
                        }));
                        const pending = results.filter((result) => !result.attrsWritten).length;
                        return {
                            summary: `已为 ${results.length} 条文献保存阅读状态${pending ? `（${pending} 条待创建论文页后补写）` : ""}`,
                            data: { results: rows, count: results.length, pending },
                            next: pending ? "部分条目尚无论文页；创建论文页后会自动补写文档属性。" : "阅读状态已写入各论文页文档属性。"
                        };
                    },
                    refresh_state: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const state = await this.refreshReadingState(item.key, { persist: false });
                        return {
                            summary: `已从文档属性刷新阅读状态：${stateSummary(state)}`,
                            data: { itemKey: item.key, title: itemTitle(item), state, statusLabel: this.readStatusLabel(state) },
                            next: "文档属性有值时以属性为准；没有论文页时返回插件缓存。"
                        };
                    },
                    sync_progress: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const outcome = await this.syncReadingProgress(item.key, { force: true, item });
                        if (outcome?.status === "disabled") {
                            return { summary: "阅读进度自动同步已关闭", data: { itemKey: item.key, ...outcome }, next: "如需启用，可调用 zotero_settings update 将 readingSyncEnabled 设为 true。" };
                        }
                        if (outcome?.status === "unavailable") {
                            throw agentFailure("failed", `无法同步阅读进度：${itemTitle(item)}`, "请确认 Zotero 可用、条目有 PDF 附件且已在 Zotero 中打开并翻页过。");
                        }
                        return {
                            summary: outcome?.status === "updated" ? `已同步阅读进度：${itemTitle(item)} → ${outcome.progress}%` : `阅读进度未变化：${itemTitle(item)}`,
                            data: { itemKey: item.key, ...(outcome || {}) },
                            next: "进度来自 Zotero 阅读器的 PDF 页码记录，文档属性已同步写入。"
                        };
                    },
                    sync_library_progress: async () => {
                        const outcome = await this.syncReadingProgressForLibrary({ force: true });
                        if (outcome?.status === "disabled") {
                            return { summary: "阅读进度自动同步已关闭", data: outcome || {}, next: "如需启用，可调用 zotero_settings update 将 readingSyncEnabled 设为 true。" };
                        }
                        if (outcome?.status === "unavailable") {
                            throw agentFailure("failed", "无法同步阅读进度：Zotero 不可用或没有带 PDF 的条目", "请确认 Zotero 已启动并刷新文库后重试。");
                        }
                        return {
                            summary: `文库阅读进度同步：${outcome?.status === "updated" ? `更新 ${Number(outcome.updated) || 0} 篇` : "没有变化"}`,
                            data: outcome || {},
                            next: "仅更新能从 Zotero PDF 页码计算进度的条目。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentCitationsCapabilitySpecs() {
        const actions = ["insert", "list_sites", "set_form", "edit", "set_style", "refresh_document", "refresh_tree", "sync_connected", "locate", "undo", "link_info"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Item locators for insert." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Item keys for insert or citation site targeting." },
            blockId: { type: "string", description: "Citation block ID for set_form/edit." },
            form: { type: "string", enum: CITATION_FORMS, description: "Citation form: numeric, author-date, narrative." },
            style: { type: "string", enum: CITATION_STYLES.map(([value]) => value), description: "Citation style key." },
            newItemKeys: { type: "array", items: { type: "string" }, description: "Replacement item keys for edit; empty array removes the citation." },
            href: { type: "string", description: "A zotero:// link for link_info." },
            locator: { type: "string", description: "Optional citation locator (e.g. p. 12) for insert." }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_citations",
                "Document citations and bibliography",
                "Insert and manage Zotero citations in SiYuan documents: insert into the active document at cursor, list citation sites (blockId/keys/form), set_form, edit citation item keys (empty removes), set_style (default style + refresh current document), refresh_document, refresh_tree (citation tree + Reference doc), sync_connected (refresh tree + Zotero research collection), locate bibliography block, undo last citation operation, link_info. Document-targeting actions use docId or the active editor document; insert requires an open document and cursor.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_citations", actions, {
                    insert: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 50 });
                        const form = this.agentChoice(a.form, "form", CITATION_FORMS, { required: false }) || (CITATION_FORMS.includes(this.settings?.citationForm) ? this.settings.citationForm : DEFAULT_SETTINGS.citationForm);
                        const style = this.agentChoice(a.style, "style", CITATION_STYLES.map(([value]) => value), { required: false }) || (cleanText(this.settings?.citationStyle) || DEFAULT_SETTINGS.citationStyle);
                        const locator = this.agentText(a.locator, "locator");
                        const editorDocId = cleanText(this.getExportEditor?.()?.protyle?.block?.rootID);
                        if (!editorDocId) throw agentFailure("invalid_args", "请先在思源中打开要插入引用的文档并把光标放在插入位置", "打开目标文档后再调用 zotero_citations insert；不能向未打开的文档插入引用。");
                        const requestedDoc = this.agentText(a.docId, "docId");
                        if (requestedDoc && requestedDoc !== editorDocId) throw agentFailure("invalid_args", "docId 与当前打开的文档不一致", "请打开目标文档后再插入引用。");
                        await this.insertCitations(items, { form, style, locator });
                        return {
                            summary: `已插入引用（${items.length} 篇，${form}）`,
                            data: { docId: editorDocId, itemKeys: items.map((item) => item.key), form, style, locator },
                            next: "引用已插入当前光标位置并刷新文末文献表；如需改为其他形态可用 set_form。"
                        };
                    },
                    list_sites: async (a) => {
                        const docId = this.agentDocumentId(a);
                        const sites = await this.agentCitationSites(docId);
                        const { numbers } = await this.citationNumbers(docId);
                        return {
                            summary: sites.length ? `文档中有 ${sites.length} 处引用` : "文档中没有 Zotero 引用",
                            data: { docId, sites, numbers: Object.fromEntries(numbers), count: sites.length },
                            next: sites.length ? "使用 blockId 或 itemKeys 调用 set_form / edit；可用 locate 定位文末文献表。" : "可调用 insert 在当前文档插入引用；或打开带引用的文档。"
                        };
                    },
                    set_form: async (a) => {
                        const docId = this.agentDocumentId(a);
                        const form = this.agentChoice(a.form, "form", CITATION_FORMS, { required: true });
                        const anchor = await this.resolveAgentCitationAnchor(a, docId);
                        await this.setCitationFormAt(anchor, form);
                        return {
                            summary: `已切换引用形态为 ${form}`,
                            data: { docId, blockId: anchor.blockId, itemKeys: anchor.keys, form },
                            next: "如文末文献表编号需要重算，可调用 refresh_document。"
                        };
                    },
                    edit: async (a) => {
                        const docId = this.agentDocumentId(a);
                        const anchor = await this.resolveAgentCitationAnchor(a, docId);
                        if (!Array.isArray(a.newItemKeys)) throw agentFailure("invalid_args", "newItemKeys 必填（数组；传空数组表示删除该引用）", "请传入替换后的条目 key 数组；删除引用请传 []。");
                        const keysInput = this.agentStringList(a.newItemKeys, "newItemKeys", { max: 50 });
                        const keys = [];
                        for (const key of keysInput) {
                            const item = await this.resolveAgentItem({ itemKey: key });
                            keys.push(item.key);
                        }
                        let changed = false;
                        if (!keys.length) {
                            changed = await this.patchCitationAt(anchor, () => ({ remove: true }));
                        } else {
                            const { numbers } = await this.citationNumbers(docId);
                            const label = this.citationLabel(keys, anchor.form, numbers) || anchor.text;
                            changed = await this.patchCitationAt(anchor, () => ({ keys, text: label, form: anchor.form }));
                        }
                        if (!changed) throw agentFailure("failed", "未能修改该引用块", "请刷新引用列表后重试。");
                        await this.refreshDocumentCitations(docId);
                        return {
                            summary: keys.length ? `已修改引用条目（${keys.length} 篇）` : "已删除该引用",
                            data: { docId, blockId: anchor.blockId, previousItemKeys: anchor.keys, itemKeys: keys, changed: true },
                            next: "文末文献表与编号已刷新；可调用 list_sites 核对。"
                        };
                    },
                    set_style: async (a) => {
                        const style = this.agentChoice(a.style, "style", CITATION_STYLES.map(([value]) => value), { required: true });
                        const docId = this.agentDocumentId(a, { required: false });
                        const updated = await this.updateSettings({ citationStyle: style });
                        let refreshed = 0;
                        let refreshError = "";
                        if (docId) {
                            try {
                                refreshed = await this.refreshDocumentCitations(docId);
                            } catch (error) {
                                if (error?.name === "AbortError") throw error;
                                refreshError = errorMessage(error);
                            }
                        }
                        return {
                            summary: refreshError ? `已切换默认引用样式为 ${style}，但当前文档刷新失败：${refreshError}` : `已切换引用样式为 ${style}${docId ? `，并刷新当前文档 ${refreshed} 条引用` : ""}`,
                            data: { style, docId, refreshed, refreshError, settings: { citationStyle: updated?.citationStyle || style } },
                            next: refreshError ? "可稍后调用 refresh_document 重试刷新当前文档引用。" : "后续插入与刷新引用将使用新样式。"
                        };
                    },
                    refresh_document: async (a) => {
                        const docId = this.agentDocumentId(a);
                        const count = await this.refreshDocumentCitations(docId);
                        return {
                            summary: `已刷新文档引用与文末文献表（${count} 条）`,
                            data: { docId, count },
                            next: "引用编号与文献表已按当前样式重建；如仍需调整可编辑单条引用后再刷新。"
                        };
                    },
                    refresh_tree: async (a) => {
                        const docId = this.agentDocumentId(a);
                        let keys;
                        try {
                            keys = await this.refreshCitationTree(docId);
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            throw agentFailure("failed", `刷新引用树失败：${errorMessage(error)}`, "请确认 docId 是顶层文档，且思源内核可用。");
                        }
                        return {
                            summary: `已刷新引用树并生成 Reference 文档（${keys.length} 条引用）`,
                            data: { rootDocId: docId, keys, count: keys.length },
                            next: "Reference 文档位于根文档同级的 Reference 路径下。"
                        };
                    },
                    sync_connected: async (a) => {
                        const docId = this.agentDocumentId(a);
                        let collectionKey = "";
                        try {
                            collectionKey = await this.syncConnectedCollection(docId);
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            if (Array.isArray(error?.missingItemKeys) && error.missingItemKeys.length) {
                                throw agentFailure("not_found", errorMessage(error), "请先在 Zotero 中恢复或删除缺失条目对应的引用后重试。", { missingItemKeys: error.missingItemKeys });
                            }
                            throw agentFailure("failed", `同步关联文献集合失败：${errorMessage(error)}`, "请确认 Zotero 已启动并具备写入授权后重试。");
                        }
                        return {
                            summary: `已刷新引用树并同步关联文献集合：${collectionKey}`,
                            data: { rootDocId: docId, collectionKey },
                            next: "引用到的文献已加入 Zotero 研究集合。"
                        };
                    },
                    locate: async (a) => {
                        const docId = this.agentDocumentId(a);
                        const rows = await this.request("/api/query/sql", {
                            stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${sqlQuote(docId)}' LIMIT 1`
                        });
                        const blockId = cleanText(rows?.[0]?.block_id);
                        if (!blockId) throw agentFailure("not_found", "本文档还没有文末文献表", "可先调用 zotero_citations refresh_document 生成文献表，或插入引用后再定位。");
                        let focused = false;
                        if (typeof document !== "undefined" && typeof document.querySelector === "function") focused = this.focusBlock(blockId);
                        return {
                            summary: "已定位到文末文献表",
                            data: { docId, blockId, focused },
                            next: "如需查看引用站点，可用 list_sites 获取 blockId 与 keys。"
                        };
                    },
                    undo: async (a) => {
                        const explicit = this.agentText(a.docId, "docId");
                        const outcome = await this.undoLastCitation(explicit);
                        if (outcome?.status === "empty") {
                            throw agentFailure("not_found", explicit ? `文档 ${explicit} 没有可撤销的引用操作` : "没有可撤销的引用操作", "只有本会话内执行过的引用插入/编辑/刷新操作才能撤销。");
                        }
                        return {
                            summary: `已撤销「${outcome.label}」，回滚 ${outcome.restored} 个块（还可撤销 ${outcome.remaining} 步）`,
                            data: outcome,
                            next: "撤销只恢复引用相关块、文献表与文档引用登记属性。"
                        };
                    },
                    link_info: async (a) => {
                        const href = this.agentText(a.href, "href", { required: true });
                        if (!/^zotero:\/\//i.test(href)) throw agentFailure("invalid_args", "href 必须是 zotero:// 链接", "请传入引用链接或标注/PDF 链接的 href。");
                        const type = this.zoteroLinkType(href);
                        return {
                            summary: `链接类型：${type}`,
                            data: {
                                href,
                                type,
                                keys: this.citationLinkKeys(href),
                                form: this.citationLinkForm(href),
                                eligible: this.citationCardEligible(href),
                                bibliography: /[?&]bib=1\b/.test(href)
                            },
                            next: "引用站点可用 keys/form 配合 list_sites 定位；书目链接仅用于文末文献表。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentExportCapabilitySpecs() {
        const actions = ["document", "citations"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            format: { type: "string", enum: ["markdown", "docx", "latex", "gbt", "apa", "ieee", "bibtex", "biblatex", "typst"], description: "Export format." },
            docId: { type: "string", description: "Target document ID; defaults to the active editor document." }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_export",
                "Export documents and citations",
                "Export a SiYuan document as markdown/docx/latex, or export the document's cited references as gbt/apa/ieee/bibtex/biblatex/typst/latex. Files are downloaded through the browser; results include filename and content/count metadata. docId defaults to the active document.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_export", actions, {
                    document: async (a) => {
                        const format = this.agentChoice(a.format, "format", ["markdown", "docx", "latex"], { required: true });
                        const docId = this.agentDocumentId(a);
                        let result;
                        try {
                            result = await this.exportDocument(format, docId);
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            throw agentFailure("failed", `导出文档失败：${errorMessage(error)}`, "请确认 docId 有效、文档可导出，且思源 Pandoc 转换服务可用。");
                        }
                        return {
                            summary: `已导出 ${result?.filename || format}`,
                            data: result || { docId, format },
                            next: "文件已通过浏览器下载；docx/latex 依赖思源 Pandoc 转换。"
                        };
                    },
                    citations: async (a) => {
                        const format = this.agentChoice(a.format, "format", ["gbt", "apa", "ieee", "bibtex", "biblatex", "typst", "latex"], { required: true });
                        const docId = this.agentDocumentId(a);
                        let result;
                        try {
                            result = await this.exportCurrentCitations(format, docId);
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            const message = errorMessage(error);
                            if (/no citations/i.test(message)) throw agentFailure("not_found", "该文档没有可导出的引用", "请先插入引用或选择带引用的文档。");
                            if (/open a document/i.test(message)) throw agentFailure("invalid_args", "未指定 docId 且当前没有打开的文档", "请传入带引用的 docId，或先打开文档。");
                            throw agentFailure("failed", `导出引用失败：${message}`, "请确认 docId 有效且引用文献仍在文库中。");
                        }
                        return {
                            summary: `已导出 ${result?.count ?? 0} 条引用（${format}）→ ${result?.filename || ""}`,
                            data: result || { docId, format },
                            next: "文件已通过浏览器下载；也可直接读取 data.content 获取导出文本。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentImportCapabilitySpecs() {
        const actions = ["parse_data", "papers", "lookup", "import_identifier", "extract_pdf", "import_pdf"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            source: { type: "string", description: "CSL-JSON or BibTeX source text for parse_data/papers." },
            papers: { type: "array", items: { type: "object" }, description: "CSL-like paper objects for papers." },
            identifier: { type: "string", description: "DOI, arXiv, ISBN, PMID/PMCID, or URL for lookup/import_identifier." },
            path: { type: "string", description: "Local PDF file path for extract_pdf/import_pdf." },
            title: { type: "string", description: "Optional title override for import_identifier/import_pdf." },
            duplicateAction: { type: "string", enum: ["skip", "merge", "create"], description: "Duplicate handling: skip (default), merge, or create." }
        };
        const duplicateAction = (a) => this.agentChoice(a.duplicateAction, "duplicateAction", ["skip", "merge", "create"], { required: false }) || "skip";
        const importOutcome = (outcome, parseErrors = []) => {
            const errors = [...(outcome?.errors || []), ...parseErrors];
            return {
                imported: Number(outcome?.imported) || 0,
                skipped: Number(outcome?.skipped) || 0,
                merged: Number(outcome?.merged) || 0,
                errors
            };
        };
        const summaryFor = (result) => `已导入 ${result.imported} 篇，跳过重复 ${result.skipped} 篇${result.merged ? `，合并 ${result.merged} 篇` : ""}${result.errors.length ? `，失败 ${result.errors.length} 条` : ""}`;
        const lookup = async (identifier) => {
            try {
                return await this.lookupIdentifier(identifier);
            } catch (error) {
                if (error?.name === "AbortError") throw error;
                throw agentFailure("failed", `检索标识符失败：${errorMessage(error)}`, "请核对 DOI/arXiv/ISBN/PMID/URL 是否正确，并确认网络可访问对应接口。");
            }
        };
        const extract = async (pdf) => {
            try {
                return await this.extractPDFMetadata(pdf.bytes, pdf.filename);
            } catch (error) {
                if (error?.name === "AbortError") throw error;
                throw agentFailure("failed", `解析 PDF 元数据失败：${errorMessage(error)}`, "请确认文件是有效 PDF 且不超过 64 MiB。");
            }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_import",
                "Import papers from CSL-JSON, BibTeX, identifiers, or PDFs",
                "Parse CSL-JSON/BibTeX source, import CSL-like papers into Zotero with duplicate policy (skip/merge/create), look up DOI/arXiv/ISBN/PMID/PMCID/URL metadata, import by identifier, extract metadata from a local PDF path (max 64 MiB), or extract + import a PDF. These mirror the plugin import dialogs; open the dialogs via zotero_ui open_import_dialog/open_advanced_import_dialog.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_import", actions, {
                    parse_data: async (a) => {
                        const source = this.agentText(a.source, "source", { required: true });
                        let parsed;
                        try {
                            parsed = this.parseImportData(source);
                        } catch (error) {
                            throw agentFailure("invalid_args", `无法解析导入数据：${errorMessage(error)}`, "请提供有效的 CSL-JSON 或 BibTeX 文本。");
                        }
                        const papers = Array.isArray(parsed.papers) ? parsed.papers : [];
                        return {
                            summary: `解析到 ${papers.length} 篇文献${(parsed.errors || []).length ? `，${parsed.errors.length} 条解析错误` : ""}`,
                            data: { papers, errors: parsed.errors || [], count: papers.length },
                            next: "核对 papers 后可调用 papers 传入这些对象，或直接传 source 导入。"
                        };
                    },
                    papers: async (a) => {
                        const dup = duplicateAction(a);
                        let papers = [];
                        let parseErrors = [];
                        const source = this.agentText(a.source, "source");
                        if (source) {
                            let parsed;
                            try {
                                parsed = this.parseImportData(source);
                            } catch (error) {
                                throw agentFailure("invalid_args", `无法解析导入数据：${errorMessage(error)}`, "请提供有效的 CSL-JSON 或 BibTeX 文本。");
                            }
                            papers = Array.isArray(parsed.papers) ? parsed.papers : [];
                            parseErrors = Array.isArray(parsed.errors) ? parsed.errors : [];
                        } else if (Array.isArray(a.papers)) {
                            if (!a.papers.length || a.papers.length > 100) throw agentFailure("invalid_args", "papers 必须包含 1–100 项", "请提供要导入的文献数组。");
                            papers = a.papers.map((entry, index) => {
                                if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw agentFailure("invalid_args", `papers[${index}] 必须是对象`, "每项至少包含 title。");
                                const normalized = this.normalizeCSLItem(entry);
                                if (!normalized.title) throw agentFailure("invalid_args", `papers[${index}].title 必填`, "请为每篇文献提供标题。");
                                return normalized;
                            });
                        } else {
                            throw agentFailure("invalid_args", "需要 source（CSL-JSON/BibTeX 文本）或 papers 数组", "请传入 source 字符串或 papers 数组。");
                        }
                        if (!papers.length) {
                            return {
                                summary: "没有可导入的文献",
                                data: { imported: 0, skipped: 0, merged: 0, errors: parseErrors, papers: [] },
                                next: "请检查 source 是否包含文献条目。"
                            };
                        }
                        const outcome = await this.importPapers(papers, { duplicateAction: dup });
                        const result = importOutcome(outcome, parseErrors);
                        return {
                            summary: summaryFor(result),
                            data: { ...result, duplicateAction: dup, papers: papers.map((paper) => ({ title: paper.title, doi: cleanText(paper.doi || paper.DOI) })) },
                            next: result.errors.length ? "检查 errors 中失败原因，修正后重试。" : "已写入 Zotero；可调用 refresh_library 更新思源文库索引。"
                        };
                    },
                    lookup: async (a) => {
                        const identifier = this.agentText(a.identifier, "identifier", { required: true });
                        const paper = await lookup(identifier);
                        return {
                            summary: `已检索到文献：${paper?.title || identifier}`,
                            data: { identifier, paper },
                            next: "可调用 import_identifier 直接导入，或修改 title 后导入。"
                        };
                    },
                    import_identifier: async (a) => {
                        const identifier = this.agentText(a.identifier, "identifier", { required: true });
                        const dup = duplicateAction(a);
                        const titleOverride = this.agentText(a.title, "title");
                        let paper = await lookup(identifier);
                        if (!paper || typeof paper !== "object") throw agentFailure("failed", "检索未返回可用文献元数据", "请核对标识符后重试。");
                        if (titleOverride) paper = { ...paper, title: titleOverride };
                        const outcome = await this.importPapers([paper], { duplicateAction: dup });
                        const result = importOutcome(outcome);
                        return {
                            summary: summaryFor(result),
                            data: { identifier, duplicateAction: dup, paper: { title: cleanText(paper.title), doi: cleanText(paper.doi || paper.DOI) }, ...result },
                            next: result.errors.length ? "检查 errors 中失败原因，修正后重试。" : "已写入 Zotero；可调用 refresh_library 更新思源文库索引。"
                        };
                    },
                    extract_pdf: async (a) => {
                        const pdf = this.agentReadLocalPdf(a);
                        const paper = await extract(pdf);
                        return {
                            summary: `已解析 PDF：${paper?.title || pdf.filename}（来源 ${paper?.provider || "?"}，置信度 ${paper?.confidence ?? "?"}）`,
                            data: { path: pdf.path, filename: pdf.filename, size: pdf.bytes.byteLength, paper, warnings: paper?.warnings || [] },
                            next: "核对 title/creators 后调用 import_pdf 导入；可传 title 覆盖识别标题。"
                        };
                    },
                    import_pdf: async (a) => {
                        const dup = duplicateAction(a);
                        const titleOverride = this.agentText(a.title, "title");
                        const pdf = this.agentReadLocalPdf(a);
                        let paper = await extract(pdf);
                        if (!paper || typeof paper !== "object") throw agentFailure("failed", "PDF 解析未返回可用元数据", "请确认文件是有效 PDF 后重试。");
                        if (titleOverride) paper = { ...paper, title: titleOverride };
                        const outcome = await this.importPapers([paper], { duplicateAction: dup });
                        const result = importOutcome(outcome);
                        return {
                            summary: summaryFor(result),
                            data: {
                                path: pdf.path,
                                filename: pdf.filename,
                                duplicateAction: dup,
                                paper: {
                                    title: cleanText(paper.title),
                                    creators: Array.isArray(paper.creators) ? paper.creators.length : 0,
                                    confidence: paper.confidence ?? null,
                                    provider: cleanText(paper.provider),
                                    warnings: paper.warnings || []
                                },
                                ...result
                            },
                            next: result.errors.length ? "检查 errors 后重试；或先用 lookup 补充更准确的元数据。" : "已导入 PDF 元数据；原 PDF 文件不会自动上传到 Zotero。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentLibrariesCapabilitySpecs() {
        const actions = ["list", "create", "set_default", "open_database", "sync_item", "sync_all", "intake_candidates", "intake"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators (unused for most actions)." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys (unused for most actions)." },
            name: { type: "string", description: "Paper library name for create/set_default/open_database." },
            library: { type: "string", description: "Target paper library name for sync_item/intake." },
            keys: { type: "array", items: { type: "string" }, description: "Item keys for intake." }
        };
        const libraries = () => {
            const list = Array.isArray(this.settings?.paperLibraries) ? this.settings.paperLibraries.map((name) => cleanText(name)).filter(Boolean) : [];
            return list.length ? list : [...DEFAULT_SETTINGS.paperLibraries];
        };
        const defaultLibrary = () => {
            const list = libraries();
            const current = cleanText(this.settings?.defaultPaperLibrary);
            return list.includes(current) ? current : list[0];
        };
        return [
            this.agentCapabilitySpec(
                "zotero_libraries",
                "Paper libraries and intake",
                "Manage paper libraries and new-item intake: list (names/default/paper counts), create library, set_default, open_database (creates/syncs/opens the library database doc), sync_item, sync_all, intake_candidates (refresh library then list new unbound items after baseline), intake (create paper pages + database rows for selected keys and advance baseline). UI entries are in zotero_ui (open_library_manager/open_paper_database/open_intake_dialog).",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_libraries", actions, {
                    list: async () => {
                        const list = libraries();
                        const def = defaultLibrary();
                        const counts = new Map(list.map((name) => [name, 0]));
                        Object.values(this.bindings || {}).forEach((binding) => {
                            if (!binding?.parentDocId) return;
                            const name = cleanText(binding.library) || def;
                            if (counts.has(name)) counts.set(name, counts.get(name) + 1);
                        });
                        const rows = list.map((name) => ({ name, isDefault: name === def, paperCount: counts.get(name) || 0 }));
                        return {
                            summary: `共 ${rows.length} 个文献库（默认：${def}）`,
                            data: { libraries: rows, defaultPaperLibrary: def },
                            next: "可用 name 调用 open_database / set_default，或 create 新建文献库。"
                        };
                    },
                    create: async (a) => {
                        const name = this.agentText(a.name, "name", { required: true, allowEmpty: false });
                        if (/[\\/]/.test(name) || name.includes("..")) throw agentFailure("invalid_args", "文献库名称不能包含 / \\ 或 ..", "请使用不含路径分隔符的名称。");
                        const list = libraries();
                        const exists = list.includes(name);
                        if (!exists) await this.updateSettings({ paperLibraries: [...list, name] });
                        const database = await this.ensurePaperDatabase(name);
                        return {
                            summary: exists ? `文献库「${name}」已存在` : `已创建文献库「${name}」`,
                            data: { name, created: !exists, docId: database?.docId || "", libraries: libraries() },
                            next: "可用 zotero_libraries open_database 打开该文献数据库。"
                        };
                    },
                    set_default: async (a) => {
                        const name = this.agentText(a.name, "name", { required: true, allowEmpty: false });
                        const list = libraries();
                        if (!list.includes(name)) throw agentFailure("not_found", `文献库「${name}」不存在`, `可用文献库：${list.join(", ")}；可先调用 create 创建。`, { availableLibraries: list });
                        await this.updateSettings({ defaultPaperLibrary: name });
                        return {
                            summary: `已将默认文献库设为「${name}」`,
                            data: { defaultPaperLibrary: name, libraries: libraries() },
                            next: "新创建的论文页与移动目标默认使用该文献库。"
                        };
                    },
                    open_database: async (a) => {
                        const name = this.agentText(a.name, "name") || defaultLibrary();
                        const list = libraries();
                        if (!list.includes(name)) throw agentFailure("not_found", `文献库「${name}」不存在`, `可用文献库：${list.join(", ")}；可先调用 create 创建。`, { availableLibraries: list });
                        const database = await this.openPaperDatabase(name);
                        return {
                            summary: `已打开文献数据库：${name}`,
                            data: { name: database?.name || name, docId: database?.docId || "", avID: database?.avID || "", opened: true },
                            next: "数据库文档已在思源中打开，并已同步所有已绑定论文行。"
                        };
                    },
                    sync_item: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        const binding = this.bindings?.[this.bindingKey(item.key)];
                        const list = libraries();
                        const library = this.agentText(a.library, "library") || cleanText(binding?.library) || defaultLibrary();
                        if (!list.includes(library)) throw agentFailure("invalid_args", `文献库「${library}」不存在`, `可用文献库：${list.join(", ")}；可先调用 create 创建。`, { availableLibraries: list });
                        const itemID = await this.syncPaperDatabase(item, library);
                        return {
                            summary: `已同步条目到文献库「${library}」`,
                            data: { itemKey: item.key, library, itemID: itemID || "" },
                            next: "数据库行与元数据列已更新。"
                        };
                    },
                    sync_all: async () => {
                        const outcome = await this.syncAllPaperDatabases();
                        const synced = Number(outcome?.synced) || 0;
                        const errors = Array.isArray(outcome?.errors) ? outcome.errors : [];
                        return {
                            summary: `已同步 ${synced} 条论文数据库行${errors.length ? `，失败 ${errors.length} 条` : ""}`,
                            data: { synced, errors },
                            next: errors.length ? "检查 errors 中失败的论文文档或数据库后重试。" : "全部已绑定论文行已同步。"
                        };
                    },
                    intake_candidates: async () => {
                        await this.refreshLibrary(false);
                        const now = new Date().toISOString();
                        let baseline = cleanText(this.settings?.lastIntakeTime);
                        let candidates = [];
                        let baselineInitialized = false;
                        if (!baseline) {
                            await this.updateSettings({ lastIntakeTime: now });
                            baseline = now;
                            baselineInitialized = true;
                        } else {
                            candidates = this.intakeCandidates();
                        }
                        const rows = candidates.slice(0, 100).map((item) => ({ ...this.agentItemSummary(item), dateAdded: cleanText(item?.data?.dateAdded) }));
                        return {
                            summary: baselineInitialized ? "首次使用：已把入库基线设为当前时间，没有待导入的新增文献" : rows.length ? `找到 ${candidates.length} 条待导入新增文献` : "没有待导入的新增文献",
                            data: { candidates: rows, count: candidates.length, baseline, baselineInitialized, truncated: Math.max(0, candidates.length - rows.length) },
                            next: baselineInitialized ? "此后在 Zotero 新增的未绑定文献会出现在候选中。" : rows.length ? "选择条目后调用 intake（keys + library）导入。" : "在 Zotero 新增文献并刷新后重试。"
                        };
                    },
                    intake: async (a) => {
                        const keys = this.agentStringList(a.keys, "keys", { required: true, max: 50 });
                        const list = libraries();
                        const library = this.agentText(a.library, "library") || defaultLibrary();
                        if (!list.includes(library)) throw agentFailure("invalid_args", `文献库「${library}」不存在`, `可用文献库：${list.join(", ")}；可先调用 create 创建。`, { availableLibraries: list });
                        const items = [];
                        for (const key of keys) {
                            const item = await this.resolveAgentItem({ itemKey: key });
                            const binding = this.bindings?.[this.bindingKey(item.key)];
                            if (binding?.parentDocId) throw agentFailure("invalid_args", `条目 ${item.key} 已有论文页，无需入库`, "如需重新打开请用 zotero_paper open_home/open_note。", { itemKey: item.key });
                            items.push(item);
                        }
                        const candidatesBefore = this.intakeCandidates();
                        const outcome = await this.intakePapers(items.map((item) => item.key), library);
                        const errors = Array.isArray(outcome?.errors) ? outcome.errors : [];
                        let baseline = cleanText(this.settings?.lastIntakeTime);
                        if (!errors.length) {
                            const now = new Date().toISOString();
                            const selected = new Set(items.map((item) => item.key));
                            const pending = candidatesBefore
                                .filter((item) => !selected.has(item.key))
                                .map((item) => Date.parse(item?.data?.dateAdded || ""))
                                .filter((value) => Number.isFinite(value));
                            baseline = pending.length ? new Date(Math.min(...pending) - 1).toISOString() : now;
                            await this.updateSettings({ lastIntakeTime: baseline });
                        }
                        return {
                            summary: `已入库 ${Number(outcome?.imported) || 0} 篇文献${errors.length ? `，失败 ${errors.length} 条` : ""}`,
                            data: { library, keys: items.map((item) => item.key), imported: Number(outcome?.imported) || 0, errors, baselineUpdated: !errors.length, baseline },
                            next: errors.length ? "存在失败条目，入库基线未推进；修复后可重试。" : "已创建论文页并写入文献数据库。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentSettingsCapabilitySpecs() {
        const actions = ["get", "list_options", "update", "complete_onboarding"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            patch: { type: "object", additionalProperties: true, description: "Settings patch: field key -> new value. Only plugin setting fields are allowed; see zotero_settings list_options." }
        };
        const specs = {
            notebook: { kind: "notebook" },
            rootName: { kind: "string", allowEmpty: true },
            attachmentImportDir: { kind: "dir" },
            authorLimit: { kind: "int", min: 0, max: 99 },
            autoImport: { kind: "bool" },
            syncMode: { kind: "enum", values: ["incremental", "full"] },
            librarySyncInterval: { kind: "int", min: 0, max: 1440 },
            noteSyncInterval: { kind: "int", min: 0, max: 1440 },
            workflowQueueEnabled: { kind: "bool" },
            readingSyncEnabled: { kind: "bool" },
            readingStartPercent: { kind: "int", min: 1, max: 100 },
            readingDonePercent: { kind: "int", min: 1, max: 100 },
            citationStyle: { kind: "enum", values: CITATION_STYLES.map(([value]) => value) },
            citationForm: { kind: "enum", values: CITATION_FORMS },
            citationLinkBehavior: { kind: "enum", values: CITATION_LINK_BEHAVIORS },
            bibliographyHeading: { kind: "string", allowEmpty: true },
            citeKeyFormat: { kind: "string", allowEmpty: true },
            defaultPaperTags: { kind: "string", allowEmpty: true },
            noteTemplate: { kind: "string", allowEmpty: true },
            homeTemplate: { kind: "string", allowEmpty: true },
            translationBackend: { kind: "enum", values: ["cli", "server"] },
            translationServerUrl: { kind: "string", url: true, nonEmpty: true },
            translationServerEngine: { kind: "string", nonEmpty: true },
            translationServerService: { kind: "string", nonEmpty: true },
            translationServerModel: { kind: "string", nonEmpty: true },
            translationServerReasoningEffort: { kind: "enum", values: ["", "none", "low", "medium", "high", "xhigh", "max"] },
            translationServerApiUrl: { kind: "string", url: true, nonEmpty: true },
            translationServerSecretName: { kind: "string", allowEmpty: true, envName: true },
            pdf2zhPath: { kind: "string", allowEmpty: true },
            translationSource: { kind: "string", nonEmpty: true },
            translationTarget: { kind: "string", nonEmpty: true },
            translationConcurrency: { kind: "int", min: 1, max: 8 },
            translationDualConcurrency: { kind: "int", min: 1, max: 128 },
            translationSecretNames: { kind: "stringList", envName: true },
            relatedMaxCandidates: { kind: "int", min: 1, max: 50 },
            relatedSimilarityThreshold: { kind: "int", min: 1, max: 20 },
            relatedWriteBack: { kind: "bool" }
        };
        const validatePatch = async (rawPatch) => {
            const entries = Object.entries(rawPatch);
            if (!entries.length) throw agentFailure("invalid_args", "patch 至少需要 1 个字段", "请传入要更新的设置字段，例如 {citationStyle:'apa'}。");
            const unknown = entries.map(([key]) => key).filter((key) => !Object.prototype.hasOwnProperty.call(specs, key));
            if (unknown.length) throw agentFailure("invalid_args", `不支持更新的设置字段：${unknown.join(", ")}`, "可先调用 zotero_settings list_options 查看允许的设置字段；论文文库请用 zotero_libraries。", { allowedFields: Object.keys(specs) });
            const patch = {};
            for (const [key, value] of entries) {
                const spec = specs[key];
                if (spec.kind === "bool") {
                    patch[key] = this.agentBoolean(value, key, { required: true });
                } else if (spec.kind === "int") {
                    patch[key] = this.agentNumber(value, key, { required: true, integer: true, min: spec.min, max: spec.max });
                } else if (spec.kind === "enum") {
                    patch[key] = this.agentChoice(value, key, spec.values, { required: true });
                } else if (spec.kind === "stringList") {
                    const list = this.agentStringList(value, key, { max: 50 });
                    if (spec.envName && list.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
                        throw agentFailure("invalid_args", `${key} 只能包含合法变量名（字母、数字、下划线，且不以数字开头）`, "请填写思源密钥库中的变量名列表。");
                    }
                    patch[key] = [...new Set(list)];
                } else if (spec.kind === "notebook") {
                    const text = this.agentText(value, key, { required: true, allowEmpty: true });
                    if (text) {
                        let data;
                        try {
                            data = await this.request("/api/notebook/lsNotebooks");
                        } catch (error) {
                            throw agentFailure("failed", `无法读取思源笔记本列表：${errorMessage(error)}`, "请确认思源内核可用后重试。");
                        }
                        const notebooks = (data?.notebooks || []).filter((notebook) => !notebook.closed);
                        if (!notebooks.some((notebook) => notebook.id === text)) {
                            throw agentFailure("invalid_args", `笔记本 ${text} 不存在或已关闭`, "请先调用 zotero_settings list_options 获取可用 notebook id。", { availableNotebooks: notebooks.map((notebook) => ({ id: notebook.id, name: notebook.name })) });
                        }
                    }
                    patch[key] = text;
                } else if (spec.kind === "dir") {
                    const raw = this.agentText(value, key, { required: true, allowEmpty: true });
                    if (raw && (/^[A-Za-z]:/.test(raw) || raw.startsWith("//") || /(^|[\\/])\.\.([\\/]|$)/.test(raw) || /[<>:"|?*\u0000-\u001f]/.test(raw))) {
                        throw agentFailure("invalid_args", "attachmentImportDir 必须是 data 目录下 assets/ 内的相对路径", "示例：assets/zotero");
                    }
                    patch[key] = normalizeAttachmentImportDir(raw);
                } else {
                    let text = this.agentText(value, key, { required: true, allowEmpty: spec.allowEmpty === true });
                    if (spec.nonEmpty && !text) throw agentFailure("invalid_args", `${key} 不能为空`, "请传入非空字符串。");
                    if (spec.envName && text && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) {
                        throw agentFailure("invalid_args", `${key} 必须是合法的密钥变量名`, "请填写思源密钥库中的变量名，而不是密钥值。");
                    }
                    if (spec.url && !/^https?:\/\//i.test(text)) {
                        throw agentFailure("invalid_args", `${key} 必须是 http/https URL`, "请传入以 http:// 或 https:// 开头的地址。");
                    }
                    if (key === "translationServerUrl") text = text.replace(/\/+$/, "");
                    patch[key] = text;
                }
            }
            return patch;
        };
        return [
            this.agentCapabilitySpec(
                "zotero_settings",
                "Plugin settings",
                "Read and update plugin settings: get current settings, list_options (tabs/fields/options + notebooks), update validated patch fields (notebook, rootName, attachmentImportDir, sync/writing/translation/related settings), complete_onboarding (mark the onboarding guide as completed so it is not shown again; same effect as the guide's finish/skip button). Does not accept secret values; only secret variable names are stored. UI entry points are open_settings/open_secrets/open_environment_check/open_onboarding/open_binding_issues in zotero_ui; paper libraries are managed by zotero_libraries.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_settings", actions, {
                    get: async () => ({
                        summary: `当前设置：notebook=${cleanText(this.settings?.notebook) || "未设置"}，citationStyle=${cleanText(this.settings?.citationStyle) || DEFAULT_SETTINGS.citationStyle}`,
                        data: { settings: { ...(this.settings || {}) } },
                        next: "可用 list_options 查看所有可配置字段与选项，用 update 修改。"
                    }),
                    list_options: async () => {
                        const tabs = this.settingsTabs().map((tab) => ({
                            id: tab.id,
                            label: tab.label,
                            fields: (tab.fields || []).map((field) => ({
                                key: field.key,
                                label: field.label,
                                type: field.type,
                                min: field.min,
                                max: field.max,
                                hint: field.hint,
                                options: Array.isArray(field.options) ? field.options : undefined
                            }))
                        }));
                        let notebooks = [];
                        let notebooksError = "";
                        try {
                            const data = await this.request("/api/notebook/lsNotebooks");
                            notebooks = (data?.notebooks || []).filter((notebook) => !notebook.closed).map((notebook) => ({ id: notebook.id, name: notebook.name }));
                        } catch (error) {
                            notebooksError = errorMessage(error);
                        }
                        return {
                            summary: `共 ${tabs.length} 组设置，${notebooks.length} 个可用笔记本`,
                            data: { tabs, notebooks, notebooksError, settings: { ...(this.settings || {}) }, libraries: Array.isArray(this.settings?.paperLibraries) ? this.settings.paperLibraries : [...DEFAULT_SETTINGS.paperLibraries], defaultPaperLibrary: cleanText(this.settings?.defaultPaperLibrary) || DEFAULT_SETTINGS.defaultPaperLibrary },
                            next: "把要修改的字段放入 patch 调用 update；notebook 使用 notebooks 中的 id。"
                        };
                    },
                    complete_onboarding: async () => {
                        const updated = await this.updateSettings({ onboardingCompleted: true });
                        return {
                            summary: "已把使用引导标记为已完成，之后不再自动弹出",
                            data: { onboardingCompleted: updated?.onboardingCompleted !== false },
                            next: "如需再次查看引导，可调用 zotero_ui open_onboarding（只打开对话框，不改此标记）。"
                        };
                    },
                    update: async (a) => {
                        const rawPatch = this.agentPlainObject(a.patch, "patch", { required: true });
                        const patch = await validatePatch(rawPatch);
                        const previous = {
                            notebook: this.settings?.notebook,
                            rootName: this.settings?.rootName,
                            defaultPaperTags: this.settings?.defaultPaperTags
                        };
                        const updated = await this.updateSettings(patch);
                        let migrated = false;
                        if (previous.notebook !== updated.notebook || previous.rootName !== updated.rootName) {
                            if (typeof this.migrateBindings === "function") {
                                await this.migrateBindings();
                                migrated = true;
                            }
                        }
                        let defaultTags = null;
                        if (previous.defaultPaperTags !== updated.defaultPaperTags && typeof this.applyDefaultPaperTagsToAll === "function") {
                            defaultTags = await this.applyDefaultPaperTagsToAll();
                        }
                        try { if (typeof this.syncSettingsControls === "function") this.syncSettingsControls(); } catch {}
                        try { if (typeof this.startAutoSync === "function") this.startAutoSync(); } catch {}
                        try {
                            if (typeof this.stopWorkflowQueue === "function") this.stopWorkflowQueue();
                            if (typeof this.startWorkflowQueue === "function") this.startWorkflowQueue();
                        } catch {}
                        return {
                            summary: `已更新设置：${Object.keys(patch).join(", ")}`,
                            data: { updatedFields: Object.keys(patch), settings: { ...updated }, migratedBindings: migrated, defaultTags },
                            next: migrated ? "论文文档已按新笔记本/根文档迁移；可调用 zotero_paper inspect_binding 核对。" : defaultTags ? "新默认标签已应用到全部论文文档。" : "设置已保存到插件数据目录并立即生效。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentTranslationCapabilitySpecs() {
        const actions = ["environment", "status", "submit", "cancel", "cancel_all"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            ...AGENT_LOCATOR_PROPERTIES,
            items: { type: "array", items: { type: "object" }, description: "Multiple item locators for submit/status." },
            itemKeys: { type: "array", items: { type: "string" }, description: "Multiple item keys for submit/status." },
            mode: { type: "string", enum: ["mono", "dual"], description: "Translation mode for submit." }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_translation",
                "PDF translation environment and queue",
                "Check translation environment (server/cli backend, health, secret variable availability without exposing values), view translation job status (all jobs or specific items), submit translation tasks without blocking, cancel one job, or cancel all. translate_paper remains the blocking single-item convenience capability. Locate by itemKey/doi/title/docId or current bound document/Dock selection; batch via items/itemKeys.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_translation", actions, {
                    environment: async () => {
                        const s = this.settings || {};
                        const backend = this.translationBackend();
                        const rows = [];
                        const add = (key, label, ok, detail) => { rows.push({ key, label, ok: !!ok, detail: detail || "" }); };
                        if (backend === "server") {
                            const baseUrl = (cleanText(s.translationServerUrl) || DEFAULT_SETTINGS.translationServerUrl).replace(/\/+$/, "");
                            add("server", "翻译服务地址", true, baseUrl);
                            let healthOK = false;
                            let healthDetail = "";
                            try {
                                const response = await this.httpRequest(`${baseUrl}/health`, { method: "GET", timeout: 8000 });
                                const payload = this.parseServerJson(response);
                                healthOK = response.status === 200 && payload?.status === "ok";
                                healthDetail = healthOK ? `HTTP 200${Array.isArray(payload.engines) && payload.engines.length ? `，可用引擎 ${payload.engines.join("、")}` : ""}` : `HTTP ${response.status}${payload?.message ? `：${payload.message}` : ""}`;
                            } catch (error) {
                                healthDetail = errorMessage(error);
                            }
                            add("health", "翻译服务健康检查", healthOK, healthDetail);
                            const secretName = cleanText(s.translationServerSecretName);
                            let secretOK = false;
                            let secretDetail = "";
                            if (!secretName) {
                                secretDetail = "未设置翻译服务密钥变量名";
                            } else if (typeof this.getSecret !== "function") {
                                secretDetail = "思源密钥接口不可用";
                            } else {
                                try {
                                    const value = await this.getSecret(secretName);
                                    secretOK = typeof value === "string" && value.trim().length > 0;
                                    secretDetail = `变量 ${secretName} ${secretOK ? "已配置" : "未找到或为空"}`;
                                } catch (error) {
                                    secretDetail = `读取变量 ${secretName} 失败：${errorMessage(error)}`;
                                }
                            }
                            add("secret", "翻译服务密钥变量", secretOK, secretDetail);
                        } else {
                            const executable = cleanText(s.pdf2zhPath) || "pdf2zh";
                            let cliOK = false;
                            let cliDetail = "";
                            try {
                                const runner = typeof this.processRunner === "function" ? this.processRunner : this.defaultProcessRunner?.bind(this);
                                if (typeof runner !== "function") throw new Error("pdf2zh 运行器不可用");
                                const result = await runner(executable, ["--help"], { signal: AbortSignal.timeout(15000) });
                                cliOK = !result || result.code === 0;
                                cliDetail = cliOK ? "可执行" : `退出码 ${result?.code}`;
                            } catch (error) {
                                cliDetail = errorMessage(error);
                            }
                            add("pdf2zh", "pdf2zh 可执行文件", cliOK, `${executable} · ${cliDetail}`);
                            const names = Array.isArray(s.translationSecretNames) ? s.translationSecretNames : String(s.translationSecretNames || "").split(",").map((name) => name.trim()).filter(Boolean);
                            if (!names.length) {
                                add("secret", "翻译密钥变量", true, "未配置（仅命令行翻译需要）");
                            } else {
                                let secretOK = false;
                                let secretDetail = "";
                                try {
                                    await this.translationEnvironment();
                                    secretOK = true;
                                    secretDetail = `变量 ${names.join(", ")} 可读取`;
                                } catch (error) {
                                    secretDetail = errorMessage(error);
                                }
                                add("secret", "翻译密钥变量", secretOK, secretDetail);
                            }
                        }
                        const failed = rows.filter((row) => ["health", "secret", "pdf2zh"].includes(row.key) && !row.ok);
                        return {
                            summary: failed.length ? `翻译环境检查发现 ${failed.length} 项问题` : `翻译环境可用（${backend}）`,
                            data: {
                                backend,
                                source: cleanText(s.translationSource) || DEFAULT_SETTINGS.translationSource,
                                target: cleanText(s.translationTarget) || DEFAULT_SETTINGS.translationTarget,
                                rows,
                                checks: { backend, healthy: failed.length === 0, failed: failed.map((row) => row.key) }
                            },
                            next: failed.length ? "按 rows 中未通过项修复：服务模式检查服务是否启动与密钥变量；命令行模式检查 pdf2zh 可执行文件与密钥变量。" : "可调用 zotero_translation submit 或 translate_paper 开始翻译。"
                        };
                    },
                    status: async (a) => {
                        this.initTranslationState();
                        const hasLocator = ["itemKey", "doi", "title", "docId", "items", "itemKeys"].some((key) => a[key] !== undefined && a[key] !== null && a[key] !== "");
                        if (hasLocator) {
                            const items = await this.resolveAgentItems(a, { max: 100 });
                            const jobs = items.map((item) => ({ ...this.agentItemSummary(item), job: this.agentTranslationJob(item.key) }));
                            const active = jobs.filter((entry) => entry.job && ["running", "pending"].includes(entry.job.status)).length;
                            return {
                                summary: jobs.length === 1 ? (jobs[0].job ? `翻译任务状态：${jobs[0].job.status}` : "该文献当前没有翻译任务") : `查询 ${jobs.length} 篇文献的翻译任务`,
                                data: { jobs, count: jobs.length, active },
                                next: active ? "任务仍在运行或排队，稍后再次查询。" : "如需开始翻译可调用 submit 或 translate_paper。"
                            };
                        }
                        const entries = [...(this.translationJobs || new Map()).entries()].map(([itemKey]) => {
                            const item = (this.library?.items || []).find((candidate) => candidate?.key === itemKey) || null;
                            return { itemKey, title: item ? itemTitle(item) : "", job: this.agentTranslationJob(itemKey) };
                        });
                        const counts = { running: 0, pending: 0, completed: 0, error: 0, cancelled: 0, total: entries.length };
                        entries.forEach((entry) => {
                            const status = entry.job?.status || "";
                            if (Object.prototype.hasOwnProperty.call(counts, status) && status !== "total") counts[status] += 1;
                        });
                        return {
                            summary: counts.total ? `翻译任务：运行 ${counts.running}，排队 ${counts.pending}，完成 ${counts.completed}，失败 ${counts.error}，取消 ${counts.cancelled}` : "当前没有翻译任务",
                            data: { jobs: entries, counts },
                            next: counts.total ? "可用 cancel / cancel_all 取消任务，或等待完成后查看结果。" : "可调用 submit / translate_paper 创建翻译任务。"
                        };
                    },
                    submit: async (a) => {
                        const items = await this.resolveAgentItems(a, { max: 20 });
                        const mode = this.agentChoice(a.mode, "mode", ["mono", "dual"], { required: true });
                        this.initTranslationState();
                        await this.queueTranslations(items.map((item) => item.key), mode);
                        const jobs = items.map((item) => ({ ...this.agentItemSummary(item), job: this.agentTranslationJob(item.key) }));
                        return {
                            summary: `已提交翻译任务：${items.length} 篇（${mode}）`,
                            data: { mode, jobs },
                            next: "任务在后台队列执行；用 zotero_translation status 查看进度，或 cancel 取消。"
                        };
                    },
                    cancel: async (a) => {
                        const item = await this.resolveAgentItem(a);
                        this.initTranslationState();
                        const job = this.translationJobs?.get(item.key);
                        if (!job) throw agentFailure("not_found", `文献 ${itemTitle(item)} 当前没有翻译任务`, "可先用 zotero_translation status 查看全部任务。");
                        if (!["running", "pending"].includes(job.status)) {
                            return {
                                summary: `翻译任务当前不需要取消（状态：${job.status}）`,
                                data: { itemKey: item.key, cancelled: false, job: this.agentTranslationJob(item.key) },
                                next: "已结束的任务无法取消。"
                            };
                        }
                        this.cancelTranslation(item.key);
                        return {
                            summary: `已取消翻译任务：${itemTitle(item)}`,
                            data: { itemKey: item.key, cancelled: true, job: this.agentTranslationJob(item.key) },
                            next: "如需重新翻译，可再次调用 submit 或 translate_paper。"
                        };
                    },
                    cancel_all: async () => {
                        this.initTranslationState();
                        const active = [...(this.translationJobs?.values?.() || [])].filter((job) => ["running", "pending"].includes(job?.status)).length;
                        this.cancelTranslations();
                        const jobs = [...(this.translationJobs || new Map()).keys()].map((itemKey) => ({ itemKey, job: this.agentTranslationJob(itemKey) }));
                        return {
                            summary: active ? `已取消 ${active} 个翻译任务` : "没有正在运行或排队的翻译任务",
                            data: { cancelled: active, jobs },
                            next: "之后提交新任务会重新启用翻译队列。"
                        };
                    }
                }, args)
            )
        ];
    }

    agentWorkflowCapabilitySpecs() {
        const actions = ["status", "list_jobs"];
        const properties = {
            action: { type: "string", enum: actions, description: actions.join(" | ") },
            directory: { type: "string", enum: ["pending", "processing", "completed", "failed"], description: "Job directory for list_jobs." }
        };
        return [
            this.agentCapabilitySpec(
                "zotero_workflow",
                "Research import queue status",
                "Inspect the plugin-private research import queue (jobs/pending, processing, completed, failed) read-only. External tools submit job files; the plugin processes them automatically every 2 seconds when workflowQueueEnabled is on. The agent should normally use direct capabilities (ensure_papers, write_documents, zotero_import) instead of submitting job files.",
                { properties, required: ["action"] },
                (args) => this.runAgentCapability("zotero_workflow", actions, {
                    status: async () => {
                        const directories = {};
                        for (const directory of ["pending", "processing", "completed", "failed"]) {
                            try {
                                const rows = await this.listWorkflowJobs(directory);
                                const jobs = [];
                                for (const row of rows.slice(-10)) {
                                    let meta = { name: row.name, updated: row.updated };
                                    try {
                                        const job = await this.readWorkflowJob(directory, row.name);
                                        meta = {
                                            ...meta,
                                            id: cleanText(job?.id),
                                            type: cleanText(job?.type),
                                            status: cleanText(job?.status),
                                            error: cleanText(job?.error),
                                            completedAt: cleanText(job?.completedAt)
                                        };
                                    } catch {}
                                    jobs.push(meta);
                                }
                                directories[directory] = { count: rows.length, jobs };
                            } catch (error) {
                                directories[directory] = { count: 0, jobs: [], error: errorMessage(error) };
                            }
                        }
                        return {
                            summary: `研究导入队列：待处理 ${directories.pending.count}，处理中 ${directories.processing.count}，已完成 ${directories.completed.count}，失败 ${directories.failed.count}`,
                            data: { queueEnabled: this.settings?.workflowQueueEnabled !== false, directories },
                            next: "队列由外部写入插件私有 jobs 目录，启用时插件每 2 秒自动处理；智能体可直接使用 ensure_papers / write_documents 等能力完成同类导入。"
                        };
                    },
                    list_jobs: async (a) => {
                        const directory = this.agentChoice(a.directory, "directory", ["pending", "processing", "completed", "failed"], { required: false }) || "pending";
                        let rows;
                        try {
                            rows = await this.listWorkflowJobs(directory);
                        } catch (error) {
                            throw agentFailure("failed", `读取任务目录 ${directory} 失败：${errorMessage(error)}`, "请确认思源内核可用；任务目录可能尚未创建。");
                        }
                        return {
                            summary: `${directory} 目录有 ${rows.length} 个任务`,
                            data: { directory, jobs: rows, count: rows.length },
                            next: "可用 status 查看各目录计数与最近任务摘要。"
                        };
                    }
                }, args)
            )
        ];
    }


    agentCoreCapabilitySpecs() {
        return [
            this.agentCapabilitySpec(
                "ensure_papers",
                "Ensure Zotero papers",
                "Ensure Zotero items and linked SiYuan paper documents exist. Args: {papers:[{title,doi,arxiv_id,url,creators,tags}]}",
                {
                    properties: {
                        papers: {
                            type: "array",
                            maxItems: 50,
                            description: "Papers to ensure; each paper needs a title.",
                            items: {
                                type: "object",
                                properties: {
                                    title: { type: "string" },
                                    doi: { type: "string" },
                                    arxiv_id: { type: "string" },
                                    url: { type: "string" },
                                    creators: { type: "array", items: { type: "object" } },
                                    tags: { type: "array", items: { type: "string" } }
                                },
                                required: ["title"]
                            }
                        },
                        forceCreate: { type: "boolean", description: "Create new items even when a matching item exists." }
                    },
                    required: ["papers"]
                },
                async (args) => {
                    if (!Array.isArray(args?.papers) || !args.papers.length || args.papers.length > 50) {
                        throw agentFailure("invalid_args", "papers must be an array of 1–50 items", "请传入 1–50 篇论文，每篇至少包含 title。");
                    }
                    args.papers.forEach((paper, index) => {
                        if (!paper || typeof paper !== "object" || Array.isArray(paper)) throw agentFailure("invalid_args", `papers[${index}] 必须是对象`);
                        const title = this.agentText(paper.title, `papers[${index}].title`, { required: true });
                        if (!title) throw agentFailure("invalid_args", `papers[${index}].title 必填`);
                    });
                    const forceCreate = this.agentBoolean(args.forceCreate, "forceCreate") === true;
                    const results = await this.ensurePapers(args.papers, { forceCreate });
                    return {
                        summary: `已处理 ${results.length} 篇论文（新增/已存在见 itemStatus）`,
                        data: { papers: results },
                        next: "检查 papers 中每项的 itemStatus 与 docId；error 项可修正参数后重试。"
                    };
                }
            ),
            this.agentCapabilitySpec(
                "write_documents",
                "Write research documents",
                "Write Markdown research documents with conflict protection. Args: {documents:[{docId,path,content,expectedHash,onConflict}]}. Documents using onConflict='overwrite' require the user to confirm in the plugin's strong confirmation dialog before anything is written.",
                {
                    properties: {
                        documents: {
                            type: "array",
                            maxItems: 50,
                            description: "Documents to write. onConflict='report' never overwrites without a matching expectedHash; onConflict='overwrite' is destructive and requires manual confirmation.",
                            items: {
                                type: "object",
                                properties: {
                                    docId: { type: "string" },
                                    path: { type: "string" },
                                    content: { type: "string" },
                                    expectedHash: { type: ["string", "null"] },
                                    onConflict: { type: "string", enum: ["report", "overwrite"] },
                                    attrs: { type: "object", description: "Optional custom-research-* attributes." }
                                },
                                required: ["content"]
                            }
                        }
                    },
                    required: ["documents"]
                },
                async (args) => {
                    if (!Array.isArray(args?.documents) || !args.documents.length || args.documents.length > 50) {
                        throw agentFailure("invalid_args", "documents must be an array of 1–50 items", "请传入 1–50 个文档操作，每项包含 path/docId 与 content。");
                    }
                    const documents = [];
                    for (let index = 0; index < args.documents.length; index += 1) {
                        const raw = args.documents[index];
                        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw agentFailure("invalid_args", `documents[${index}] 必须是对象`);
                        const docId = this.agentText(raw.docId, `documents[${index}].docId`);
                        const pathValue = this.agentText(raw.path, `documents[${index}].path`);
                        if (!docId && !pathValue) throw agentFailure("invalid_args", `documents[${index}] 需要 docId 或 path`);
                        if (typeof raw.content !== "string") throw agentFailure("invalid_args", "Invalid document path or conflict policy / 文档路径或冲突策略无效");
                        if (raw.onConflict !== undefined && !["report", "overwrite"].includes(raw.onConflict)) {
                            throw agentFailure("invalid_args", "Invalid document path or conflict policy / 文档路径或冲突策略无效");
                        }
                        if (raw.expectedHash !== undefined && raw.expectedHash !== null && typeof raw.expectedHash !== "string") {
                            throw agentFailure("invalid_args", `documents[${index}].expectedHash 必须是字符串或 null`);
                        }
                        if (raw.attrs !== undefined && raw.attrs !== null) {
                            if (typeof raw.attrs !== "object" || Array.isArray(raw.attrs)) throw agentFailure("invalid_args", `documents[${index}].attrs 必须是对象`);
                            Object.keys(raw.attrs).forEach((name) => {
                                if (!name.startsWith("custom-research-")) throw agentFailure("invalid_args", "Unsupported document attribute.");
                            });
                        }
                        if (pathValue) {
                            try {
                                this.researchDocumentPath(pathValue);
                            } catch (error) {
                                throw agentFailure("invalid_args", errorMessage(error), "path 必须是以 / 开头且不含 .. 或反斜杠的思源文档路径。");
                            }
                        }
                        const operation = { content: raw.content };
                        if (docId) operation.docId = docId;
                        if (pathValue) operation.path = pathValue;
                        if (raw.expectedHash !== undefined) operation.expectedHash = raw.expectedHash;
                        if (raw.onConflict !== undefined) operation.onConflict = raw.onConflict;
                        if (raw.attrs) operation.attrs = raw.attrs;
                        operation.markdown = raw.content;
                        documents.push(operation);
                    }
                    const overwrite = documents.filter((operation) => operation.onConflict === "overwrite");
                    if (overwrite.length) {
                        const dialog = this.openStrongConfirmDialog({
                            title: "确认覆盖写入",
                            warningTitle: "覆盖写入会替换已有文档内容",
                            warningDetail: `${overwrite.length} 个文档使用 onConflict=overwrite，可能覆盖用户在思源中的修改，且不会自动备份。`,
                            warningNote: "确认前不会写入任何文档；取消则全部不执行。",
                            targets: overwrite.map((operation) => ({ title: operation.path || operation.docId, key: operation.onConflict || "" })),
                            checkLabel: "我已确认要覆盖写入上述文档，并了解原有内容可能被替换。",
                            phrase: "覆盖写入",
                            phraseLabel: "请输入「覆盖写入」以确认",
                            confirmLabel: "确认覆盖写入",
                            runningLabel: "正在写入…",
                            successMessage: (result) => {
                                const list = Array.isArray(result) ? result : [];
                                const failed = list.filter((entry) => entry?.status === "error").length;
                                return failed ? `覆盖写入完成，但有 ${failed} 个文档失败` : `已覆盖写入 ${list.length} 个文档`;
                            },
                            onConfirm: () => this.writeDocuments(documents)
                        });
                        if (!dialog) throw agentFailure("failed", "无法打开覆盖写入确认对话框", "请确认插件界面可用后重试。");
                        return {
                            status: "awaiting_confirmation",
                            summary: `已打开覆盖写入确认对话框（${overwrite.length} 个文档）。确认前不会写入。`,
                            data: { targets: overwrite.map((operation) => operation.path || operation.docId), phrase: "覆盖写入", requiresConfirmation: true },
                            next: "请在思源界面中勾选确认项并逐字输入「覆盖写入」后点击确认；未确认前不会写入任何文档。"
                        };
                    }
                    const results = await this.writeDocuments(documents);
                    const failed = results.filter((entry) => entry?.status === "error").length;
                    return {
                        summary: failed ? `写入完成，${failed} 个文档失败` : `已写入 ${results.length} 个文档`,
                        data: { documents: results },
                        next: failed ? "检查 documents 中 error 项，修正参数或冲突后重试。" : "如需回读内容，可调用 zotero_export document 或查看返回的 contentHash。"
                    };
                }
            ),
            this.agentCapabilitySpec(
                "refresh_library",
                "Refresh Zotero library",
                "Refresh the Zotero library cache from the local Zotero API and return the item count. Args: {notify?:boolean}",
                {
                    properties: {
                        notify: { type: "boolean", description: "Show the host notification when true; defaults to false." }
                    }
                },
                async (args) => {
                    const notify = this.agentBoolean(args?.notify, "notify") === true;
                    await this.refreshLibrary(notify);
                    const items = Array.isArray(this.library?.items) ? this.library.items.length : 0;
                    const collections = Array.isArray(this.library?.collections) ? this.library.collections.length : 0;
                    return {
                        summary: `${items} items`,
                        data: { items, collections, serverID: cleanText(this.library?.serverID), importedAt: Number(this.library?.importedAt) || 0 },
                        next: "文库索引已更新；可用 zotero_library list_items 查询条目。"
                    };
                }
            ),
            this.agentCapabilitySpec(
                "translate_paper",
                "Translate paper PDF",
                "Translate one paper PDF into a separate translation attachment using the configured pdf2zh backend (CLI or local PDF2zh Server). Locate the paper by itemKey, doi, title, docId, or current bound document/Dock selection. Args: {itemKey?|doi?|title?|docId?, mode:'mono'|'dual'}",
                {
                    properties: {
                        ...AGENT_LOCATOR_PROPERTIES,
                        mode: { type: "string", enum: ["mono", "dual"], description: "Translation output mode: mono or dual." }
                    },
                    required: ["mode"]
                },
                async (args) => {
                    const mode = this.agentChoice(args?.mode, "mode", ["mono", "dual"], { required: true });
                    const item = await this.resolveAgentItem(args || {});
                    this.initTranslationState();
                    await this.queueTranslations([item.key], mode);
                    await this.waitForTranslationIdle();
                    const job = this.translationJobs.get(item.key);
                    if (!job) throw agentFailure("failed", `未能创建文献 ${item.key} 的翻译任务`, "请检查翻译设置与队列状态后重试。");
                    if (job.status === "error") throw agentFailure("failed", job.error || "pdf2zh 翻译失败", "可用 zotero_translation health 检查翻译环境后重试。");
                    if (job.status === "cancelled") throw agentFailure("failed", `翻译 ${item.key} 已取消`, "如需继续，请重新调用 translate_paper。");
                    if (job.status !== "completed") throw agentFailure("failed", `翻译 ${item.key} 未完成：${job.status}`, "请稍后用 zotero_translation status 查看任务状态。");
                    return {
                        summary: `翻译 ${item.key}: ${job.status}`,
                        data: { itemKey: item.key, mode, status: job.status },
                        next: "译稿已作为独立附件处理；如需打开或导入思源，可继续调用 zotero_item open_pdf 或 zotero_attachments import。"
                    };
                }
            )
        ];
    }

    registerAgentCapability(action) {
        const name = cleanText(action?.name);
        const description = cleanText(action?.description);
        if (!name || !description || typeof action?.handler !== "function") return "";
        try {
            if (typeof this.addAgentCapability === "function") {
                return this.addAgentCapability({
                    name,
                    title: action.title || name,
                    description,
                    inputSchema: action.inputSchema,
                    outputSchema: action.outputSchema,
                    effects: action.effects,
                    actionEffects: action.actionEffects,
                    handler: action.handler
                }) || "";
            }
            if (typeof this.addAgentAction === "function") {
                return this.addAgentAction({ name, description, handler: action.handler }) || "";
            }
        } catch (error) {
            console.warn(`Zotero agent capability ${name} registration failed`, errorMessage(error));
        }
        return "";
    }

    registerAgentActions() {
        const builders = [
            "agentCoreCapabilitySpecs",
            "agentLibraryCapabilitySpecs",
            "agentUiCapabilitySpecs",
            "agentPaperCapabilitySpecs",
            "agentItemCapabilitySpecs",
            "agentAttachmentsCapabilitySpecs",
            "agentRelatedCapabilitySpecs",
            "agentReadingCapabilitySpecs",
            "agentCitationsCapabilitySpecs",
            "agentExportCapabilitySpecs",
            "agentImportCapabilitySpecs",
            "agentLibrariesCapabilitySpecs",
            "agentSettingsCapabilitySpecs",
            "agentTranslationCapabilitySpecs",
            "agentWorkflowCapabilitySpecs"
        ];
        const specs = [];
        for (const builder of builders) {
            if (typeof this[builder] !== "function") continue;
            try {
                const list = this[builder]();
                if (Array.isArray(list)) specs.push(...list);
            } catch (error) {
                console.warn(`Zotero agent capability builder ${builder} failed`, errorMessage(error));
            }
        }
        this.agentCapabilityIds = specs.map((spec) => this.registerAgentCapability(spec)).filter(Boolean);
        if (!this.agentCapabilityIds.length) {
            console.info("Zotero 笔记：当前思源版本未提供智能体能力注册接口，已跳过 Agent Action。");
        }
        const getFromPool = (event) => {
            if (typeof event?.detail?.triggerFn !== "function") return;
            const items = this.library.items.slice(0, 200).map((item) => ({ key: item.key, title: itemTitle(item), authors: itemAuthors(item), year: itemYear(item) }));
            event.detail.triggerFn("total", this.library.items.length);
            event.detail.triggerFn("all", items);
        };
        const refresh = async (event) => {
            if (event?.detail?.type === "database") return this.refreshLibrary(false);
            const item = this.library.items[0];
            if (item) return this.refreshMetadata(item);
        };
        this.agentEventHandlers = { GetFromPool: getFromPool, Refresh: refresh };
        this.eventBus.on("GetFromPool", getFromPool);
        this.eventBus.on("Refresh", refresh);
    }

    async onLayoutReady() {
        await this.rebuildBindings();
        this.startWorkflowQueue();
        if (!this.settings.onboardingCompleted && typeof document !== "undefined") {
            setTimeout(() => this.openOnboarding(), 1200);
        }
        if (this.settings.autoImport) {
            this.refreshLibrary(false).catch((error) => {
                if (error.name !== "AbortError") this.renderStatus(errorMessage(error));
            });
        } else this.render();
    }

    async onDataChanged() {
        const revision = (this.dataChangeRevision || 0) + 1;
        this.dataChangeRevision = revision;
        const [settings, cache, bindings, writeKeys, attachmentLedger] = await Promise.all([
            this.loadData("settings.json"),
            this.loadData("library-cache.json"),
            this.loadData("bindings.json"),
            this.loadData("zotero-write-keys.json"),
            this.loadData("attachment-ledger.json")
        ]);
        if (revision !== this.dataChangeRevision) return;
        this.settings = this.normalizeSettings(settings);
        this.attachmentLedger = normalizeAttachmentLedger(attachmentLedger);
        this.bindings = { ...this.bindings, ...(bindings && typeof bindings === "object" ? bindings : {}) };
        this.writeKeys = writeKeys && typeof writeKeys === "object" ? writeKeys : {};
        this.library = cacheToLibrary(cache) || { serverID: "", collections: [], items: [], importedAt: 0 };
        if (!this.settingsSurfaceOpen && !this.settingsEditing) {
            this.settingsDraft = { ...this.settings };
            this.syncSettingsControls();
        }
        this.startAutoSync();
        this.stopWorkflowQueue();
        this.startWorkflowQueue();
        this.render();
    }

    onunload() {
        this.dataChangeRevision = (this.dataChangeRevision || 0) + 1;
        this.abortController.abort();
        this.stopAutoSync();
        this.stopWorkflowQueue();
        this.cancelTranslations();
        this.eventBus?.off?.("GetFromPool", this.agentEventHandlers?.GetFromPool);
        this.eventBus?.off?.("Refresh", this.agentEventHandlers?.Refresh);
        for (const [name, handler] of Object.entries(this.documentMenuHandlers || {})) this.eventBus?.off?.(name, handler);
        if (this.homepageOpenHandler) {
            this.eventBus?.off?.("loaded-protyle-dynamic", this.homepageOpenHandler);
            this.eventBus?.off?.("loaded-protyle-static", this.homepageOpenHandler);
        }
        if (typeof window !== "undefined") {
            if (this.citationContextHandler) window.removeEventListener("contextmenu", this.citationContextHandler, true);
            if (this.zoteroLinkClickHandler) window.removeEventListener("click", this.zoteroLinkClickHandler, true);
            if (this.toastDismissHandler) window.removeEventListener("pointerdown", this.toastDismissHandler, true);
        }
        this.dismissToast();
        this.zoteroLinkContext = null;
        this.closeCitationCard?.();
        this.citationUndo?.clear?.();
        this.citationContext = null;
        this.dockElement = null;
    }

    normalizeSettings(settings) {
        const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
        merged.notebook = typeof merged.notebook === "string" ? merged.notebook : "";
        merged.rootName = cleanText(merged.rootName) || DEFAULT_SETTINGS.rootName;
        merged.attachmentImportDir = normalizeAttachmentImportDir(merged.attachmentImportDir);
        merged.autoImport = !!merged.autoImport;
        merged.authorLimit = clampInteger(merged.authorLimit, 0, 99, DEFAULT_SETTINGS.authorLimit);
        merged.librarySyncInterval = clampInteger(merged.librarySyncInterval, 0, 1440, DEFAULT_SETTINGS.librarySyncInterval);
        merged.noteSyncInterval = clampInteger(merged.noteSyncInterval, 0, 1440, DEFAULT_SETTINGS.noteSyncInterval);
        merged.syncMode = merged.syncMode === "full" ? "full" : "incremental";
        const libraryNames = Array.isArray(merged.paperLibraries) ? merged.paperLibraries : String(merged.paperLibraries || "").split(",");
        merged.paperLibraries = [...new Set(libraryNames.map((name) => cleanText(name)).filter(Boolean))];
        if (!merged.paperLibraries.length) merged.paperLibraries = [...DEFAULT_SETTINGS.paperLibraries];
        merged.lastIntakeTime = cleanText(merged.lastIntakeTime);
        merged.defaultPaperLibrary = cleanText(merged.defaultPaperLibrary);
        if (!merged.paperLibraries.includes(merged.defaultPaperLibrary)) merged.defaultPaperLibrary = merged.paperLibraries[0];
        merged.workflowQueueEnabled = merged.workflowQueueEnabled !== false;
        merged.translationConcurrency = clampInteger(merged.translationConcurrency, 1, 8, DEFAULT_SETTINGS.translationConcurrency);
        merged.translationDualConcurrency = clampInteger(merged.translationDualConcurrency, 1, 128, DEFAULT_SETTINGS.translationDualConcurrency);
        const secretNames = Array.isArray(merged.translationSecretNames) ? merged.translationSecretNames : String(merged.translationSecretNames || "").split(",");
        merged.translationSecretNames = [...new Set(secretNames.map((name) => String(name).trim()).filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))];
        merged.translationBackend = merged.translationBackend === "server" ? "server" : "cli";
        merged.translationServerUrl = (cleanText(merged.translationServerUrl) || DEFAULT_SETTINGS.translationServerUrl).replace(/\/+$/, "");
        merged.translationServerEngine = cleanText(merged.translationServerEngine) || DEFAULT_SETTINGS.translationServerEngine;
        merged.translationServerService = cleanText(merged.translationServerService) || DEFAULT_SETTINGS.translationServerService;
        merged.translationServerModel = cleanText(merged.translationServerModel) || DEFAULT_SETTINGS.translationServerModel;
        const reasoningEffort = cleanText(merged.translationServerReasoningEffort).toLowerCase();
        merged.translationServerReasoningEffort = REASONING_EFFORTS.includes(reasoningEffort) ? reasoningEffort : "";
        merged.translationServerApiUrl = cleanText(merged.translationServerApiUrl) || DEFAULT_SETTINGS.translationServerApiUrl;
        const serverSecretName = cleanText(merged.translationServerSecretName);
        merged.translationServerSecretName = /^[A-Za-z_][A-Za-z0-9_]*$/.test(serverSecretName) ? serverSecretName : "";
        merged.noteTemplate = typeof merged.noteTemplate === "string" ? merged.noteTemplate : DEFAULT_SETTINGS.noteTemplate;
        merged.homeTemplate = typeof merged.homeTemplate === "string" && merged.homeTemplate.trim() ? merged.homeTemplate : DEFAULT_HOME_TEMPLATE;
        merged.readingSyncEnabled = merged.readingSyncEnabled !== false;
        merged.readingDonePercent = clampInteger(merged.readingDonePercent, 1, 100, DEFAULT_SETTINGS.readingDonePercent);
        merged.readingStartPercent = clampInteger(merged.readingStartPercent, 1, 100, DEFAULT_SETTINGS.readingStartPercent);
        if (merged.readingStartPercent > merged.readingDonePercent) merged.readingStartPercent = merged.readingDonePercent;
        merged.citationStyle = cleanText(merged.citationStyle) || DEFAULT_SETTINGS.citationStyle;
        merged.citationForm = CITATION_FORMS.includes(merged.citationForm) ? merged.citationForm : DEFAULT_SETTINGS.citationForm;
        merged.citationLinkBehavior = CITATION_LINK_BEHAVIORS.includes(merged.citationLinkBehavior) ? merged.citationLinkBehavior : DEFAULT_SETTINGS.citationLinkBehavior;
        merged.bibliographyHeading = typeof merged.bibliographyHeading === "string" ? merged.bibliographyHeading : DEFAULT_SETTINGS.bibliographyHeading;
        merged.defaultPaperTags = typeof merged.defaultPaperTags === "string" ? merged.defaultPaperTags : "";
        merged.citeKeyFormat = cleanText(merged.citeKeyFormat) || DEFAULT_SETTINGS.citeKeyFormat;
        merged.relatedMaxCandidates = clampInteger(merged.relatedMaxCandidates, 1, 50, DEFAULT_SETTINGS.relatedMaxCandidates);
        merged.relatedSimilarityThreshold = clampInteger(merged.relatedSimilarityThreshold, 1, 20, DEFAULT_SETTINGS.relatedSimilarityThreshold);
        merged.relatedWriteBack = !!merged.relatedWriteBack;
        merged.onboardingCompleted = !!merged.onboardingCompleted;
        return merged;
    }

    formatAuthors(authors, limit, etAl) {
        const list = Array.isArray(authors) ? authors.filter(Boolean) : [];
        if (limit > 0 && list.length > limit) {
            return `${list.slice(0, limit).join(", ")}, ${etAl || "et al."}`;
        }
        return list.join(", ");
    }

    t(key) {
        return this.i18n?.[key] || FALLBACK[key] || key;
    }

    bindingKey(itemKey, serverID = this.library.serverID) {
        return `${serverID || "unknown"}:${itemKey}`;
    }

    startAutoSync() {
        this.stopAutoSync();
        if (this.settings.librarySyncInterval > 0) {
            this.librarySyncTimer = setInterval(() => {
                this.refreshLibrary(false);
            }, this.settings.librarySyncInterval * 60 * 1000);
        }
        if (this.settings.noteSyncInterval > 0) {
            this.noteSyncTimer = setInterval(() => {
                this.enqueue(() => this.autoSyncNotes());
            }, this.settings.noteSyncInterval * 60 * 1000);
        }
    }

    stopAutoSync() {
        if (this.librarySyncTimer) {
            clearInterval(this.librarySyncTimer);
            this.librarySyncTimer = null;
        }
        if (this.noteSyncTimer) {
            clearInterval(this.noteSyncTimer);
            this.noteSyncTimer = null;
        }
    }

    async autoSyncNotes() {
        if (!this.library.serverID || this.refreshing) return { status: "skipped", reason: "not-ready", uploaded: 0, failed: 0 };
        try {
            await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
        } catch {
            return { status: "skipped", reason: "zotero-unreachable", uploaded: 0, failed: 0 };
        }
        const entries = Object.values(this.bindings).filter((binding) =>
            binding?.noteDocId
            && binding.serverID === this.library.serverID
            && !binding.stale
            && this.library.items.some((item) => item.key === binding.itemKey));
        let uploaded = 0;
        let failed = 0;
        for (const binding of entries) {
            try {
                const changed = await this.withOperationLock(binding.itemKey, async () => {
                    const item = this.library.items.find((candidate) => candidate.key === binding.itemKey);
                    const exported = String(await this.request("/api/lute/copyStdMarkdown", { id: binding.noteDocId }) || "");
                    const markdown = prepareNoteMarkdown(exported, { stripTitle: itemTitle(item) });
                    const hash = stableHash(markdown);
                    if (hash === binding.noteHash) return false;
                    const converted = await this.request("/api/lute/md2html", { markdown, mode: "" });
                    const sanitized = await this.sanitizeNoteHTML(converted?.html || "");
                    await this.syncNote(item, binding, sanitized.html);
                    binding.noteHash = hash;
                    await this.saveBinding(binding);
                    return true;
                });
                if (changed) uploaded++;
            } catch (error) {
                if (error.status === 412) continue;
                failed++;
            }
        }
        if (uploaded || failed) {
            showMessage(`${this.t("autoSyncDone")} · ${uploaded} ✓${failed ? ` · ${failed} ✗` : ""}`, 6000);
        }
        return { status: uploaded || failed ? "completed" : "unchanged", uploaded, failed };
    }

    async agentAutoSyncEntries() {
        const entries = [];
        let failed = 0;
        if (!this.library?.serverID) return { entries, failed };
        try {
            await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
        } catch {
            throw agentFailure("failed", "无法连接 Zotero，未生成回传预览", "请确认 Zotero 已启动并启用本地 API 后重试。");
        }
        for (const binding of Object.values(this.bindings || {})) {
            if (!binding?.noteDocId || binding.serverID !== this.library.serverID || binding.stale) continue;
            const item = (this.library.items || []).find((candidate) => candidate.key === binding.itemKey);
            if (!item) continue;
            try {
                const exported = String(await this.request("/api/lute/copyStdMarkdown", { id: binding.noteDocId }) || "");
                const markdown = prepareNoteMarkdown(exported, { stripTitle: itemTitle(item) });
                if (stableHash(markdown) === binding.noteHash) continue;
                entries.push({ item, binding });
            } catch (error) {
                if (error?.name === "AbortError") throw error;
                failed += 1;
            }
        }
        return { entries, failed };
    }

    async migrateBindings() {
        if (!this.settings.notebook) return;
        return this.withExclusiveLock(`${PLUGIN_NAME}:migrate`, async () => {
            let migrated = 0;
            let failed = 0;
            try {
                await this.rebuildBindings();
                const root = await this.ensureRoot();
                const rootHPath = await this.request("/api/filetree/getHPathByID", { id: root.id });
                for (const binding of Object.values(this.bindings)) {
                    if (!binding?.parentDocId) continue;
                    try {
                        const hpath = await this.request("/api/filetree/getHPathByID", { id: binding.parentDocId });
                        if (!hpath || isDirectChildOfRoot(hpath, rootHPath)) continue;
                        const segments = hpath.split("/").filter(Boolean);
                        const title = segments[segments.length - 1] || "";
                        if (!title) {
                            failed++;
                            continue;
                        }
                        const existing = await this.request("/api/filetree/getIDsByHPath", {
                            notebook: this.settings.notebook,
                            path: `${rootHPath}/${title}`
                        });
                        if (existing?.length && !existing.includes(binding.parentDocId)) {
                            await this.request("/api/filetree/renameDocByID", {
                                id: binding.parentDocId,
                                title: collisionTitle(title, binding.itemKey)
                            });
                        }
                        await this.request("/api/filetree/moveDocsByID", {
                            fromIDs: [binding.parentDocId],
                            toID: root.id
                        });
                        migrated++;
                    } catch {
                        failed++;
                    }
                }
            } catch (error) {
                if (error.name !== "AbortError") {
                    this.notify(`${this.t("migrationFailed")}: ${errorMessage(error)}`, FAILURE_MESSAGE_MS);
                }
                return;
            }
            if (migrated || failed) {
                showMessage(`${this.t("migrationDone")} · ${migrated} ✓${failed ? ` · ${failed} ✗` : ""}`, 6000);
            }
        });
    }

    async reloadBindingsFromStorage() {
        const bindings = await this.loadData("bindings.json");
        this.bindings = { ...this.bindings, ...(bindings && typeof bindings === "object" ? bindings : {}) };
        this.render();
    }

    withExclusiveLock(name, operation) {
        const run = () => {
            if (globalThis.navigator?.locks?.request) {
                return globalThis.navigator.locks.request(name, {
                    mode: "exclusive",
                    signal: this.abortController.signal
                }, operation);
            }
            return operation();
        };
        return this.withLocalLock(name, run);
    }

    withLocalLock(name, operation) {
        if (!this.localLocks) this.localLocks = new Map();
        const previous = this.localLocks.get(name) || Promise.resolve();
        const run = previous.then(() => operation(), () => operation());
        this.localLocks.set(name, run.then(() => undefined, () => undefined));
        return run;
    }

    withOperationLock(itemKey, operation) {
        return this.withExclusiveLock(`${PLUGIN_NAME}:item:${itemKey}`, operation);
    }

    withBindingsLock(operation) {
        return this.withExclusiveLock(`${PLUGIN_NAME}:bindings`, operation);
    }

    async request(url, data = {}, options = {}) {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
            signal: options.signal || this.abortController.signal
        });
        if (!response.ok) throw new Error(`SiYuan ${response.status}: ${await response.text()}`);
        const result = await response.json();
        if (result.code !== 0) throw new Error(result.msg || `SiYuan API ${url} failed`);
        return result.data;
    }

    async zoteroRequest(path, options = {}) {
        const headers = {
            Accept: "application/json",
            "Zotero-API-Version": "3",
            "Zotero-Allowed-Request": "true",
            ...(options.headers || {})
        };
        if ((options.serverID || this.library.serverID) && options.allowServerChange !== true) {
            headers["Zotero-Server-ID"] = options.serverID || this.library.serverID;
        }
        if (options.apiKey) headers["Zotero-API-Key"] = options.apiKey;
        if (options.body !== undefined && options.rawBody === undefined) headers["Content-Type"] = "application/json";
        const endpoint = /^https?:\/\//i.test(path) ? path : `${ZOTERO_API}${path}`;
        const response = await fetch(endpoint, {
            method: options.method || "GET",
            headers,
            body: options.rawBody !== undefined ? options.rawBody : options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: options.signal || this.abortController.signal
        });
        const serverID = response.headers.get("Zotero-Server-ID") || "";
        if (serverID && this.library.serverID && serverID !== this.library.serverID && options.allowServerChange !== true) {
            const error = new Error("Zotero database changed; refresh the library before continuing.");
            error.status = 412;
            throw error;
        }
        const text = await response.text();
        let data = null;
        if (text) {
            try { data = JSON.parse(text); }
            catch { data = text; }
        }
        if (!response.ok) {
            const error = new Error(cleanText(data?.message || data || response.statusText));
            error.status = response.status;
            error.data = data;
            throw error;
        }
        return { data, response, serverID };
    }

    async zoteroPage(path) {
        const result = await this.zoteroRequest(path, { allowServerChange: true });
        if (result.serverID) this.library.serverID = result.serverID;
        return result;
    }

    async fetchAll(path) {
        const rows = [];
        let start = 0;
        while (true) {
            const separator = path.includes("?") ? "&" : "?";
            const { data, response } = await this.zoteroPage(`${path}${separator}start=${start}&limit=${PAGE_SIZE}`);
            if (!Array.isArray(data)) throw new Error("Unexpected Zotero response.");
            rows.push(...data);
            const header = totalResultsHeader(response);
            const total = header === null || header === "" ? NaN : Number(header);
            if (data.length < PAGE_SIZE || (Number.isFinite(total) && total > 0 && rows.length >= total)) break;
            start += PAGE_SIZE;
        }
        return rows;
    }

    async fullLibrary(serverID) {
        const [collections, allItems] = await Promise.all([
            this.fetchAll(`${USER_PREFIX}/collections`),
            this.fetchAll(`${USER_PREFIX}/items`)
        ]);
        const itemObjects = {};
        allItems.forEach((item) => {
            if (item?.key) itemObjects[item.key] = item;
        });
        const collectionObjects = {};
        collections.forEach((collection) => {
            if (collection?.key) collectionObjects[collection.key] = collection;
        });
        return composeLibraryFromObjects(serverID, itemObjects, collectionObjects, 0);
    }

    async incrementalLibrary(serverID) {
        const [itemVersions, collectionVersions] = await Promise.all([
            this.zoteroPage(`${USER_PREFIX}/items?format=versions`),
            this.zoteroPage(`${USER_PREFIX}/collections?format=versions`)
        ]);
        const itemDiff = diffObjectVersions(this.library.itemObjects, itemVersions.data);
        const collectionDiff = diffObjectVersions(this.library.collectionObjects, collectionVersions.data);
        const itemObjects = { ...this.library.itemObjects };
        const collectionObjects = { ...this.library.collectionObjects };
        itemDiff.deleted.forEach((key) => { delete itemObjects[key]; });
        collectionDiff.deleted.forEach((key) => { delete collectionObjects[key]; });
        if (itemDiff.changed.length) {
            const changedItems = await this.fetchObjectsByKeys(`${USER_PREFIX}/items`, "itemKey", itemDiff.changed);
            changedItems.forEach((item) => { itemObjects[item.key] = item; });
        }
        if (collectionDiff.changed.length) {
            const changedCollections = await this.fetchObjectsByKeys(`${USER_PREFIX}/collections`, "collectionKey", collectionDiff.changed);
            changedCollections.forEach((collection) => { collectionObjects[collection.key] = collection; });
        }
        return composeLibraryFromObjects(serverID, itemObjects, collectionObjects, 0);
    }

    async fetchObjectsByKeys(path, param, keys) {
        const rows = [];
        for (let start = 0; start < keys.length; start += 50) {
            const chunk = keys.slice(start, start + 50);
            const result = await this.zoteroPage(`${path}?${param}=${chunk.join(",")}`);
            if (!Array.isArray(result.data)) throw new Error("Unexpected Zotero response.");
            rows.push(...result.data);
        }
        return rows;
    }

    async refreshLibrary(notify) {
        if (this.refreshing) return;
        this.refreshing = true;
        if (this.refreshButton) this.refreshButton.dataset.busy = "true";
        this.renderStatus(this.t("loading"), "loading");
        try {
            const probe = await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
            if (!probe.serverID) throw new Error("Zotero 10+ is required; Zotero-Server-ID is missing.");
            const canIncremental = this.settings.syncMode !== "full"
                && this.library.serverID
                && this.library.serverID === probe.serverID
                && this.library.itemObjects;
            const nextLibrary = canIncremental
                ? await this.incrementalLibrary(probe.serverID)
                : await this.fullLibrary(probe.serverID);
            const nextBindings = Object.fromEntries(Object.entries(this.bindings).map(([key, binding]) => [key, { ...binding }]));
            const knownKeys = new Set(nextLibrary.items.map((item) => item.key));
            Object.values(nextBindings).forEach((binding) => {
                if (binding.serverID === probe.serverID) binding.stale = !knownKeys.has(binding.itemKey);
            });
            const changed = libraryFingerprint(nextLibrary) !== libraryFingerprint(this.library)
                || stableStringify(nextBindings) !== stableStringify(this.bindings);
            nextLibrary.importedAt = changed
                ? Math.max(nextLibrary.importedAt, this.library.importedAt || 0)
                : this.library.importedAt;
            this.library = nextLibrary;
            // 附件索引必须在换库之后作废：刷新期间打开的统计面板会按旧库写一次缓存，
            // 只在开头清空的话，那份旧结果会一直留在 5 分钟 TTL 里。
            this.attachmentIndex = null;
            this.bindings = nextBindings;
            if (changed) {
                await this.withBindingsLock(async () => {
                    const stored = await this.loadData("bindings.json");
                    this.bindings = { ...this.bindings, ...(stored && typeof stored === "object" ? stored : {}) };
                    await Promise.all([
                        this.saveData("library-cache.json", {
                            serverID: this.library.serverID,
                            importedAt: this.library.importedAt,
                            itemObjects: this.library.itemObjects,
                            collectionObjects: this.library.collectionObjects
                        }),
                        this.saveData("bindings.json", this.bindings)
                    ]);
                });
            }
            this.render();
            this.flashStatus("success");
            if (this.library?.items?.length) this.syncReadingProgressForLibrary();
            if (notify) showMessage(`${this.t("importSuccess")}: ${this.library.items.length}`);
        } catch (error) {
            if (error.name !== "AbortError") {
                this.renderStatus(errorMessage(error), "error");
                if (notify) this.notify(`${this.t("connectionFailed")} ${errorMessage(error)}`, FAILURE_MESSAGE_MS);
            }
        } finally {
            this.refreshing = false;
            if (this.refreshButton) delete this.refreshButton.dataset.busy;
        }
    }

    settingsTabs() {
        return [
            { id: "basic", label: "基础", fields: [
                { key: "notebook", label: this.t("notebook"), type: "notebook", hint: this.t("notebookTip") },
                { key: "rootName", label: this.t("rootName"), type: "text", hint: this.t("rootNameTip") },
                { key: "attachmentImportDir", label: this.t("attachmentImportDir"), type: "text", hint: this.t("attachmentImportDirTip") },
                { key: "authorLimit", label: this.t("authorLimit"), type: "number", min: 0, max: 99, hint: this.t("authorLimitTip") },
                { key: "testConnection", label: this.t("testConnection"), type: "action" }
            ] },
            { id: "sync", label: "同步", fields: [
                { key: "autoImport", label: this.t("autoImport"), type: "checkbox", hint: this.t("autoImportTip") },
                { key: "syncMode", label: this.t("syncMode"), type: "select", options: [["incremental", this.t("syncIncremental")], ["full", this.t("syncFull")]] },
                { key: "librarySyncInterval", label: this.t("librarySyncInterval"), type: "number", min: 0, max: 1440 },
                { key: "noteSyncInterval", label: this.t("noteSyncInterval"), type: "number", min: 0, max: 1440 },
                { key: "workflowQueueEnabled", label: this.t("workflowQueueEnabled"), type: "checkbox", hint: this.t("workflowQueueEnabledTip") },
                { key: "readingSyncEnabled", label: this.t("readingSyncEnabled"), type: "checkbox", hint: this.t("readingSyncEnabledTip") },
                { key: "readingStartPercent", label: this.t("readingStartPercent"), type: "number", min: 1, max: 100, hint: this.t("readingStartPercentTip") },
                { key: "readingDonePercent", label: this.t("readingDonePercent"), type: "number", min: 1, max: 100, hint: this.t("readingDonePercentTip") }
            ] },
            { id: "writing", label: "写作", fields: [
                { key: "citationStyle", label: "引用样式", type: "select", options: CITATION_STYLES },
                { key: "citationForm", label: "正文引用形式", type: "select", options: [["numeric", "数字式 [1]"], ["author-date", "作者-年份 (Author, 2020)"], ["narrative", "叙述式 Author (2020)"]] },
                { key: "citationLinkBehavior", label: this.t("citationLinkBehavior"), type: "select", options: [["card", this.t("citationLinkBehaviorCard")], ["ctrl", this.t("citationLinkBehaviorCtrl")], ["always", this.t("citationLinkBehaviorAlways")]], hint: this.t("citationLinkBehaviorTip") },
                { key: "bibliographyHeading", label: "文末文献表标题", type: "select", options: [["auto", "自动（参考文献）"], ["none", "不生成标题"], ["参考文献", "参考文献"], ["References", "References"], ["Bibliography", "Bibliography"]], hint: "自动时使用当前界面语言的默认标题；也可以填写任意文字。" },
                { key: "citeKeyFormat", label: "引用键格式", type: "text", hint: "留空表示沿用 Zotero 条目 key；可用 {author} {year} {title} 生成引用键，用于文献数据库与 BibTeX / LaTeX / Typst 导出。" },
                { key: "defaultPaperTags", label: "论文文档默认标签", type: "text", hint: "多个标签用英文逗号分隔；保存后应用到全部论文文档，已有标签保留。" },
                { key: "noteTemplate", label: "笔记页模板", type: "textarea", hint: "只用于新建笔记页；已有笔记页内容不会被改写。可用占位符：{{title}} {{authors}} {{year}} {{journal}} {{DOI}} {{abstract}} {{noteLink}} {{homeLink}} {{itemKey}}，标签循环 {{range tags}}- {{.}}{{end}}，条件 {{if 字段}}…{{else}}…{{end}}；未知占位符会安全留空。" },
                { key: "homeTemplate", label: "论文首页模板", type: "textarea", rows: 10, hint: "首页打开时自动从 Zotero 刷新，只改写插件管理的首页区块，不影响笔记页。可用占位符：{{title}} {{authors}} {{year}} {{journal}} {{DOI}} {{abstract}} {{metadataTable}} {{tagList}} {{attachmentTable}} {{refreshButton}} {{editButton}} {{updatedAt}} {{noteLink}} {{itemKey}} {{readStatusText}} {{readProgressText}} {{readSummary}}；附件循环 {{range attachments}}…{{end}} 内可用 {{.title}} {{.filename}} {{.typeText}} {{.sizeText}} {{.pagesText}} {{.importedText}} {{.translatedText}} {{.importedPath}} {{.openLink}} {{.selectLink}} {{.siyuanLink}}；未知占位符会安全留空。" }
            ] },
            { id: "translation", label: "翻译", fields: [
                { key: "translationBackend", label: "翻译后端", type: "select", options: [["cli", "命令行 pdf2zh（回退）"], ["server", "Zotero PDF2zh Server（本机 8890）"]], hint: "服务模式调用本机已运行的 Zotero PDF2zh Server；命令行模式保持原来的 pdf2zh 可执行文件调用。" },
                { key: "translationServerUrl", label: "服务地址", type: "text", hint: "默认 http://127.0.0.1:8890；仅服务后端使用。" },
                { key: "translationServerEngine", label: "翻译引擎", type: "text", hint: "默认 pdf2zh_next；可用 pdf2zh / pdf2zh_next / wenyi。" },
                { key: "translationServerService", label: "翻译服务", type: "text", hint: "服务名，默认 minimax；配合下方模型与接口地址按请求传入，不改服务端配置。" },
                { key: "translationServerModel", label: "模型", type: "text", hint: "默认 DeepSeek-Flash（MiniMax 开放平台提供的三方模型，Base URL 仍为 https://api.minimax.cn/v1）。" },
                { key: "translationServerReasoningEffort", label: "推理强度", type: "select", options: [["", "不发送（默认）"], ["none", "none（关闭思考）"], ["low", "low"], ["medium", "medium"], ["high", "high"], ["xhigh", "xhigh"], ["max", "max"]], hint: "留空即不发送 reasoning_effort（默认，与 Zotero PDF2zh 官方插件一致）；只接受 none / low / medium / high / xhigh / max。" },
                { key: "translationServerApiUrl", label: "接口地址", type: "text", hint: "OpenAI 兼容接口地址，默认 https://api.minimax.cn/v1。" },
                { key: "translationServerSecretName", label: "翻译服务密钥名称", type: "text", hint: "只填思源密钥库里的变量名（默认 MINIMAX_API_KEY）；密钥值不会写进设置 JSON 或日志。" },
                { key: "pdf2zhPath", label: "pdf2zh 可执行文件", type: "text", hint: "仅命令行后端使用。" },
                { key: "translationSource", label: "翻译源语言", type: "text" },
                { key: "translationTarget", label: "翻译目标语言", type: "text", hint: "默认 zh；服务后端会自动映射为 zh-CN。" },
                { key: "translationConcurrency", label: "同时翻译篇数（1–8）", type: "number", min: 1, max: 8 },
                { key: "translationDualConcurrency", label: "每篇请求并发数（1–128）", type: "number", min: 1, max: 128 },
                { key: "translationSecretNames", label: "翻译密钥名称", type: "text", hint: "命令行后端使用：只保存变量名；密钥值从思源密钥库读取。" },
                { key: "openSecrets", label: "打开密钥和变量设置", type: "action" }
            ] },
            { id: "related", label: this.t("relatedTab"), fields: [
                { key: "relatedMaxCandidates", label: this.t("relatedMaxCandidates"), type: "number", min: 1, max: 50, hint: this.t("relatedMaxCandidatesTip") },
                { key: "relatedSimilarityThreshold", label: this.t("relatedSimilarityThreshold"), type: "number", min: 1, max: 20, hint: this.t("relatedSimilarityThresholdTip") },
                { key: "relatedWriteBack", label: this.t("relatedWriteBack"), type: "checkbox", hint: this.t("relatedWriteBackTip") }
            ] },
            { id: "advanced", label: "高级", fields: [
                { key: "bindingCheck", label: "检查失效绑定", type: "action", hint: "仅在点击后检查，不进行后台批量探测。" },
                { key: "environmentCheck", label: "环境自检", type: "action", hint: "检查 Zotero 连接、pdf2zh 可执行文件与密钥名称配置。" },
                { key: "replayOnboarding", label: "重新播放使用引导", type: "action" }
            ] }
        ];
    }

    initSetting() {
        this.settingsDraft = { ...this.settings };
        this.activeSettingsTab = "basic";
        this.settingControls = {};
        this.setting = new Setting({
            width: "min(820px, calc(100vw - 32px))",
            height: "min(700px, calc(100dvh - 64px))",
            confirmCallback: () => this.saveSettingsDraft(),
            destroyCallback: () => { this.settingsSurfaceOpen = false; }
        });
        this.setting.addItem({
            title: "Zotero 笔记设置",
            direction: "column",
            createActionElement: () => this.buildSettingsSurface()
        });
    }

    buildSettingsSurface() {
        this.settingsSurfaceOpen = true;
        const root = element("div", "siyuan-plugin-zotero-notes__settings");
        root.dataset.activeTab = this.activeSettingsTab;
        const tabs = element("div", "siyuan-plugin-zotero-notes__settings-tabs");
        tabs.setAttribute("role", "tablist");
        tabs.setAttribute("aria-label", "Zotero 笔记设置");
        const body = element("div", "siyuan-plugin-zotero-notes__settings-body");
        for (const tab of this.settingsTabs()) {
            const button = element("button", "siyuan-plugin-zotero-notes__settings-tab", tab.label);
            button.type = "button";
            button.dataset.tab = tab.id;
            button.setAttribute("role", "tab");
            button.addEventListener("click", () => this.selectSettingsTab(tab.id));
            tabs.append(button);
            const panel = element("section", "siyuan-plugin-zotero-notes__settings-panel");
            panel.dataset.panel = tab.id;
            panel.setAttribute("role", "tabpanel");
            for (const field of tab.fields) panel.append(this.createSettingsField(field));
            body.append(panel);
        }
        root.append(tabs, body);
        this.settingsRoot = root;
        this.selectSettingsTab(this.activeSettingsTab);
        return root;
    }

    createSettingsField(field) {
        const wrapper = element("label", field.type === "textarea"
            ? "siyuan-plugin-zotero-notes__settings-field siyuan-plugin-zotero-notes__settings-field--wide"
            : "siyuan-plugin-zotero-notes__settings-field");
        const text = element("span", "siyuan-plugin-zotero-notes__settings-label", field.label);
        wrapper.append(text);
        if (field.type === "action") {
            const button = element("button", "b3-button b3-button--outline", field.label);
            button.type = "button";
            if (field.key === "testConnection") button.addEventListener("click", () => this.checkZoteroConnection().catch((error) => this.notify(errorMessage(error), FAILURE_MESSAGE_MS)));
            if (field.key === "openSecrets") button.addEventListener("click", () => this.openSecretsVariables());
            if (field.key === "bindingCheck") button.addEventListener("click", () => this.openBindingIssueDialog());
            if (field.key === "environmentCheck") button.addEventListener("click", () => this.openEnvironmentCheck().catch((error) => this.notify(errorMessage(error), FAILURE_MESSAGE_MS)));
            if (field.key === "replayOnboarding") button.addEventListener("click", () => this.openOnboarding());
            wrapper.append(button);
        } else {
            let control;
            if (field.type === "select" || field.type === "notebook") {
                control = document.createElement("select");
                control.className = "b3-select";
                if (field.type === "notebook") this.loadNotebooks(control).catch((error) => showMessage(errorMessage(error)));
                else for (const [value, label] of field.options) control.append(new Option(label, value));
            } else if (field.type === "textarea") {
                control = document.createElement("textarea");
                control.className = "b3-text-field";
                control.rows = field.rows || 7;
            } else {
                control = document.createElement("input");
                control.type = field.type === "checkbox" ? "checkbox" : field.type === "number" ? "number" : "text";
                // 复选框用宿主原生开关样式；.b3-text-field 会被主题重置外观，勾选状态在界面上看不出来。
                control.className = field.type === "checkbox" ? "b3-switch" : "b3-text-field";
                if (field.type === "checkbox") control.setAttribute("aria-label", field.label);
                if (field.min !== undefined) control.min = String(field.min);
                if (field.max !== undefined) control.max = String(field.max);
            }
            control.dataset.key = field.key;
            const value = this.settingsDraft[field.key];
            if (field.type === "checkbox") control.checked = !!value;
            else control.value = field.key === "translationSecretNames" ? (value || []).join(", ") : value ?? "";
            control.addEventListener("focus", () => { this.settingsEditing = true; });
            control.addEventListener("blur", () => { this.settingsEditing = false; });
            const update = () => {
                this.settingsDraft[field.key] = field.type === "checkbox" ? control.checked : control.value;
            };
            control.addEventListener("input", update);
            control.addEventListener("change", update);
            wrapper.append(control);
            this.settingControls[field.key] = control;
        }
        if (field.hint) {
            const hint = element("small", "siyuan-plugin-zotero-notes__settings-hint");
            this.appendHintWithPlaceholders(hint, field.hint);
            wrapper.append(hint);
        }
        return wrapper;
    }

    appendHintWithPlaceholders(container, text) {
        const parts = String(text || "").split(/(\{\{[^{}]*\}\})/g).filter(Boolean);
        for (const part of parts) {
            const placeholder = /^\{\{[^{}]*\}\}$/.test(part);
            container.append(element("span", placeholder ? "siyuan-plugin-zotero-notes__placeholder" : "", part));
        }
        return container;
    }

    selectSettingsTab(tabId) {
        this.activeSettingsTab = tabId;
        if (!this.settingsRoot) return;
        this.settingsRoot.dataset.activeTab = tabId;
        for (const button of this.settingsRoot.querySelectorAll("[data-tab]")) {
            const active = button.dataset.tab === tabId;
            button.dataset.active = String(active);
            button.setAttribute("aria-selected", String(active));
            button.tabIndex = active ? 0 : -1;
        }
        for (const panel of this.settingsRoot.querySelectorAll("[data-panel]")) {
            const active = panel.dataset.panel === tabId;
            panel.dataset.active = String(active);
            panel.hidden = !active;
            panel.setAttribute("aria-hidden", String(!active));
        }
    }

    syncSettingsControls() {
        if (!this.settingControls) return;
        for (const [key, control] of Object.entries(this.settingControls)) {
            const value = this.settings[key];
            if (control.type === "checkbox") control.checked = !!value;
            else control.value = key === "translationSecretNames" ? (value || []).join(", ") : value ?? "";
        }
    }

    async saveSettingsDraft() {
        const previous = { notebook: this.settings.notebook, rootName: this.settings.rootName, defaultPaperTags: this.settings.defaultPaperTags };
        this.settings = this.normalizeSettings({ ...this.settings, ...this.settingsDraft });
        this.settingsDraft = { ...this.settings };
        await this.saveData("settings.json", this.settings);
        this.syncSettingsControls();
        this.startAutoSync();
        this.stopWorkflowQueue();
        this.startWorkflowQueue();
        if (previous.notebook !== this.settings.notebook || previous.rootName !== this.settings.rootName) {
            this.enqueue(() => this.migrateBindings());
        }
        if (previous.defaultPaperTags !== this.settings.defaultPaperTags) {
            this.enqueue(() => this.applyDefaultPaperTagsToAll().then((result) => {
                showMessage(result.errors.length ? `部分标签应用失败：${result.errors.slice(0, 2).join("；")}` : `已为 ${result.applied} 篇论文文档应用默认标签`, 5000);
            }));
        }
    }

    openSecretsVariables() {
        try {
            const target = openSiYuanSetting(this.app)?.element.querySelector('.config__side [data-name="secretsVariables"]');
            if (!target) throw new Error("missing secrets tab");
            target.click();
        } catch {
            showMessage("请在思源设置中选择「密钥和变量」，然后在此处只填写变量名称。", 6000);
        }
    }

    async inspectBindingIssues() {
        const issues = [];
        for (const binding of Object.values(this.bindings)) {
            const item = this.library.items.find((candidate) => candidate.key === binding.itemKey);
            if (!item) continue;
            const inspection = await this.inspectBindingDocuments(binding, item);
            if (!inspection.boundParentExists || !inspection.boundNoteExists) issues.push({ item, binding, inspection, itemKey: item.key });
        }
        return issues;
    }

    async openBindingIssueDialog() {
        const issues = await this.inspectBindingIssues();
        const dialog = new Dialog({
            title: "失效绑定检查",
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body" data-binding-issues></div>`,
            width: "min(640px, calc(100vw - 24px))"
        });
        this.prepareDialog(dialog);
        const list = dialog.element.querySelector("[data-binding-issues]");
        if (!issues.length) {
            list.append(element("p", "siyuan-plugin-zotero-notes__empty", "未发现缺失的论文页或 Note。"));
            return;
        }
        for (const issue of issues) {
            const row = element("div", "siyuan-plugin-zotero-notes__binding-issue");
            row.append(element("strong", "", itemTitle(issue.item)));
            const button = element("button", "b3-button b3-button--outline", "恢复");
            button.addEventListener("click", () => {
                dialog.destroy();
                this.openBindingRecovery(issue.item, issue.binding, issue.inspection);
            });
            row.append(button);
            list.append(row);
        }
    }

    async loadNotebooks(select) {
        const data = await this.request("/api/notebook/lsNotebooks");
        const notebooks = (data?.notebooks || []).filter((notebook) => !notebook.closed);
        select.replaceChildren();
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "—";
        select.append(placeholder);
        notebooks.forEach((notebook) => {
            const option = document.createElement("option");
            option.value = notebook.id;
            option.textContent = notebook.name;
            select.append(option);
        });
        select.value = this.settings.notebook;
    }

    // ---- 阅读统计（口径必须能在真实文库上核对；读记只写插件私有存储） ----

    async recordActivity(type, at = Date.now()) {
        if (!ACTIVITY_TYPES.includes(type)) return false;
        this.activityLog = pruneActivityLog([...(this.activityLog || []), { type, at }], Date.now());
        // 行为读记是尽力而为：写不进去也不能影响主流程。
        try {
            await this.saveData("activity-log.json", this.activityLog);
        } catch (error) {
            console.warn("Zotero activity log failed", errorMessage(error));
        }
        return true;
    }

    // 只取总数时用 limit=1 + Total-Results 响应头，避免把整页数据拉回来。
    // known 表示响应头是否可信；缺响应头时 total 只能当「未知」处理，不能当成 0。
    async zoteroTotal(path) {
        const separator = path.includes("?") ? "&" : "?";
        const { data, response } = await this.zoteroPage(`${path}${separator}start=0&limit=1`);
        const header = totalResultsHeader(response);
        const total = header === null || header === "" ? NaN : Number(header);
        return { total, known: Number.isFinite(total), pageLength: Array.isArray(data) ? data.length : 0 };
    }

    async zoteroCount(path) {
        const { total, known, pageLength } = await this.zoteroTotal(path);
        return known ? total : pageLength;
    }

    // 首页拿到 Total-Results 后，其余分页并行取回；总数未知时退回串行，行为与 fetchAll 一致。
    async fetchAllParallel(path, options = {}) {
        const pageSize = options.pageSize || PAGE_SIZE;
        const separator = path.includes("?") ? "&" : "?";
        const first = await this.zoteroPage(`${path}${separator}start=0&limit=${pageSize}`);
        if (!Array.isArray(first.data)) throw new Error("Unexpected Zotero response.");
        const rows = [...first.data];
        const header = totalResultsHeader(first.response);
        const total = header === null || header === "" ? NaN : Number(header);
        if (!Number.isFinite(total) || total <= rows.length) {
            if (first.data.length < pageSize) return rows;
            const rest = await this.fetchAll(path);
            return [...rows, ...rest.slice(rows.length)];
        }
        const starts = [];
        for (let start = pageSize; start < total; start += pageSize) starts.push(start);
        const pages = await Promise.all(starts.map((start) => this.zoteroPage(`${path}${separator}start=${start}&limit=${pageSize}`)));
        pages.forEach((page) => { if (Array.isArray(page.data)) rows.push(...page.data); });
        return rows;
    }

    // 「含 PDF 附件的条目」要把附件扫一遍，结果按 TTL 缓存，避免每次打开统计面板都重拉。
    async pdfAttachmentParents(options = {}) {
        const ttl = options.ttl === undefined ? 5 * 60 * 1000 : options.ttl;
        const cached = this.attachmentIndex;
        if (!options.force && cached && Date.now() - cached.at < ttl) return cached.pdfParents;
        // 优先用文库缓存离线算：实测拉全部附件要 17–19 秒，而缓存里本来就有这些附件。
        // 但「缓存里有附件」不等于「缓存里的附件是全的」，所以先和 Zotero 的附件总数对一次账，
        // 对不上（或响应头缺失、Zotero 不可达）就回落分页，宁可慢也不给一个静默偏小的数字。
        const offline = pdfParentsFromItemObjects(this.library?.itemObjects);
        if (offline && await this.attachmentCountMatches(options.verify)) {
            this.attachmentIndex = { at: Date.now(), pdfParents: offline };
            return offline;
        }
        const attachments = await this.fetchAllParallel(`${USER_PREFIX}/items?itemType=attachment`);
        const pdfParents = new Set();
        (Array.isArray(attachments) ? attachments : []).forEach((attachment) => {
            const data = attachment.data || {};
            if (isPdfAttachment(data) && data.parentItem) pdfParents.add(data.parentItem);
        });
        this.attachmentIndex = { at: Date.now(), pdfParents };
        return pdfParents;
    }

    // 离线结果能不能采信：缓存里枚举到的附件条数必须等于 Zotero 报告的附件总数。
    async attachmentCountMatches(verify) {
        if (verify === false) return true;
        const enumerated = attachmentCountFromItemObjects(this.library?.itemObjects);
        if (enumerated === null) return false;
        try {
            const { total, known } = await this.zoteroTotal(`${USER_PREFIX}/items?itemType=attachment`);
            return known && total === enumerated;
        } catch {
            return false;
        }
    }

    async collectStatistics() {
        const items = this.library.items || [];
        const status = summarizeReadStatus(items, (key) => this.readStateFor(key).status);
        const bindings = Object.values(this.bindings || {});
        const boundPapers = bindings.filter((binding) => binding.parentDocId).length;
        const rootName = cleanText(this.settings.rootName) || "Zotero";
        const notebook = cleanText(this.settings.notebook);
        const docs = notebook
            ? await this.request("/api/query/sql", {
                stmt: `SELECT hpath FROM blocks WHERE type = 'd' AND box = '${sqlQuote(notebook)}' AND hpath LIKE '/${sqlQuote(rootName)}/%'`
            })
            : [];
        const paperDocs = (Array.isArray(docs) ? docs : []).filter((row) => String(row.hpath || "").split("/").filter(Boolean).length === 2).length;
        const pdfParents = await this.pdfAttachmentParents();
        const annotationCount = await this.zoteroCount(`${USER_PREFIX}/items?itemType=annotation`);
        const citationRows = await this.request("/api/query/sql", {
            stmt: "SELECT markdown FROM blocks WHERE markdown LIKE '%zotero://select/library/items/%'"
        });
        // 只统计指向文库条目的引用链接：标注区里的「选中」链接指向的是附件 key，不能算被引文献。
        const itemKeys = new Set(items.map((item) => item.key));
        const heat = Object.fromEntries(Object.entries(countCitationKeys((Array.isArray(citationRows) ? citationRows : []).map((row) => row.markdown)))
            .filter(([key]) => itemKeys.has(key)));
        const citations = Object.entries(heat)
            .map(([key, count]) => ({ key, count, title: itemTitle(items.find((candidate) => candidate.key === key)) || key }))
            .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
            .slice(0, 10);
        const activity = summarizeActivity(this.activityLog || [], Date.now(), ACTIVITY_WINDOW_DAYS);
        return {
            generatedAt: Date.now(),
            totals: {
                items: items.length,
                boundPapers,
                paperDocs,
                pdfItems: pdfParents.size,
                annotations: annotationCount,
                citedItems: Object.keys(heat).length,
                citationLinks: Object.values(heat).reduce((sum, value) => sum + value, 0)
            },
            status,
            activity,
            citations
        };
    }

    statisticsRows(stats) {
        const totals = stats?.totals || {};
        const status = stats?.status || {};
        const counts = stats?.activity?.counts || {};
        const rows = [
            ["总量", this.t("statsLibraryItems"), totals.items || 0],
            ["总量", this.t("statsBoundNotes"), totals.boundPapers || 0],
            ["总量", this.t("statsPaperDocs"), totals.paperDocs || 0],
            ["总量", this.t("statsPdfItems"), totals.pdfItems || 0],
            ["总量", this.t("statsAnnotations"), totals.annotations || 0],
            ["总量", this.t("statsCitedItems"), totals.citedItems || 0],
            ["总量", this.t("statsCitationLinks"), totals.citationLinks || 0],
            ["状态分布", this.t("readStatusUnread"), status.unread || 0],
            ["状态分布", this.t("readStatusReading"), status.reading || 0],
            ["状态分布", this.t("readStatusRead"), status.read || 0],
            ["状态分布", this.t("readStatusShelved"), status.shelved || 0],
            ["状态分布", this.t("readStatusUnset"), status.unset || 0]
        ];
        const windowLabel = `${this.t("statsRecentActivity")}（${stats?.activity?.windowDays || ACTIVITY_WINDOW_DAYS}）`;
        ACTIVITY_TYPES.forEach((type) => rows.push([windowLabel, this.t(ACTIVITY_LABEL_KEYS[type]), counts[type] || 0]));
        (stats?.citations || []).forEach((entry) => rows.push(["引用热度", `${entry.title} (${entry.key})`, entry.count]));
        return rows;
    }

    statisticsHTML(stats) {
        const totals = stats?.totals || {};
        const status = stats?.status || {};
        const counts = stats?.activity?.counts || {};
        const windowDays = stats?.activity?.windowDays || ACTIVITY_WINDOW_DAYS;
        const bar = (label, value, max) => {
            const width = max > 0 ? Math.round((value / max) * 100) : 0;
            return `<div class="siyuan-plugin-zotero-notes__stats-row">
                <span class="siyuan-plugin-zotero-notes__stats-label">${escapeHTML(label)}</span>
                <span class="siyuan-plugin-zotero-notes__stats-bar"><span class="siyuan-plugin-zotero-notes__stats-bar-fill" style="width:${width}%"></span></span>
                <span class="siyuan-plugin-zotero-notes__stats-value">${value}</span>
            </div>`;
        };
        const fact = (label, value) => `<div class="siyuan-plugin-zotero-notes__stats-fact"><span>${escapeHTML(label)}</span><b>${value}</b></div>`;
        const statusMax = Math.max(status.total || 0, 1);
        const activityMax = Math.max(...ACTIVITY_TYPES.map((type) => counts[type] || 0), 1);
        const citationMax = Math.max(...(stats?.citations || []).map((entry) => entry.count), 1);
        const citations = (stats?.citations || []).length
            ? stats.citations.map((entry) => bar(`${entry.title} (${entry.key})`, entry.count, citationMax)).join("")
            : `<div class="siyuan-plugin-zotero-notes__stats-empty">${escapeHTML(this.t("statsNoCitations"))}</div>`;
        return `<div class="siyuan-plugin-zotero-notes__stats-section">
                <h4>${escapeHTML(this.t("statsTotals"))}</h4>
                <div class="siyuan-plugin-zotero-notes__stats-facts">
                    ${fact(this.t("statsLibraryItems"), totals.items || 0)}
                    ${fact(this.t("statsBoundNotes"), totals.boundPapers || 0)}
                    ${fact(this.t("statsPaperDocs"), totals.paperDocs || 0)}
                    ${fact(this.t("statsPdfItems"), totals.pdfItems || 0)}
                    ${fact(this.t("statsAnnotations"), totals.annotations || 0)}
                    ${fact(this.t("statsCitedItems"), totals.citedItems || 0)}
                    ${fact(this.t("statsCitationLinks"), totals.citationLinks || 0)}
                </div>
            </div>
            <div class="siyuan-plugin-zotero-notes__stats-section">
                <h4>${escapeHTML(this.t("statsStatusDistribution"))}</h4>
                ${bar(this.t("readStatusUnread"), status.unread || 0, statusMax)}
                ${bar(this.t("readStatusReading"), status.reading || 0, statusMax)}
                ${bar(this.t("readStatusRead"), status.read || 0, statusMax)}
                ${bar(this.t("readStatusShelved"), status.shelved || 0, statusMax)}
                ${bar(this.t("readStatusUnset"), status.unset || 0, statusMax)}
            </div>
            <div class="siyuan-plugin-zotero-notes__stats-section">
                <h4>${escapeHTML(`${this.t("statsRecentActivity")}（${windowDays}）`)}</h4>
                ${ACTIVITY_TYPES.map((type) => bar(this.t(ACTIVITY_LABEL_KEYS[type]), counts[type] || 0, activityMax)).join("")}
                <div class="siyuan-plugin-zotero-notes__stats-note">${escapeHTML(this.t("statsActivityNote"))}</div>
            </div>
            <div class="siyuan-plugin-zotero-notes__stats-section">
                <h4>${escapeHTML(this.t("statsCitationHeat"))}</h4>
                ${citations}
            </div>
            <div class="siyuan-plugin-zotero-notes__stats-section">
                <h4>${escapeHTML(this.t("statsCrossCheck"))}</h4>
                <div class="siyuan-plugin-zotero-notes__stats-note">${escapeHTML(this.t("statsCrossCheckTip"))}</div>
                <div class="siyuan-plugin-zotero-notes__stats-note" data-stats-export-path></div>
            </div>`;
    }

    async exportStatisticsCsv(stats) {
        const csv = `\uFEFF${buildStatisticsCsv(this.statisticsRows(stats))}`;
        const path = statisticsExportPath(Date.now());
        const name = path.split("/").pop();
        const body = new FormData();
        body.append("path", path);
        body.append("isDir", "false");
        body.append("modTime", String(Math.floor(Date.now() / 1000)));
        body.append("file", new Blob([csv], { type: "text/csv;charset=utf-8" }), name);
        const response = await fetch("/api/file/putFile", { method: "POST", body, signal: this.abortController.signal });
        const result = await response.json();
        if (!response.ok || result.code !== 0) throw new Error(result.msg || "Unable to export statistics.");
        return { path, rows: this.statisticsRows(stats).length };
    }

    openStatisticsDialog() {
        const dialog = new Dialog({
            title: this.t("readingStatistics"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__stats">
                    <div class="siyuan-plugin-zotero-notes__stats-body" data-stats-body>${escapeHTML(this.t("loading"))}</div>
                </div>
                <div class="b3-dialog__action">
                    <button class="b3-button b3-button--cancel"></button>
                    <div class="fn__space"></div>
                    <button class="b3-button b3-button--outline" data-stats-export disabled></button>
                </div>`,
            width: "720px",
            height: "560px"
        });
        this.prepareDialog(dialog);
        const body = dialog.element.querySelector("[data-stats-body]");
        const cancel = dialog.element.querySelector(".b3-button--cancel");
        const exportButton = dialog.element.querySelector("[data-stats-export]");
        if (cancel) {
            cancel.textContent = this.t("cancel");
            cancel.addEventListener("click", () => dialog.destroy());
        }
        if (exportButton) exportButton.textContent = this.t("statsExportCsv");
        this.enqueue(async () => {
            const stats = await this.collectStatistics();
            if (body) body.innerHTML = this.statisticsHTML(stats);
            if (exportButton) {
                exportButton.disabled = false;
                exportButton.addEventListener("click", () => {
                    this.enqueue(async () => {
                        const result = await this.exportStatisticsCsv(stats);
                        const note = dialog.element.querySelector("[data-stats-export-path]");
                        if (note) note.textContent = `${this.t("statsExported")}：${result.path}`;
                        showMessage(`${this.t("statsExported")}：${result.path}`, 8000);
                        return result;
                    }).catch((error) => this.reportFailure(error));
                });
            }
            return stats;
        }).catch((error) => {
            if (body) body.textContent = `${this.t("operationFailed")}：${errorMessage(error)}`;
            this.reportFailure(error);
        });
        return dialog;
    }

    // ---- 文献网络与相关文献 ----

    manualRelationKeys(itemKey) {
        return (this.relatedManual || {})[this.bindingKey(itemKey)] || [];
    }

    async saveManualRelations(map) {
        this.relatedManual = normalizeManualRelations(map);
        await this.saveData("related-manual.json", this.relatedManual);
        return this.relatedManual;
    }

    async addManualRelation(itemKey, targetKey) {
        if (!itemKey || !targetKey || itemKey === targetKey) return { status: "aborted" };
        const key = this.bindingKey(itemKey);
        const next = { ...(this.relatedManual || {}) };
        next[key] = [...new Set([...(next[key] || []), targetKey])];
        await this.saveManualRelations(next);
        return { status: "saved", itemKey, targetKey };
    }

    async removeManualRelation(itemKey, targetKey) {
        const key = this.bindingKey(itemKey);
        const reverseKey = this.bindingKey(targetKey);
        const next = { ...(this.relatedManual || {}) };
        next[key] = (next[key] || []).filter((candidate) => candidate !== targetKey);
        if (!next[key].length) delete next[key];
        next[reverseKey] = (next[reverseKey] || []).filter((candidate) => candidate !== itemKey);
        if (!next[reverseKey].length) delete next[reverseKey];
        await this.saveManualRelations(next);
        return { status: "removed", itemKey, targetKey };
    }

    // 引用关系：同一篇文档里与本条目一起被引用的其他文献，按共现文档数计分。
    async citationCooccurrence(itemKey) {
        const rows = await this.request("/api/query/sql", {
            stmt: "SELECT root_id, markdown FROM blocks WHERE markdown LIKE '%zotero://select/library/items/%'"
        });
        const byDoc = new Map();
        (Array.isArray(rows) ? rows : []).forEach((row) => {
            const keys = Object.keys(countCitationKeys([row.markdown]));
            if (!keys.length) return;
            const doc = row.root_id || "";
            if (!byDoc.has(doc)) byDoc.set(doc, new Set());
            keys.forEach((key) => byDoc.get(doc).add(key));
        });
        const counts = new Map();
        byDoc.forEach((keys) => {
            if (!keys.has(itemKey)) return;
            keys.forEach((key) => {
                if (key !== itemKey) counts.set(key, (counts.get(key) || 0) + 1);
            });
        });
        return counts;
    }

    async relatedCandidates(item, options = {}) {
        if (!item?.key) return [];
        const items = this.library.items || [];
        const known = new Set(items.map((candidate) => candidate.key));
        const cooccurrence = await this.citationCooccurrence(item.key);
        const groups = [
            { candidates: relationKeysFromUris(item.data?.relations?.["dc:relation"]).map((key) => ({ key, types: ["zotero-related"], score: 100 })) },
            { candidates: this.manualRelationKeys(item.key).map((key) => ({ key, types: ["manual"], score: 100 })) },
            { candidates: [...cooccurrence.entries()].map(([key, count]) => ({ key, types: ["citation"], score: count })) },
            { candidates: buildSimilarityCandidates(item, items, this.settings.relatedSimilarityThreshold) }
        ];
        const merged = mergeRelationCandidates(groups)
            .filter((candidate) => known.has(candidate.key))
            .map((candidate) => ({ ...candidate, item: items.find((row) => row.key === candidate.key) }));
        return sortAndLimitCandidates(merged, options.limit ?? this.settings.relatedMaxCandidates);
    }

    relatedLine(candidate) {
        const item = candidate.item;
        const types = (candidate.types || []).map((type) => this.t(RELATION_LABEL_KEYS[type])).join("、");
        const details = [];
        if (candidate.shared?.authors?.length) details.push(`${this.t("relationAuthors")}：${candidate.shared.authors.join("、")}`);
        if (candidate.shared?.tags?.length) details.push(`${this.t("relationTags")}：${candidate.shared.tags.join("、")}`);
        if (candidate.shared?.collections?.length) details.push(`${this.t("relationCollections")}：${candidate.shared.collections.length}`);
        return `- [${itemTitle(item)}](zotero://select/library/items/${item.key}) — ${types}${details.length ? `（${details.join("；")}）` : ""}`;
    }

    // 受管区：只改带 custom-zotero-related 属性的那一块，用户手写内容不动。
    async ensureRelatedSection(docId, item) {
        if (!docId || !item?.key) return { status: "aborted" };
        const candidates = await this.relatedCandidates(item);
        const lines = candidates.length ? candidates.map((candidate) => this.relatedLine(candidate)) : [`- ${this.t("relatedEmpty")}`];
        const markdown = `{{{row\n## ${this.t("relatedTitle")}\n\n${lines.join("\n")}\n}}}`;
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_RELATED}' AND b.root_id = '${sqlQuote(docId)}' LIMIT 1`
        });
        let blockId = rows?.[0]?.block_id;
        if (blockId) {
            await this.request("/api/block/updateBlock", { dataType: "markdown", data: markdown, id: blockId });
        } else {
            const inserted = await this.request("/api/block/appendBlock", { dataType: "markdown", data: markdown, parentID: docId });
            blockId = inserted?.flatMap((result) => result.doOperations || []).find((operation) => operation.action === "insert")?.id;
        }
        if (!blockId) throw new Error("Unable to locate related section");
        await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_RELATED]: "true" } });
        return { status: "written", blockId, count: candidates.length };
    }

    async refreshRelated(item) {
        const binding = this.bindings?.[this.bindingKey(item?.key)];
        if (!binding?.parentDocId) return { status: "aborted" };
        const results = [await this.ensureRelatedSection(binding.parentDocId, item)];
        if (binding.noteDocId) results.push(await this.ensureRelatedSection(binding.noteDocId, item));
        const outcome = { status: "refreshed", results };
        if (this.settings.relatedWriteBack) outcome.writeBack = await this.writeBackRelatedItems([item]);
        return outcome;
    }

    // 互链：带内容哈希的「关联」块；块被手改过就报告冲突，不覆盖。
    async upsertRelationLink(docId, targetItem) {
        if (!docId || !targetItem?.key) return { status: "aborted" };
        const targetBinding = this.bindings?.[this.bindingKey(targetItem.key)];
        if (!targetBinding?.parentDocId) return { status: "unbound", target: targetItem.key };
        const markdown = `- ${this.t("relationLink")}：[${itemTitle(targetItem)}](siyuan://blocks/${targetBinding.parentDocId})`;
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT a.block_id, a.value FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_RELATED_LINK}' AND b.root_id = '${sqlQuote(docId)}'`
        });
        const parse = (value) => {
            try { return JSON.parse(value || "{}"); } catch { return {}; }
        };
        const existing = (Array.isArray(rows) ? rows : []).map((row) => ({ id: row.block_id, meta: parse(row.value) })).find((row) => row.meta?.target === targetItem.key);
        let blockId = existing?.id || "";
        let status = "created";
        if (blockId) {
            const current = await this.request("/api/block/getBlockKramdown", { id: blockId });
            if (existing.meta?.hash && existing.meta.hash !== stableHash(String(current?.kramdown || ""))) {
                return { status: "conflict", blockId, target: targetItem.key };
            }
            await this.request("/api/block/updateBlock", { dataType: "markdown", data: markdown, id: blockId });
            status = "updated";
        } else {
            const inserted = await this.request("/api/block/appendBlock", { dataType: "markdown", data: markdown, parentID: docId });
            blockId = inserted?.flatMap((result) => result.doOperations || []).find((operation) => operation.action === "insert")?.id;
        }
        if (!blockId) throw new Error("Unable to locate relation link");
        const written = await this.request("/api/block/getBlockKramdown", { id: blockId });
        await this.request("/api/attr/setBlockAttrs", {
            id: blockId,
            attrs: { [ATTR_RELATED_LINK]: JSON.stringify({ target: targetItem.key, hash: stableHash(String(written?.kramdown || "")) }) }
        });
        return { status, blockId, target: targetItem.key };
    }

    async linkDocuments(item, targetItem) {
        if (!item?.key || !targetItem?.key || item.key === targetItem.key) return { status: "aborted" };
        await this.addManualRelation(item.key, targetItem.key);
        const binding = this.bindings?.[this.bindingKey(item.key)];
        const targetBinding = this.bindings?.[this.bindingKey(targetItem.key)];
        const results = [];
        if (binding?.parentDocId) results.push(await this.upsertRelationLink(binding.parentDocId, targetItem));
        if (targetBinding?.parentDocId) results.push(await this.upsertRelationLink(targetBinding.parentDocId, item));
        const conflict = results.some((result) => result.status === "conflict");
        const outcome = { status: conflict ? "conflict" : "linked", results };
        if (this.settings.relatedWriteBack) outcome.writeBack = await this.writeBackRelatedItems([item, targetItem]);
        return outcome;
    }

    // 回写 Zotero 的 related 属于可选能力，默认关闭；开启时必须带版本前提，冲突明确报告。
    async writeBackRelated(item) {
        if (!this.settings.relatedWriteBack) return { status: "disabled" };
        const manual = this.manualRelationKeys(item?.key);
        if (!manual.length) return { status: "skipped" };
        const current = await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}`);
        const version = current.data?.data?.version ?? current.data?.version;
        const libraryID = current.data?.library?.id;
        if (!libraryID) return { status: "failed", reason: "no-library-id" };
        const existing = relationKeysFromUris(current.data?.data?.relations?.["dc:relation"]);
        const merged = [...new Set([...existing, ...manual])];
        const uris = merged.map((key) => `http://zotero.org/users/${libraryID}/items/${key}`);
        try {
            await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items/${item.key}`, {
                method: "PATCH",
                apiKey,
                serverID: this.library.serverID,
                headers: { "If-Unmodified-Since-Version": String(version) },
                body: { relations: { "dc:relation": uris } }
            }));
            return { status: "written", keys: merged };
        } catch (error) {
            if (error.status === 412) return { status: "conflict", keys: merged };
            throw error;
        }
    }

    // 可选回写：一个条目失败不影响另一个，也不让已保存的本地关联回滚。
    async writeBackRelatedItems(items) {
        const outcomes = [];
        for (const subject of items || []) {
            if (!subject?.key) continue;
            try {
                outcomes.push({ itemKey: subject.key, ...(await this.writeBackRelated(subject)) });
            } catch (error) {
                outcomes.push({ itemKey: subject.key, status: "failed", reason: errorMessage(error) });
            }
        }
        return outcomes;
    }

    openRelatedDialog(item) {
        if (!item?.key) return null;
        const dialog = new Dialog({
            title: this.t("relatedTitle"),
            content: `<div class="b3-dialog__content">
                    <div data-related-list></div>
                    <div class="fn__flex" style="gap:8px;margin-top:10px">
                        <input class="b3-text-field fn__flex-1" data-related-search placeholder="${escapeHTML(this.t("search"))}">
                    </div>
                    <div data-related-results></div>
                </div>
                <div class="b3-dialog__action">
                    <button class="b3-button b3-button--cancel"></button>
                    <div class="fn__space"></div>
                    <button class="b3-button b3-button--outline" data-related-refresh></button>
                </div>`,
            width: "680px",
            height: "560px"
        });
        this.prepareDialog(dialog);
        const list = dialog.element.querySelector("[data-related-list]");
        const search = dialog.element.querySelector("[data-related-search]");
        const results = dialog.element.querySelector("[data-related-results]");
        const cancel = dialog.element.querySelector(".b3-button--cancel");
        const refresh = dialog.element.querySelector("[data-related-refresh]");
        if (cancel) {
            cancel.textContent = this.t("cancel");
            cancel.addEventListener("click", () => dialog.destroy());
        }
        if (refresh) refresh.textContent = this.t("relatedRefresh");
        const relatedOutcomeMessage = (result) => {
            if (result?.status === "conflict") return this.t("relatedConflict");
            const writeBack = Array.isArray(result?.writeBack) ? result.writeBack : [];
            if (writeBack.some((entry) => entry.status === "conflict")) return this.t("relatedWriteBackConflict");
            if (writeBack.some((entry) => entry.status === "failed")) return this.t("relatedWriteBackFailed");
            return this.t("relatedSaved");
        };
        const renderCandidates = (candidates) => {
            if (!list) return;
            if (typeof list.replaceChildren === "function") list.replaceChildren();
            else list.innerHTML = "";
            if (!candidates.length) {
                list.append(element("div", "siyuan-plugin-zotero-notes__stats-empty", this.t("relatedEmpty")));
                return;
            }
            candidates.forEach((candidate) => {
                const row = element("div", "siyuan-plugin-zotero-notes__stats-row");
                const label = element("span", "siyuan-plugin-zotero-notes__stats-label", itemTitle(candidate.item));
                label.title = itemTitle(candidate.item);
                const types = element("span", "siyuan-plugin-zotero-notes__relation-types", (candidate.types || []).map((type) => this.t(RELATION_LABEL_KEYS[type])).join("、"));
                row.append(label, types);
                if ((candidate.types || []).includes("manual")) {
                    const remove = element("button", "b3-button b3-button--text siyuan-plugin-zotero-notes__relation-remove", this.t("relatedRemove"));
                    remove.type = "button";
                    remove.addEventListener("click", () => {
                        this.enqueue(async () => {
                            await this.removeManualRelation(item.key, candidate.key);
                            const targetItem = (this.library?.items || []).find((entry) => entry?.key === candidate.key) || null;
                            if (typeof this.refreshRelated === "function") {
                                await this.refreshRelated(item);
                                if (targetItem) await this.refreshRelated(targetItem);
                            }
                            await reloadCandidates();
                            showMessage(this.t("relatedRemoved"), 4000);
                            return { status: "removed", itemKey: item.key, targetKey: candidate.key };
                        }).catch((error) => this.reportFailure(error));
                    });
                    row.append(remove);
                }
                list.append(row);
            });
        };
        const renderResults = (query) => {
            if (!results) return;
            results.replaceChildren();
            const normalized = cleanText(query).toLocaleLowerCase();
            const matches = (this.library.items || [])
                .filter((candidate) => candidate.key !== item.key)
                .filter((candidate) => !normalized || `${itemTitle(candidate)} ${itemAuthors(candidate)} ${candidate.key}`.toLocaleLowerCase().includes(normalized))
                .slice(0, 20);
            matches.forEach((candidate) => {
                const row = element("div", "siyuan-plugin-zotero-notes__stats-row");
                const button = element("button", "b3-button b3-button--outline", this.t("relatedAdd"));
                button.type = "button";
                button.addEventListener("click", () => {
                    this.enqueue(async () => {
                        const result = await this.linkDocuments(item, candidate);
                        showMessage(relatedOutcomeMessage(result), 5000);
                        await reloadCandidates();
                        return result;
                    }).catch((error) => this.reportFailure(error));
                });
                row.append(element("span", "siyuan-plugin-zotero-notes__stats-label", itemTitle(candidate)), button);
                results.append(row);
            });
        };
        const reloadCandidates = async () => {
            const candidates = await this.relatedCandidates(item);
            renderCandidates(candidates);
            return candidates;
        };
        search?.addEventListener("input", () => renderResults(search.value));
        refresh?.addEventListener("click", () => {
            this.enqueue(async () => {
                const result = await this.refreshRelated(item);
                await reloadCandidates();
                showMessage(relatedOutcomeMessage(result), 4000);
            }).catch((error) => this.reportFailure(error));
        });
        this.enqueue(reloadCandidates).catch((error) => this.reportFailure(error));
        renderResults("");
        return dialog;
    }

    // ---- 阅读状态与进度（插件侧维护；论文页文档属性为准，私有存储只做缓存） ----

    readStateFor(itemKey, serverID) {
        const cached = (this.readingState || {})[this.bindingKey(itemKey, serverID)];
        return {
            status: normalizeReadStatus(cached?.status),
            progress: normalizeReadProgress(cached?.progress),
            updatedAt: Number(cached?.updatedAt) || 0
        };
    }

    readStatusLabel(state) {
        const status = normalizeReadStatus(state?.status);
        return status ? this.t(READ_STATUS_LABEL_KEYS[status]) : this.t("readStatusUnset");
    }

    matchesReadFilter(item) {
        const filter = this.readFilter || "all";
        if (filter === "all") return true;
        const status = this.readStateFor(item.key).status;
        if (filter === "unset") return !status;
        return status === filter;
    }

    async setReadingState(itemKey, patch = {}, options = {}) {
        const key = this.bindingKey(itemKey, options.serverID);
        const current = this.readStateFor(itemKey, options.serverID);
        const hasStatus = Object.prototype.hasOwnProperty.call(patch, "status");
        const hasProgress = Object.prototype.hasOwnProperty.call(patch, "progress");
        const status = hasStatus ? normalizeReadStatus(patch.status) : current.status;
        let progress = hasProgress ? normalizeReadProgress(patch.progress) : current.progress;
        // 状态联动只在没显式给进度时生效：设为「已读」补 100，「未读」补 0，显式进度优先。
        if (!hasProgress && hasStatus) {
            if (status === "read") progress = 100;
            else if (status === "unread") progress = 0;
        }
        const next = { status, progress, updatedAt: Date.now() };
        this.readingState = { ...(this.readingState || {}), [key]: next };
        await this.saveData("reading-state.json", this.readingState);
        const docId = options.docId || this.bindings?.[key]?.parentDocId || "";
        let attrsWritten = false;
        if (docId) {
            await this.request("/api/attr/setBlockAttrs", { id: docId, attrs: readStateAttrs(next) });
            attrsWritten = true;
        }
        return { status: "saved", key, state: next, attrsWritten, docId };
    }

    async setReadingStateBatch(itemKeys, patch = {}, options = {}) {
        const results = [];
        for (const itemKey of itemKeys) {
            if (!itemKey) continue;
            results.push(await this.setReadingState(itemKey, patch, options));
        }
        return results;
    }

    async refreshReadingState(itemKey, options = {}) {
        const key = this.bindingKey(itemKey, options.serverID);
        const docId = options.docId || this.bindings?.[key]?.parentDocId || "";
        if (!docId) return this.readStateFor(itemKey, options.serverID);
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
        const fromAttrs = readStateFromAttrs(attrs);
        const current = this.readingState || {};
        // 文档属性上没有任何阅读状态时，缓存里也不该留一条空记录：
        // 只是打开对话框回读一次就往私有存储写一条「未设置」，是无意义写入。
        if (!fromAttrs.status && fromAttrs.progress === null) {
            if (options.persist === false) return { status: "", progress: null, updatedAt: 0 };
            if (!(key in current)) return this.readStateFor(itemKey, options.serverID);
            const { [key]: removed, ...rest } = current;
            this.readingState = rest;
            await this.saveData("reading-state.json", this.readingState);
            return this.readStateFor(itemKey, options.serverID);
        }
        const next = { ...fromAttrs, updatedAt: Date.now() };
        if (options.persist === false) return next;
        this.readingState = { ...current, [key]: next };
        await this.saveData("reading-state.json", this.readingState);
        return next;
    }

    // 先缓存、后建论文页的条目：建页时把缓存里的状态补写进文档属性。
    // 属性为准，所以文档上已经有状态时一律不覆盖。
    async migrateReadingStateToDoc(binding) {
        const key = this.bindingKey(binding?.itemKey, binding?.serverID);
        const cached = (this.readingState || {})[key];
        if (!cached || !binding?.parentDocId) return { status: "skipped" };
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: binding.parentDocId });
        const fromAttrs = readStateFromAttrs(attrs);
        if (fromAttrs.status || fromAttrs.progress !== null) return { status: "attrs-win" };
        await this.request("/api/attr/setBlockAttrs", {
            id: binding.parentDocId,
            attrs: readStateAttrs({ status: cached.status, progress: cached.progress })
        });
        return { status: "migrated" };
    }

    // 预留：后续可由「打开笔记」「导入标注」「回传 Note」等行为自动推进进度。
    // 本轮刻意不自动改状态，只保留入口与返回约定，避免用户没预期地被改写。
    autoAdvanceReadingProgress(itemKey, delta = 0) {
        return { status: "skipped", reason: "manual-only", itemKey, delta };
    }

    progressAttachmentCandidates(item, pageIndexMap) {
        const attachments = Array.isArray(item?.attachments) ? item.attachments : [];
        return attachments
            .filter((attachment) => {
                const data = attachment?.data || {};
                const key = cleanText(attachment?.key || data.key);
                if (!key || !pageIndexMap?.has?.(key)) return false;
                const contentType = cleanText(data.contentType).toLocaleLowerCase();
                const filename = cleanText(data.filename || data.title);
                // 只认 PDF：EPUB 的 lastPageIndex 是 CFI 字符串，快照的进度是滚动比例，都不能按页数换算。
                return contentType === "application/pdf" || /\.pdf$/i.test(filename);
            })
            .map((attachment) => ({
                key: cleanText(attachment?.key || attachment?.data?.key),
                lastRead: Number(attachment?.data?.lastRead) || 0
            }))
            .sort((left, right) => right.lastRead - left.lastRead);
    }

    async lastPageIndexSettings(options = {}) {
        if (typeof this.zoteroRequest !== "function") return null;
        const now = Date.now();
        const cache = this.lastPageIndexCache;
        if (!options.force && cache && now - cache.at < READING_PROGRESS_SETTINGS_TTL) return cache.map;
        try {
            const result = await this.zoteroRequest(`${USER_PREFIX}/settings`);
            const map = parseLastPageIndexSettings(result?.data);
            this.lastPageIndexCache = { at: now, map };
            return map;
        } catch (error) {
            if (error?.name === "AbortError") return null;
            return null;
        }
    }

    async attachmentTotalPages(attachmentKey) {
        const key = cleanText(attachmentKey);
        if (!key) return 0;
        this.totalPagesCache ||= new Map();
        const now = Date.now();
        const cached = this.totalPagesCache.get(key);
        if (cached) {
            if (cached.pages > 0) return cached.pages;
            if (now - cached.at < READING_PROGRESS_TOTAL_MISS_TTL) return 0;
        }
        let pages = 0;
        try {
            const result = await this.zoteroRequest(`${USER_PREFIX}/items/${key}/fulltext`);
            let payload = result?.data;
            if (typeof payload === "string") {
                try { payload = JSON.parse(payload); } catch { payload = null; }
            }
            if (payload && typeof payload === "object" && payload.data && typeof payload.data === "object" && payload.totalPages === undefined) {
                payload = payload.data;
            }
            const total = Number(payload?.totalPages);
            if (Number.isFinite(total) && total > 0) pages = Math.floor(total);
        } catch (error) {
            if (error?.name === "AbortError") return 0;
            pages = 0;
        }
        if (this.totalPagesCache.size > 500) this.totalPagesCache.clear();
        this.totalPagesCache.set(key, { pages, at: now });
        return pages;
    }

    // 从 Zotero 读取最近阅读页码并更新状态/进度。任何一步缺少可靠数据都保持原值，不报错、不弹提示。
    async syncReadingProgress(itemKey, options = {}) {
        if (this.settings?.readingSyncEnabled === false) return { status: "disabled" };
        const key = cleanText(itemKey);
        if (!key || typeof this.zoteroRequest !== "function") return { status: "unavailable" };
        const now = Date.now();
        this.readingSyncAt ||= new Map();
        if (!options.force && now - (this.readingSyncAt.get(key) || 0) < READING_PROGRESS_ITEM_TTL) return { status: "throttled" };
        this.readingSyncInflight ||= new Map();
        if (this.readingSyncInflight.has(key)) return this.readingSyncInflight.get(key);
        this.readingSyncAt.set(key, now);
        const run = (async () => {
            try {
                let item = options.item && options.item.key === key ? options.item : null;
                if (!item) item = (this.library?.items || []).find((candidate) => candidate?.key === key) || null;
                if (!item) return { status: "unavailable" };
                const pageIndexes = options.pageIndexes || await this.lastPageIndexSettings();
                if (!pageIndexes || !pageIndexes.size) return { status: "unavailable" };
                const candidates = this.progressAttachmentCandidates(item, pageIndexes);
                let progress = null;
                let attachmentKey = "";
                let lastPageIndex = null;
                let totalPages = 0;
                for (const candidate of candidates) {
                    const pages = await this.attachmentTotalPages(candidate.key);
                    if (!pages) continue;
                    const value = computeReadingProgress(pageIndexes.get(candidate.key), pages);
                    if (value === null) continue;
                    progress = value;
                    attachmentKey = candidate.key;
                    lastPageIndex = pageIndexes.get(candidate.key);
                    totalPages = pages;
                    break;
                }
                if (progress === null) return { status: "unavailable" };
                const status = deriveReadStatusFromProgress(progress, this.settings);
                const current = this.readStateFor(key, options.serverID);
                if (current.status === status && current.progress === progress) {
                    return { status: "unchanged", state: { ...current, status, progress }, progress, attachmentKey, lastPageIndex, totalPages };
                }
                const saved = await this.setReadingState(key, { status, progress }, { serverID: options.serverID });
                if (!options.deferRender && this.treeElement && typeof this.renderTree === "function") this.renderTree();
                // 进度变化后同步重写受管首页区：阅读状态/进度两行和「更新于」时间戳一起刷新。
                if (!options.skipHomepageRefresh) {
                    try {
                        await this.refreshHomepageForProgress(key, options.serverID || this.library?.serverID);
                    } catch (error) {
                        if (error?.name === "AbortError") throw error;
                    }
                }
                return { status: "updated", state: saved.state, progress, attachmentKey, lastPageIndex, totalPages };
            } catch (error) {
                if (error?.name === "AbortError") return { status: "unavailable" };
                return { status: "unavailable" };
            } finally {
                this.readingSyncInflight?.delete(key);
            }
        })();
        this.readingSyncInflight.set(key, run);
        return run;
    }

    async refreshHomepageForProgress(itemKey, serverID, options = {}) {
        const key = cleanText(itemKey);
        const binding = this.bindings?.[this.bindingKey(key, serverID)];
        if (!binding?.parentDocId || typeof this.homepageMarkdown !== "function" || typeof this.writeHomepage !== "function") return { status: "skipped" };
        const item = (this.library?.items || []).find((candidate) => candidate?.key === key)
            || { key, data: this.library?.itemObjects?.[key]?.data || {} };
        try {
            const markdown = await this.homepageMarkdown(item, binding.noteDocId);
            const result = await this.writeHomepage(item, binding, markdown);
            this.homepageRefreshedAt ||= new Map();
            this.homepageRefreshedAt.set(binding.parentDocId, Date.now());
            return { status: "refreshed", ...result };
        } catch (error) {
            if (error?.name === "AbortError") throw error;
            return { status: "failed", error: errorMessage(error) };
        }
    }

    async syncReadingProgressForLibrary(options = {}) {
        if (this.settings?.readingSyncEnabled === false) return { status: "disabled", updated: 0 };
        if (typeof this.zoteroRequest !== "function") return { status: "unavailable", updated: 0 };
        const withAttachments = (this.library?.items || []).filter((item) => Array.isArray(item?.attachments) && item.attachments.length);
        if (!withAttachments.length) return { status: "unchanged", updated: 0 };
        const now = Date.now();
        if (!options.force && now - (this.readingSyncLibraryAt || 0) < READING_PROGRESS_LIBRARY_TTL) return { status: "throttled", updated: 0 };
        this.readingSyncLibraryAt = now;
        const pageIndexes = await this.lastPageIndexSettings();
        if (!pageIndexes || !pageIndexes.size) return { status: "unavailable", updated: 0 };
        const candidates = withAttachments.filter((item) => this.progressAttachmentCandidates(item, pageIndexes).length);
        let updated = 0;
        for (const item of candidates) {
            if (this.abortController?.signal?.aborted) break;
            const result = await this.syncReadingProgress(item.key, { pageIndexes, deferRender: true });
            if (result?.status === "updated") updated += 1;
        }
        if (updated && this.treeElement && typeof this.renderTree === "function") this.renderTree();
        return { status: updated ? "updated" : "unchanged", updated };
    }

    selectItem(itemKey) {
        if (!itemKey) {
            this.selectedItems = new Set();
            return "";
        }
        // 单选：当前条目只有一个，新选中的条目直接替换旧条目。
        this.selectedItems = new Set([itemKey]);
        return itemKey;
    }

    toggleItemSelection(itemKey, selected) {
        if (selected === false || !itemKey) {
            this.clearItemSelection();
            return false;
        }
        this.selectItem(itemKey);
        return true;
    }

    clearItemSelection() {
        this.selectedItems = new Set();
    }

    selectedItemKeys() {
        return [...(this.selectedItems || [])].slice(0, 1);
    }

    selectedItem() {
        const key = this.selectedItemKeys()[0] || "";
        if (!key) return null;
        return (this.library?.items || []).find((item) => item?.key === key) || null;
    }

    openReadingStateDialog(targets = [], options = {}) {
        const itemKeys = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
        if (!itemKeys.length) return null;
        let closed = false;
        const first = this.readStateFor(itemKeys[0]);
        const dialog = new Dialog({
            title: this.t("readStatus"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__read-dialog">
                <div class="fn__flex-column">
                    <label class="fn__flex b3-label">
                        <span class="fn__flex-1">${this.t("readStatus")}</span>
                        <select class="b3-select" data-read-status>
                            <option value="">${this.t("readStatusUnset")}</option>
                            ${READ_STATUSES.map((status) => `<option value="${status}">${this.t(READ_STATUS_LABEL_KEYS[status])}</option>`).join("")}
                        </select>
                    </label>
                    <label class="fn__flex b3-label">
                        <span class="fn__flex-1">${this.t("readProgress")}</span>
                        <input class="b3-text-field" type="range" min="0" max="100" step="1" data-read-progress>
                        <span class="fn__space"></span>
                        <input class="b3-text-field" type="number" min="0" max="100" step="1" data-read-progress-number>
                    </label>
                    <div class="b3-label fn__flex" data-read-targets></div>
                </div>
            </div>
            <div class="b3-dialog__action">
                <button class="b3-button b3-button--cancel"></button>
                <div class="fn__space"></div>
                <button class="b3-button b3-button--text" data-read-save></button>
            </div>`,
            width: "460px",
            destroyCallback: () => { closed = true; }
        });
        this.prepareDialog(dialog);
        const statusSelect = dialog.element.querySelector("[data-read-status]");
        const range = dialog.element.querySelector("[data-read-progress]");
        const number = dialog.element.querySelector("[data-read-progress-number]");
        const targetsLabel = dialog.element.querySelector("[data-read-targets]");
        const cancel = dialog.element.querySelector(".b3-button--cancel");
        const save = dialog.element.querySelector("[data-read-save]");
        const initialProgress = first.progress === null ? 0 : first.progress;
        if (statusSelect) statusSelect.value = first.status || "";
        if (range) range.value = String(initialProgress);
        if (number) number.value = String(initialProgress);
        if (targetsLabel) targetsLabel.textContent = itemKeys.length > 1 ? `${this.t("selectedCount")}：${itemKeys.length}` : this.t("readProgressHint");
        const syncProgress = (value) => {
            const normalized = normalizeReadProgress(value);
            const next = normalized === null ? 0 : normalized;
            if (range && range.value !== String(next)) range.value = String(next);
            if (number && number.value !== String(next)) number.value = String(next);
        };
        range?.addEventListener("input", () => syncProgress(range.value));
        number?.addEventListener("change", () => syncProgress(number.value));
        // 属性才是准绳：单条设置时按文档属性回读一次，避免缓存与属性不一致。
        if (itemKeys.length === 1) {
            this.refreshReadingState(itemKeys[0], options.persist === false ? { persist: false } : {}).then((state) => {
                if (closed) return;
                if (statusSelect) statusSelect.value = state.status || "";
                syncProgress(state.progress === null ? 0 : state.progress);
            }).catch(() => {});
        }
        if (cancel) {
            cancel.textContent = this.t("cancel");
            cancel.addEventListener("click", () => dialog.destroy());
        }
        if (save) {
            save.textContent = this.t("save");
            save.addEventListener("click", () => {
                const patch = { status: statusSelect?.value || "", progress: normalizeReadProgress(number?.value) ?? 0 };
                dialog.destroy();
                this.enqueue(async () => {
                    const results = await this.setReadingStateBatch(itemKeys, patch);
                    const pending = results.filter((result) => !result.attrsWritten).length;
                    showMessage(pending
                        ? `${this.t("readStateSaved")}（${pending} ${this.t("readStatePendingDoc")}）`
                        : `${this.t("readStateSaved")}：${results.length}`, 4000);
                    this.render();
                    if (typeof options.onSaved === "function") {
                        try { await options.onSaved(results); } catch {}
                    }
                    return results;
                }).catch((error) => this.reportFailure(error));
            });
        }
        return dialog;
    }

    buildDock() {
        this.dockElement.replaceChildren();
        this.dockElement.classList.add("siyuan-plugin-zotero-notes__dock");
        const root = element("div", "siyuan-plugin-zotero-notes fn__flex-1 fn__flex-column");
        const toolbar = element("div", "siyuan-plugin-zotero-notes__toolbar");
        this.searchInput = document.createElement("input");
        this.searchInput.className = "b3-text-field siyuan-plugin-zotero-notes__search";
        this.searchInput.placeholder = this.t("search");
        this.searchInput.setAttribute("aria-label", this.t("search"));
        this.searchInput.value = this.searchQuery;
        this.searchInput.addEventListener("input", () => {
            this.searchQuery = this.searchInput.value;
            this.renderTree();
        });
        this.readFilterSelect = document.createElement("select");
        this.readFilterSelect.className = "b3-select siyuan-plugin-zotero-notes__read-filter";
        this.readFilterSelect.setAttribute("aria-label", this.t("readFilter"));
        [["all", "readFilterAll"], ...READ_STATUSES.map((status) => [status, READ_STATUS_LABEL_KEYS[status]]), ["unset", "readStatusUnset"]]
            .forEach(([value, key]) => {
                const option = document.createElement("option");
                option.value = value;
                option.textContent = this.t(key);
                this.readFilterSelect.append(option);
            });
        this.readFilterSelect.value = this.readFilter || "all";
        this.readFilterSelect.addEventListener("change", () => {
            this.readFilter = this.readFilterSelect.value;
            this.renderTree();
        });
        toolbar.append(this.searchInput, this.readFilterSelect);
        this.statusElement = element("div", "siyuan-plugin-zotero-notes__status");
        this.statusElement.setAttribute("role", "status");
        this.treeElement = element("div", "siyuan-plugin-zotero-notes__tree");
        const actions = element("div", "siyuan-plugin-zotero-notes__dock-actions");
        actions.setAttribute("role", "toolbar");
        actions.setAttribute("aria-label", this.t("moreItemActions"));
        this.openHomeButton = this.dockActionButton({
            icon: "#zoteroNotesIconNote",
            label: this.t("openHome"),
            title: this.t("openHome"),
            onClick: () => this.openSelectedTarget("home")
        });
        this.openNoteButton = this.dockActionButton({
            icon: "#zoteroNotesIconNote",
            label: this.t("openNote"),
            title: this.t("openNote"),
            onClick: () => this.openSelectedTarget("note")
        });
        this.moreButton = this.dockActionButton({
            icon: "#zoteroNotesIconZotero",
            label: this.t("more"),
            title: this.t("moreItemActions"),
            onClick: (event) => this.openSelectedOverflow(event)
        });
        this.moreButton.classList.add("siyuan-plugin-zotero-notes__action--overflow");
        actions.append(this.openHomeButton, this.openNoteButton, this.moreButton);
        root.append(toolbar, this.statusElement, this.treeElement, actions);
        this.dockElement.append(root);
        this.syncDockActions();
    }

    dockActionButton({ icon, label, title, onClick }) {
        const button = element("button", "b3-button b3-button--outline siyuan-plugin-zotero-notes__dock-action");
        button.title = title;
        button.setAttribute("aria-label", title);
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "siyuan-plugin-zotero-notes__action-icon");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        use.setAttribute("href", icon);
        use.setAttribute("xlink:href", icon);
        svg.append(use);
        button.append(svg, element("span", "siyuan-plugin-zotero-notes__action-label", label));
        button.addEventListener("click", onClick);
        return button;
    }

    openSelectedTarget(target) {
        const item = this.selectedItem();
        if (!item) return null;
        return this.enqueue(() => this.trackItemAction(item.key, () => this.createOrOpen(item, { openTarget: target })));
    }

    openSelectedOverflow(event) {
        const item = this.selectedItem();
        if (!item) return;
        const binding = this.bindings[this.bindingKey(item.key)];
        this.openItemOverflow(event, this.dockActionModel(item, binding));
    }

    syncDockActions() {
        const hasSelection = !!this.selectedItem();
        for (const button of [this.openHomeButton, this.openNoteButton, this.moreButton]) {
            if (button) button.disabled = !hasSelection;
        }
    }

    selectItemAndRender(itemKey) {
        this.selectItem(itemKey);
        if (this.treeElement) this.renderTree();
        else this.syncDockActions();
    }

    renderStatus(message, state = "idle") {
        if (!this.statusElement) return;
        this.statusElement.dataset.state = state;
        this.statusElement.textContent = message;
    }

    flashStatus(state, duration = 1800) {
        if (!this.statusElement) return;
        this.statusElement.dataset.state = state;
        clearTimeout(this.statusTimer);
        this.statusTimer = setTimeout(() => {
            if (this.statusElement) this.statusElement.dataset.state = "ready";
        }, duration);
    }

    markItemRow(itemKey, state) {
        if (!this.treeElement) return;
        const selector = typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? `.siyuan-plugin-zotero-notes__item[data-item-key="${CSS.escape(itemKey)}"]`
            : `.siyuan-plugin-zotero-notes__item[data-item-key="${itemKey}"]`;
        const row = this.treeElement.querySelector(selector);
        if (!row) return;
        if (state === "idle") {
            clearTimeout(row.zoteroStateTimer);
            delete row.dataset.state;
            return;
        }
        row.dataset.state = state;
        if (state === "busy") return;
        clearTimeout(row.zoteroStateTimer);
        row.zoteroStateTimer = setTimeout(() => { delete row.dataset.state; }, 1800);
    }

    async trackItemAction(itemKey, operation) {
        this.markItemRow(itemKey, "busy");
        try {
            const result = await operation();
            const status = result && typeof result === "object" ? result.status : undefined;
            if (status === "failed") this.markItemRow(itemKey, "error");
            else if (status === "aborted" || status === "cancelled") this.markItemRow(itemKey, "idle");
            else this.markItemRow(itemKey, "success");
            return result;
        } catch (error) {
            this.markItemRow(itemKey, "error");
            throw error;
        }
    }

    render() {
        if (!this.treeElement) return;
        const cacheSuffix = this.library.importedAt && !this.library.serverID ? ` · ${this.t("cached")}` : "";
        this.renderStatus(`${this.library.items.length} ${this.t("ready")}${cacheSuffix}`, "ready");
        this.renderTree();
    }

    renderTree() {
        if (!this.treeElement) return;
        this.treeElement.replaceChildren();
        const list = element("ul");
        list.setAttribute("role", "tree");
        const rootRow = element("li");
        const header = element("div", "siyuan-plugin-zotero-notes__collection");
        const content = element("ul");
        const query = this.searchQuery.trim().toLocaleLowerCase();
        const filtering = Boolean(query) || (this.readFilter && this.readFilter !== "all");
        const visible = this.library.items.filter((item) => this.matchesReadFilter(item) && (!query || this.matches(item, query)));
        const rootCount = filtering ? visible.length : this.library.items.length;
        header.append(
            element("span", "siyuan-plugin-zotero-notes__toggle", "▾"),
            element("span", "siyuan-plugin-zotero-notes__folder", this.t("library")),
            element("span", "siyuan-plugin-zotero-notes__count", rootCount)
        );
        rootRow.append(header);
        if (filtering) {
            visible.forEach((item) => content.append(this.renderItem(item)));
        } else {
            const collections = this.library.collections || [];
            const roots = collections.filter((collection) => !collection.data?.parentCollection);
            roots.sort((a, b) => cleanText(a.data?.name).localeCompare(cleanText(b.data?.name), undefined, { sensitivity: "base" }));
            roots.forEach((collection) => content.append(this.renderCollection(collection, collections)));
            const unclassified = this.library.items.filter((item) => !(item.data?.collections || []).length);
            if (unclassified.length) content.append(this.renderVirtualCollection(this.t("uncategorized"), unclassified));
        }
        rootRow.append(content);
        list.append(rootRow);
        this.treeElement.append(list);
        if (!this.library.items.length) this.treeElement.append(element("div", "siyuan-plugin-zotero-notes__empty", this.t("empty")));
        if (filtering && !content.children.length) this.treeElement.append(element("div", "siyuan-plugin-zotero-notes__empty", "0"));
        if (this.statusElement) {
            const cacheSuffix = this.library.importedAt && !this.library.serverID ? ` · ${this.t("cached")}` : "";
            const countText = filtering
                ? `${visible.length} / ${this.library.items.length} ${this.t("ready")}${cacheSuffix}`
                : `${this.library.items.length} ${this.t("ready")}${cacheSuffix}`;
            this.renderStatus(countText, "ready");
        }
        this.syncDockActions();
    }

    matches(item, query) {
        const tags = (item.data?.tags || []).map((tag) => tag.tag).join(" ");
        return `${itemTitle(item)} ${itemAuthors(item)} ${itemYear(item)} ${tags}`.toLocaleLowerCase().includes(query);
    }

    renderCollection(collection, allCollections) {
        const key = collection.key;
        const children = allCollections.filter((candidate) => candidate.data?.parentCollection === key);
        const items = this.library.items.filter((item) => (item.data?.collections || []).includes(key));
        const row = element("li");
        const header = element("div", "siyuan-plugin-zotero-notes__collection");
        const toggle = element("button", "siyuan-plugin-zotero-notes__toggle", this.expanded.has(key) ? "▾" : "▸");
        toggle.setAttribute("aria-label", cleanText(collection.data?.name));
        toggle.setAttribute("aria-expanded", String(this.expanded.has(key)));
        const content = element("ul");
        content.hidden = !this.expanded.has(key);
        toggle.addEventListener("click", () => {
            if (this.expanded.has(key)) this.expanded.delete(key);
            else this.expanded.add(key);
            this.renderTree();
        });
        header.append(
            toggle,
            element("span", "siyuan-plugin-zotero-notes__folder", cleanText(collection.data?.name) || key),
            element("span", "siyuan-plugin-zotero-notes__count", items.length)
        );
        children.sort((a, b) => cleanText(a.data?.name).localeCompare(cleanText(b.data?.name), undefined, { sensitivity: "base" }));
        children.forEach((child) => content.append(this.renderCollection(child, allCollections)));
        // 折叠的分类只保留标题行与计数，不创建条目行与按钮（否则整库的行都会进 DOM）。
        if (this.expanded.has(key)) items.forEach((item) => content.append(this.renderItem(item)));
        row.append(header, content);
        return row;
    }

    renderVirtualCollection(name, items) {
        const key = "__uncategorized__";
        const row = element("li");
        const header = element("div", "siyuan-plugin-zotero-notes__collection");
        const toggle = element("button", "siyuan-plugin-zotero-notes__toggle", this.expanded.has(key) ? "▾" : "▸");
        toggle.setAttribute("aria-expanded", String(this.expanded.has(key)));
        toggle.addEventListener("click", () => {
            if (this.expanded.has(key)) this.expanded.delete(key);
            else this.expanded.add(key);
            this.renderTree();
        });
        const content = element("ul");
        content.hidden = !this.expanded.has(key);
        // 未展开的「未分类」同样不创建条目行。
        if (this.expanded.has(key)) items.forEach((item) => content.append(this.renderItem(item)));
        header.append(toggle, element("span", "siyuan-plugin-zotero-notes__folder", name), element("span", "siyuan-plugin-zotero-notes__count", items.length));
        row.append(header, content);
        return row;
    }

    prepareDialog(dialog) {
        const container = dialog.element.querySelector(".b3-dialog__container") || dialog.element;
        container.classList.add("siyuan-plugin-zotero-notes__dialog");
        dialog.element.querySelector(".b3-dialog__content")?.classList.add("siyuan-plugin-zotero-notes__dialog-body");
        dialog.element.querySelector(".b3-dialog__action")?.classList.add("siyuan-plugin-zotero-notes__dialog-action");
        return dialog;
    }

    dockActionModel(item, binding) {
        const recovering = this.recoveryRequired?.has(item.key);
        const openHome = {
            id: "openHome",
            target: "home",
            icon: "#zoteroNotesIconNote",
            label: this.t("openHome"),
            title: this.t("openHome"),
            onClick: () => this.enqueue(() => this.trackItemAction(item.key, () => this.createOrOpen(item, { openTarget: "home" })))
        };
        const primary = {
            id: recovering ? "recover" : binding ? "open" : "create",
            target: "note",
            icon: "#zoteroNotesIconNote",
            label: this.t("openNote"),
            title: this.t("openNote"),
            onClick: () => this.enqueue(() => this.trackItemAction(item.key, () => this.createOrOpen(item, { openTarget: "note" })))
        };
        return {
            primary,
            note: primary,
            home: openHome,
            more: { label: this.t("more"), title: this.t("moreItemActions") },
            secondary: [
                { icon: "iconFiles", label: this.t("resourcePage"), disabled: false, onClick: () => this.runDetached(() => this.openResourcePage()) },
                { icon: "iconRefresh", label: this.t("refreshMetadata"), disabled: !binding, onClick: () => this.enqueue(() => this.trackItemAction(item.key, () => this.refreshMetadata(item))) },
                { icon: "iconUpload", label: this.t("syncNote"), disabled: !binding?.noteDocId, onClick: () => this.runDetached(() => this.trackItemAction(item.key, () => this.previewNoteSync(item))) },
                { icon: "iconNote", label: this.t("importAnnotations"), disabled: !binding?.noteDocId, onClick: () => this.enqueue(() => this.trackItemAction(item.key, () => this.importAnnotations(item))) },
                { icon: "iconDownload", label: this.t("importAttachments"), disabled: false, onClick: () => this.enqueue(() => this.trackItemAction(item.key, () => this.importItemAttachments(item))) },
                { icon: "zoteroNotesIconPdf", label: this.t("openPdf"), disabled: false, onClick: () => this.runDetached(() => this.trackItemAction(item.key, () => this.openItemPdf(item))) },
                { icon: "zoteroNotesIconAnnotation", label: this.t("jumpToAnnotation"), disabled: false, onClick: () => this.runDetached(() => this.trackItemAction(item.key, () => this.openAnnotationPicker(item))) },
                { icon: "iconLanguage", label: this.t("translatePdf"), disabled: !binding?.noteDocId, onClick: () => this.openTranslationDialog(item) },
                { icon: "iconFolder", label: this.t("moveToLibrary"), disabled: !binding?.parentDocId, onClick: () => this.openMoveLibraryDialog(item) },
                { icon: "iconBookmark", label: this.t("setReadState"), disabled: false, onClick: () => this.openReadingStateDialog([item.key]) },
                { icon: "iconEdit", label: this.t("editItem"), disabled: false, onClick: () => this.runDetached(() => this.openItemEditDialog(item)) },
                { icon: "iconLink", label: this.t("relatedOpen"), disabled: false, onClick: () => this.openRelatedDialog(item) },
                { icon: "iconZotero", label: this.t("openZotero"), disabled: false, onClick: () => window.open(`zotero://select/library/items/${item.key}`) },
                { icon: "iconTrash", label: this.t("deleteItem"), disabled: false, onClick: () => this.runDetached(() => this.openDeleteItemDialog(item)) }
            ]
        };
    }

    openItemOverflow(event, model) {
        this.openMenuAt(() => {
            const menu = new Menu("zotero-notes-item-menu");
            for (const action of model.secondary) {
                menu.addItem({ icon: resolveMenuIcon(action.icon), label: action.label, disabled: action.disabled, click: action.onClick });
            }
            return menu;
        }, event);
    }

    renderItem(item) {
        const row = element("li", "siyuan-plugin-zotero-notes__item");
        row.setAttribute("role", "treeitem");
        row.dataset.itemKey = item.key;
        const selected = this.selectedItemKeys()[0] === item.key;
        row.dataset.selected = String(selected);
        row.setAttribute("aria-selected", String(selected));
        row.tabIndex = 0;
        const text = element("div", "siyuan-plugin-zotero-notes__item-text");
        const title = element("div", "siyuan-plugin-zotero-notes__title", itemTitle(item));
        title.title = itemTitle(item);
        const authors = this.formatAuthors(authorList(item), this.settings.authorLimit, this.t("etAl"));
        const meta = [authors, itemYear(item)].filter(Boolean).join(" · ");
        text.append(title, element("div", "siyuan-plugin-zotero-notes__meta", meta || item.key));
        const state = this.readStateFor(item.key);
        const read = element("div", "siyuan-plugin-zotero-notes__read");
        const badge = element("span", "siyuan-plugin-zotero-notes__read-badge", this.readStatusLabel(state));
        badge.dataset.status = state.status || "unset";
        const progress = element("div", "siyuan-plugin-zotero-notes__read-progress");
        const bar = element("div", "siyuan-plugin-zotero-notes__read-progress-bar");
        const percent = state.progress === null ? 0 : state.progress;
        bar.style.width = `${percent}%`;
        progress.append(bar);
        progress.dataset.state = state.progress === null ? "unset" : "set";
        progress.title = `${this.t("readProgress")}：${percent}%`;
        read.append(badge, progress, element("span", "siyuan-plugin-zotero-notes__read-percent", state.progress === null ? "—" : `${percent}%`));
        text.append(read);
        row.append(text);
        row.addEventListener("click", () => this.selectItemAndRender(item.key));
        row.addEventListener("keydown", (event) => {
            if (event?.key !== "Enter" && event?.key !== " ") return;
            event.preventDefault();
            this.selectItemAndRender(item.key);
        });
        return row;
    }

    // 只收起插件自己弹出的提示；宿主或其它插件的提示不受影响。
    dismissToast() {
        if (!this.toastIds || !this.toastIds.size) return 0;
        let hidden = 0;
        for (const id of [...this.toastIds]) {
            try {
                hideMessage(id);
                hidden += 1;
            } catch {}
        }
        this.toastIds.clear();
        return hidden;
    }

    notify(message, timeout = 3000) {
        this.dismissToast();
        let id = "";
        try {
            id = showMessage(message, timeout);
        } catch {
            id = "";
        }
        if (id) {
            this.toastIds ||= new Set();
            this.toastIds.add(id);
        }
        return id;
    }

    reportFailure(error) {
        if (error?.name !== "AbortError") this.notify(`${this.t("operationFailed")}: ${errorMessage(error)}`, FAILURE_MESSAGE_MS);
    }

    enqueue(operation) {
        this.dismissToast();
        const previous = this.operationQueue || Promise.resolve();
        this.operationQueue = previous.then(operation).catch((error) => this.reportFailure(error));
        return this.operationQueue;
    }

    // 与 enqueue 共用同一条队列，但把错误交还给调用方，由调用方决定如何提示。
    enqueueStrict(operation) {
        this.dismissToast();
        const previous = this.operationQueue || Promise.resolve();
        const next = previous.then(operation);
        this.operationQueue = next.catch(() => {});
        return next;
    }

    // 会一直等待用户确认的操作（如回传预览）不能占用操作队列，否则对话框打开期间其它操作全部卡住。
    runDetached(operation) {
        this.dismissToast();
        return Promise.resolve().then(operation).catch((error) => this.reportFailure(error));
    }

    async rebuildBindings() {
        const names = [ATTR_SERVER, ATTR_ITEM, ATTR_NOTE_DOC, ATTR_NOTE_KEY].map((name) => `'${name}'`).join(",");
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT block_id, name, value FROM attributes WHERE name IN (${names})`
        });
        const found = {};
        (rows || []).forEach((row) => {
            const binding = found[row.block_id] || (found[row.block_id] = {});
            if (row.name === ATTR_SERVER) binding.serverID = row.value;
            if (row.name === ATTR_ITEM) binding.itemKey = row.value;
            if (row.name === ATTR_NOTE_DOC) binding.noteDocId = row.value;
            if (row.name === ATTR_NOTE_KEY) binding.noteKey = row.value;
        });
        Object.entries(found).forEach(([parentDocId, binding]) => {
            if (!binding.itemKey || !binding.serverID) return;
            binding.parentDocId = parentDocId;
            const key = this.bindingKey(binding.itemKey, binding.serverID);
            this.bindings[key] = { ...this.bindings[key], ...binding };
        });
        this.render();
    }

    async ensureRoot() {
        if (!this.settings.notebook) throw new Error(this.t("selectNotebook"));
        const rootName = safeDocumentTitle(this.settings.rootName || "Zotero", "root");
        const path = `/${rootName}`;
        const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path });
        if (ids?.length) return { id: ids[0], path };
        const id = await this.request("/api/filetree/createDocWithMd", {
            notebook: this.settings.notebook,
            path,
            markdown: ""
        });
        return { id, path };
    }

    async createOrOpen(item, options = {}) {
        return this.withOperationLock(item.key, () => this.createOrOpenExclusive(item, options));
    }

    async inspectBindingDocuments(binding, item) {
        const inspect = async (id) => {
            if (!id) return { exists: false, attrs: {} };
            const rows = await this.request("/api/query/sql", { stmt: `SELECT id FROM blocks WHERE id = '${String(id).replace(/'/g, "''")}'` });
            const exists = Array.isArray(rows) && rows.some((row) => row.id === id);
            if (!exists) return { exists: false, attrs: {} };
            const attrs = await this.request("/api/attr/getBlockAttrs", { id });
            return { exists: true, attrs: attrs || {} };
        };
        const parent = await inspect(binding.parentDocId);
        const note = await inspect(binding.noteDocId);
        let parentPath = parent.exists ? await this.request("/api/filetree/getHPathByID", { id: binding.parentDocId }) : binding.path;
        if (!parentPath) {
            // 只是巡检路径，不在这里创建根文档，避免只读检查产生写入。
            if (!cleanText(this.settings?.notebook)) throw new Error(this.t("selectNotebook"));
            const rootName = safeDocumentTitle(this.settings?.rootName || "Zotero", "root");
            parentPath = `/${rootName}/${safeDocumentTitle(itemTitle(item), item.key)}`;
        }
        let candidateParentId = parent.exists ? binding.parentDocId : "";
        let parentAttrs = parent.attrs;
        if (!parent.exists) {
            const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path: parentPath });
            candidateParentId = ids?.[0] || "";
            if (candidateParentId) parentAttrs = (await inspect(candidateParentId)).attrs;
        }
        const notePath = `${parentPath}/Note`;
        let candidateNoteId = note.exists ? binding.noteDocId : "";
        let noteAttrs = note.attrs;
        if (!note.exists && parent.exists) {
            const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path: notePath });
            candidateNoteId = ids?.[0] || "";
            if (candidateNoteId) noteAttrs = (await inspect(candidateNoteId)).attrs;
        }
        return {
            parentExists: parent.exists || !!candidateParentId,
            noteExists: note.exists || !!candidateNoteId,
            recoveryMode: parent.exists ? "note" : "paper",
            boundParentExists: parent.exists,
            boundNoteExists: note.exists,
            parentDocId: candidateParentId,
            noteDocId: candidateNoteId,
            originalParentDocId: binding.parentDocId,
            originalNoteDocId: binding.noteDocId,
            parentAttrs,
            noteAttrs,
            parentPath,
            notePath
        };
    }

    assertRecoveryClaim(item, docId, attrs, kind) {
        if (!docId) throw new Error(`没有找到可认领的${kind === "note" ? " Note" : "论文页"}`);
        const foreign = Object.values(this.bindings).some((binding) => binding.itemKey !== item.key && (kind === "note" ? binding.noteDocId : binding.parentDocId) === docId);
        if (foreign || (attrs?.[ATTR_ITEM] && attrs[ATTR_ITEM] !== item.key)) {
            throw new Error(`该${kind === "note" ? " Note" : "文档"}已绑定其他文献，不能认领 / Already bound to another item`);
        }
    }

    async recoverBindingDocument(item, binding, action, inspection) {
        return this.withOperationLock(item.key, async () => {
            await this.reloadBindingsFromStorage();
            const stored = this.bindings[this.bindingKey(item.key)] || binding;
            if (stored.parentDocId !== inspection.originalParentDocId || stored.noteDocId !== inspection.originalNoteDocId) return stored;
            const next = { ...stored };
            if (action === "rebuild-note") {
                if (inspection.noteExists) throw new Error("已有 Note 可重新绑定，请选择重新绑定而不是新建");
                if (!inspection.boundParentExists) throw new Error("论文页不存在，请先恢复论文页");
                next.parentDocId = inspection.parentDocId;
                next.noteDocId = await this.request("/api/filetree/createDocWithMd", {
                    notebook: this.settings.notebook,
                    path: inspection.notePath,
                    markdown: ""
                });
                await this.request("/api/block/updateBlock", {
                    dataType: "markdown",
                    data: this.initialNoteMarkdown(item, next.noteDocId),
                    id: next.noteDocId
                });
            } else if (action === "rebind-note") {
                if (!inspection.boundParentExists) this.assertRecoveryClaim(item, inspection.parentDocId, inspection.parentAttrs, "paper");
                this.assertRecoveryClaim(item, inspection.noteDocId, inspection.noteAttrs, "note");
                next.parentDocId = inspection.parentDocId;
                next.noteDocId = inspection.noteDocId;
            } else if (action === "rebuild-paper") {
                const parentPath = inspection.parentExists ? `${inspection.parentPath} [${item.key}]` : inspection.parentPath;
                next.parentDocId = await this.request("/api/filetree/createDocWithMd", {
                    notebook: this.settings.notebook,
                    path: parentPath,
                    markdown: ""
                });
                next.noteDocId = await this.request("/api/filetree/createDocWithMd", {
                    notebook: this.settings.notebook,
                    path: `${parentPath}/Note`,
                    markdown: ""
                });
                await this.request("/api/block/updateBlock", {
                    dataType: "markdown",
                    data: this.initialNoteMarkdown(item, next.noteDocId),
                    id: next.noteDocId
                });
                await this.writeHomepage(item, next, await this.homepageMarkdown(item, next.noteDocId));
                next.path = parentPath;
            } else if (action === "rebind-paper") {
                this.assertRecoveryClaim(item, inspection.parentDocId, inspection.parentAttrs, "paper");
                next.parentDocId = inspection.parentDocId;
                next.path = inspection.parentPath;
                if (inspection.noteExists) {
                    this.assertRecoveryClaim(item, inspection.noteDocId, inspection.noteAttrs, "note");
                    next.noteDocId = inspection.noteDocId;
                } else {
                    next.noteDocId = await this.request("/api/filetree/createDocWithMd", {
                        notebook: this.settings.notebook,
                        path: inspection.notePath,
                        markdown: ""
                    });
                    await this.request("/api/block/updateBlock", {
                        dataType: "markdown",
                        data: this.initialNoteMarkdown(item, next.noteDocId),
                        id: next.noteDocId
                    });
                }
            } else {
                throw new Error(`未知恢复操作：${action}`);
            }
            await this.saveBinding(next);
            Object.assign(binding, next);
            return binding;
        });
    }

    openBindingRecovery(item, binding, inspection) {
        return new Promise((resolve) => {
            const dialog = new Dialog({
                title: inspection.recoveryMode === "note" ? `恢复 Note / ${itemTitle(item)}` : `恢复论文笔记 / ${itemTitle(item)}`,
                content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body"><p class="siyuan-plugin-zotero-notes__hint"></p><p class="siyuan-plugin-zotero-notes__path"></p><p class="siyuan-plugin-zotero-notes__error" role="alert"></p></div><div class="b3-dialog__action" data-recovery-actions></div>`,
                width: "min(560px, calc(100vw - 24px))",
                destroyCallback: () => resolve({ status: "cancelled" })
            });
            this.prepareDialog(dialog);
            dialog.element.querySelector(".siyuan-plugin-zotero-notes__hint").textContent = inspection.recoveryMode === "note"
                ? "原 Note 未找到。可以创建新 Note，或重新绑定同一路径下已有的 Note；不会修改 Zotero 子笔记。"
                : "原论文页未找到。可以重建论文页和 Note；已删除的正文无法由插件恢复。";
            dialog.element.querySelector(".siyuan-plugin-zotero-notes__path").textContent = inspection.recoveryMode === "note" ? inspection.notePath : inspection.parentPath;
            const actions = dialog.element.querySelector("[data-recovery-actions]");
            const add = (label, action, primary = false) => {
                const button = element("button", primary ? "b3-button b3-button--text" : "b3-button b3-button--outline", label);
                button.addEventListener("click", async () => {
                    button.disabled = true;
                    try {
                        const result = await this.recoverBindingDocument(item, binding, action, inspection);
                        this.recoveryRequired?.delete(item.key);
                        dialog.destroy();
                        await openTab({ app: this.app, doc: { id: result.noteDocId } });
                        resolve({ status: "recovered", ...result });
                    } catch (error) {
                        button.disabled = false;
                        dialog.element.querySelector(".siyuan-plugin-zotero-notes__error").textContent = errorMessage(error);
                    }
                });
                actions.append(button);
            };
            if (inspection.recoveryMode === "note") {
                if (inspection.noteExists) add("重新绑定现有 Note", "rebind-note", true);
                else add("重建 Note", "rebuild-note", true);
                const open = element("button", "b3-button b3-button--cancel", "打开论文页");
                open.addEventListener("click", async () => {
                    dialog.destroy();
                    await openTab({ app: this.app, doc: { id: inspection.parentDocId } });
                    resolve({ status: "opened-parent", parentDocId: inspection.parentDocId, noteDocId: binding.noteDocId });
                });
                actions.append(open);
            } else {
                add("重建论文页和 Note", "rebuild-paper", true);
                if (inspection.parentExists) add("绑定到现有同名论文页", "rebind-paper");
            }
            const cancel = element("button", "b3-button b3-button--cancel", this.t("cancel"));
            cancel.addEventListener("click", () => {
                dialog.destroy();
                resolve({ status: "cancelled" });
            });
            actions.append(cancel);
        });
    }

    async createOrOpenExclusive(item, options = {}) {
        const shouldOpenTab = options.openTab !== false;
        await this.reloadBindingsFromStorage();
        const existing = this.bindings[this.bindingKey(item.key)];
        if (existing?.parentDocId) {
            const inspection = await this.inspectBindingDocuments(existing, item);
            if (inspection.boundParentExists && inspection.boundNoteExists) {
                if (shouldOpenTab) {
                    const openNote = options.openTarget === "note";
                    if (openNote) {
                        try {
                            await this.syncReadingProgress(item.key, { item, serverID: existing.serverID });
                        } catch {}
                        await openTab({ app: this.app, doc: { id: existing.noteDocId } });
                    } else {
                        try {
                            await this.refreshHomepage(item, { fresh: true, notify: false });
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                        }
                        await openTab({ app: this.app, doc: { id: existing.parentDocId } });
                    }
                }
                return { parentDocId: existing.parentDocId, noteDocId: existing.noteDocId, path: existing.path || inspection.parentPath };
            }
            this.recoveryRequired?.add(item.key);
            if (shouldOpenTab) return this.openBindingRecovery(item, existing, inspection);
            return { status: "recovery-required", inspection };
        }
        if (!this.settings.notebook) {
            showMessage(this.t("selectNotebook"));
            this.openSetting();
            return { status: "failed" };
        }
        const binding = existing || {
            serverID: this.library.serverID,
            itemKey: item.key,
            parentDocId: "",
            noteDocId: "",
            noteKey: "",
            library: this.settings.defaultPaperLibrary || DEFAULT_SETTINGS.defaultPaperLibrary
        };
        let path = "";
        if (!binding.parentDocId) {
            const root = await this.ensureRoot();
            let title = safeDocumentTitle(itemTitle(item), item.key);
            path = `${root.path}/${title}`;
            const existingIDs = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path });
            if (existingIDs?.length) {
                title = `${title} [${item.key}]`;
                path = `${root.path}/${title}`;
            }
            binding.parentDocId = await this.request("/api/filetree/createDocWithMd", {
                notebook: this.settings.notebook,
                path,
                markdown: ""
            });
            await this.saveBinding(binding);
            await this.migrateReadingStateToDoc(binding);
        } else {
            path = await this.request("/api/filetree/getHPathByID", { id: binding.parentDocId });
        }
        if (!binding.noteDocId) {
            const notePath = `${path}/Note`;
            const noteIDs = await this.request("/api/filetree/getIDsByHPath", {
                notebook: this.settings.notebook,
                path: notePath
            });
            const isNewNote = !noteIDs?.length;
            binding.noteDocId = noteIDs?.length ? noteIDs[0] : await this.request("/api/filetree/createDocWithMd", {
                notebook: this.settings.notebook,
                path: notePath,
                markdown: ""
            });
            if (isNewNote) {
                await this.request("/api/block/updateBlock", {
                    dataType: "markdown",
                    data: this.initialNoteMarkdown(item, binding.noteDocId),
                    id: binding.noteDocId
                });
            }
        }
        try {
            await this.syncReadingProgress(item.key, { item, serverID: binding.serverID });
        } catch {}
        await this.writeHomepage(item, binding, await this.homepageMarkdown(item, binding.noteDocId));
        await this.applyDefaultPaperTags(binding.parentDocId);
        await this.saveBinding(binding);
        showMessage(this.t("noteCreated"));
        await this.recordActivity("note-created");
        if (shouldOpenTab) {
            const targetDocId = options.openTarget === "home" ? binding.parentDocId : binding.noteDocId;
            await openTab({ app: this.app, doc: { id: targetDocId } });
        }
        return { parentDocId: binding.parentDocId, noteDocId: binding.noteDocId, path };
    }

    async saveBinding(binding) {
        return this.withBindingsLock(async () => {
            const stored = await this.loadData("bindings.json");
            this.bindings = {
                ...this.bindings,
                ...(stored && typeof stored === "object" ? stored : {}),
                [this.bindingKey(binding.itemKey, binding.serverID)]: binding
            };
            await this.request("/api/attr/setBlockAttrs", {
                id: binding.parentDocId,
                attrs: {
                    [ATTR_SERVER]: binding.serverID,
                    [ATTR_ITEM]: binding.itemKey,
                    [ATTR_NOTE_DOC]: binding.noteDocId,
                    [ATTR_NOTE_KEY]: binding.noteKey || ""
                }
            });
            await this.saveData("bindings.json", this.bindings);
            this.render();
        });
    }

    templateItemContext(item, noteDocId) {
        const data = item?.data || {};
        const binding = this.bindings?.[this.bindingKey(item?.key || "")];
        return {
            title: itemTitle(item),
            authors: itemAuthors(item),
            year: itemYear(item),
            journal: data.publicationTitle || data.journalAbbreviation || data.conferenceName || data.bookTitle || "",
            DOI: data.DOI || data.doi || "",
            abstract: data.abstractNote || "",
            tags: (data.tags || []).map((tag) => tag.tag).filter(Boolean),
            noteLink: `[Note](siyuan://blocks/${noteDocId})`,
            homeLink: binding?.parentDocId ? `[论文首页](siyuan://blocks/${binding.parentDocId})` : "",
            itemKey: item?.key || "",
            itemType: data.itemType || "",
            url: data.url || "",
            volume: data.volume || "",
            issue: data.issue || "",
            pages: data.pages || "",
            publisher: data.publisher || "",
            language: data.language || ""
        };
    }

    templateFieldValue(context, path) {
        if (path === ".") return context.current;
        if (path.startsWith(".")) {
            const key = path.slice(1);
            if (!key) return context.current;
            if (context.current && typeof context.current === "object" && Object.hasOwn(context.current, key)) return context.current[key];
            return undefined;
        }
        if (!Object.hasOwn(context.root, path)) return undefined;
        return context.root[path];
    }

    templateEscape(value) {
        if (value === undefined || value === null) return "";
        if (typeof value === "object") return "";
        return markdownText(value);
    }

    renderSafeTemplate(template, item, noteDocId, extraContext = {}) {
        const root = { ...this.templateItemContext(item, noteDocId), ...(extraContext || {}) };
        const rawFields = new Set(["noteLink", "homeLink", "refreshButton", "editButton", "metadataTable", "attachmentTable", "tagList", "syncSummary"]);
        const rawRangeFields = new Set(["openLink", "selectLink", "siyuanLink", "importedLink"]);
        const renderNodes = (source, context) => {
            let output = "";
            let position = 0;
            while (position < source.length) {
                const start = source.indexOf("{{", position);
                if (start < 0) {
                    output += source.slice(position);
                    break;
                }
                output += source.slice(position, start);
                const finish = source.indexOf("}}", start + 2);
                if (finish < 0) {
                    // 未闭合的占位符直接丢弃，不把 "{{" 留在页面里，也不抛错。
                    break;
                }
                const nextOpen = source.indexOf("{{", start + 2);
                if (nextOpen >= 0 && nextOpen < finish) {
                    // 这个 "{{" 没有在下一个 "{{" 之前闭合：丢弃它并继续解析后面的标签，
                    // 不能让残缺占位符把后续的 {{range}} / {{if}} 吞掉。
                    position = nextOpen;
                    continue;
                }
                const expression = source.slice(start + 2, finish).trim();
                position = finish + 2;
                if (expression.startsWith("if ") || expression.startsWith("range ")) {
                    const kind = expression.startsWith("if ") ? "if" : "range";
                    const path = expression.slice(kind.length).trim();
                    let block;
                    try {
                        block = this.templateBlock(source, position, kind);
                    } catch {
                        // 缺少 {{end}} 等残缺块：跳过开标签，继续安全渲染后面的内容。
                        continue;
                    }
                    const value = this.templateFieldValue(context, path);
                    if (kind === "if") {
                        const truthy = Array.isArray(value) ? value.length > 0 : Boolean(value);
                        output += truthy ? renderNodes(block.truthy, context) : renderNodes(block.falsy, context);
                    } else {
                        const values = Array.isArray(value) ? value : [];
                        for (const current of values) {
                            output += renderNodes(block.truthy, { root: context.root, current });
                        }
                    }
                    position = block.next;
                } else if (expression) {
                    const value = this.templateFieldValue(context, expression);
                    const rangeKey = expression.startsWith(".") ? expression.slice(1) : "";
                    const raw = rawFields.has(expression) || rawRangeFields.has(rangeKey);
                    if (raw) output += typeof value === "string" ? value : "";
                    else output += this.templateEscape(value);
                }
            }
            return output;
        };
        return renderNodes(String(template || ""), { root });
    }

    templateBlock(source, start, kind) {
        let depth = 1;
        let elseIndex = -1;
        let elseEnd = -1;
        let position = start;
        while (position < source.length) {
            const startTag = source.indexOf("{{", position);
            if (startTag < 0) throw new Error(`模板缺少 {{end}}`);
            const finish = source.indexOf("}}", startTag + 2);
            if (finish < 0) throw new Error("模板表达式未闭合");
            const nextOpen = source.indexOf("{{", startTag + 2);
            if (nextOpen >= 0 && nextOpen < finish) {
                position = nextOpen;
                continue;
            }
            const expression = source.slice(startTag + 2, finish).trim();
            if (/^(?:if|range)\s/.test(expression)) depth++;
            if (expression === "else" && depth === 1 && elseIndex < 0) {
                elseIndex = startTag;
                elseEnd = finish + 2;
            }
            if (expression === "end") {
                depth--;
                if (depth === 0) {
                    return {
                        truthy: source.slice(start, elseIndex >= 0 ? elseIndex : startTag),
                        falsy: elseIndex >= 0 ? source.slice(elseEnd, startTag) : "",
                        next: finish + 2
                    };
                }
            }
            position = finish + 2;
        }
        throw new Error(`模板缺少 {{end}}`);
    }

    initialNoteMarkdown(item, noteDocId) {
        const template = typeof this.settings?.noteTemplate === "string" ? this.settings.noteTemplate : DEFAULT_SETTINGS.noteTemplate;
        return this.renderSafeTemplate(template, item, noteDocId);
    }

    homeTemplate() {
        const template = typeof this.settings?.homeTemplate === "string" ? this.settings.homeTemplate : "";
        return template.trim() ? template : DEFAULT_HOME_TEMPLATE;
    }

    async homepageMarkdown(item, noteDocId) {
        const extras = await this.homeTemplateExtras(item, noteDocId);
        const rendered = this.renderSafeTemplate(this.homeTemplate(), item, noteDocId, extras).trim();
        if (rendered) return rendered + "\n";
        const fallback = this.renderSafeTemplate(DEFAULT_HOME_TEMPLATE, item, noteDocId, extras).trim();
        return (fallback || `# ${markdownText(itemTitle(item))}`) + "\n";
    }

    async attachmentFileFacts(attachment, isPdf) {
        if (!this.isFileAttachment(attachment)) return {};
        try {
            const result = await this.zoteroRequest(`${USER_PREFIX}/items/${attachment.key}/file/view/url`);
            const filePath = filePathFromZoteroUrl(cleanText(result?.data));
            if (!filePath) return {};
            const fs = this.nodeRequire("fs");
            const stats = fs.statSync(filePath);
            const size = Number(stats.size) || 0;
            let pages = 0;
            if (isPdf && size > 0) {
                const cacheKey = `${attachment.key}:${size}:${Number(stats.mtimeMs) || 0}`;
                this.pdfPageCache ||= new Map();
                if (this.pdfPageCache.has(cacheKey)) pages = this.pdfPageCache.get(cacheKey);
                else {
                    try {
                        pages = pdfPageCountFromBytes(fs.readFileSync(filePath));
                        if (this.pdfPageCache.size > 200) this.pdfPageCache.clear();
                        this.pdfPageCache.set(cacheKey, pages);
                    } catch {
                        pages = 0;
                    }
                }
            }
            return { filePath, size, pages, modified: Number(stats.mtimeMs) || 0 };
        } catch (error) {
            if (error?.name === "AbortError") throw error;
            return {};
        }
    }

    async attachmentHomeEntries(item) {
        const ledger = await this.attachmentLedgerData();
        const ledgerEntries = ledger?.entries || {};
        const serverID = this.library?.serverID || "";
        const itemKey = item?.key || "";
        const attachments = Array.isArray(item?.attachments) ? item.attachments : [];
        const rows = await Promise.all(attachments.map(async (attachment) => {
            const data = attachment?.data || {};
            const key = cleanText(attachment?.key || data.key);
            const filename = cleanText(data.filename) || cleanText(data.title) || key;
            const title = cleanText(data.title) || filename;
            const contentType = cleanText(data.contentType);
            const isPdf = contentType === "application/pdf" || /\.pdf$/i.test(filename);
            const facts = await this.attachmentFileFacts(attachment, isPdf);
            const ledgerEntry = ledgerEntries[this.attachmentLedgerKey(itemKey, key, serverID)] || null;
            const imported = !!ledgerEntry?.assetPath;
            const translated = ledgerEntry?.translation === true || isTranslationFilename(`${data.title || ""} ${data.filename || ""}`);
            const importedLink = imported ? attachmentMarkdownLink(ledgerEntry.assetPath, ledgerEntry.filename || filename) : "";
            const sizeText = facts.size ? formatByteSize(facts.size) : "-";
            const pagesText = facts.pages ? String(facts.pages) : "-";
            const openLink = isPdf && this.isFileAttachment(attachment) ? `[打开](zotero://open-pdf/library/items/${key})` : "-";
            return {
                key,
                title,
                filename,
                type: contentType || (isPdf ? "application/pdf" : "-"),
                typeText: contentType ? contentType.replace(/^application\//, "").toUpperCase() : (isPdf ? "PDF" : "-"),
                linkMode: cleanText(data.linkMode),
                size: Number(facts.size) || 0,
                sizeText,
                pages: Number(facts.pages) || 0,
                pagesText,
                imported,
                importedText: imported ? "已导入" : "未导入",
                importedPath: imported ? ledgerEntry.assetPath : "",
                importedAt: imported ? Number(ledgerEntry.importedAt) || 0 : 0,
                importedLink,
                siyuanLink: importedLink || "-",
                openLink,
                selectLink: `[选中](zotero://select/library/items/${key})`,
                translated,
                translatedText: translated ? "已翻译 / 译稿" : "未翻译"
            };
        }));
        const importedCount = rows.filter((row) => row.imported).length;
        const ledgerTranslated = Object.entries(ledgerEntries).some(([entryKey, entry]) => (
            (entry.itemKey === itemKey || entryKey.includes(`:${itemKey}:`))
            && (entry.translation === true || /:translation:/.test(entry.attachmentKey || entryKey))
        ));
        const jobTranslated = this.translationJobs?.get?.(itemKey)?.status === "completed";
        const translated = ledgerTranslated || jobTranslated || rows.some((row) => row.translated);
        return { rows, attachmentCount: rows.length, importedCount, translated };
    }

    metadataTableMarkdown(item, info, readState = null) {
        const data = item?.data || {};
        const state = readState || this.readStateFor(item?.key);
        const journal = data.publicationTitle || data.journalAbbreviation || data.conferenceName || data.bookTitle || "";
        const lines = [
            `> - **标题：**  ${markdownText(itemTitle(item))}`,
            `> - **作者：**  ${markdownText(itemAuthors(item))}`,
            `> - **年份：**  ${markdownText(itemYear(item))}`,
            `> - **期刊：**  ${markdownText(journal)}`,
            `> - **DOI：**  ${markdownText(data.DOI || data.doi || "")}`
        ];
        if (cleanText(data.itemType)) lines.push(`> - **类型：**  ${markdownText(data.itemType)}`);
        const volumeIssuePages = [
            data.volume ? `卷 ${data.volume}` : "",
            data.issue ? `期 ${data.issue}` : "",
            data.pages ? `页 ${data.pages}` : ""
        ].filter(Boolean).join(" · ");
        if (volumeIssuePages) lines.push(`> - **卷期页：**  ${markdownText(volumeIssuePages)}`);
        if (cleanText(data.url)) lines.push(`> - **链接：**  ${markdownText(data.url)}`);
        let citeKey = "";
        try { citeKey = this.citeKeyFor(item); } catch {}
        if (cleanText(citeKey)) lines.push(`> - **引用键：**  ${markdownText(citeKey)}`);
        lines.push(`> - **附件：**  ${info.attachmentCount} 个（已导入思源 ${info.importedCount}）`);
        lines.push(`> - **翻译：**  ${info.translated ? "已翻译" : "未翻译"}`);
        lines.push(`> - **${this.t("readStatus")}：**  ${markdownText(this.readStatusLabel(state))}`);
        const progressText = state?.progress === null || state?.progress === undefined ? this.t("readProgressUnset") : `${state.progress}%`;
        lines.push(`> - **${this.t("readProgress")}：**  ${markdownText(progressText)}`);
        return lines.join("\n");
    }

    attachmentTableMarkdown(info) {
        // 思源原生 Markdown 表格不能由插件稳定设列宽：用短表头、短状态并精简列数来适配窄宽度。
        const lines = [
            "| 文件 | 大小 | 页数 | 状态 | Zotero | 思源 |",
            "| --- | --- | --- | --- | --- | --- |"
        ];
        if (!info.rows.length) {
            lines.push("| - | - | - | - | - | - |");
            return lines.join("\n");
        }
        info.rows.forEach((row) => {
            const label = row.filename || row.title || row.key || "-";
            const statuses = [row.importedText];
            if (row.translated) statuses.push("译稿");
            const zoteroCell = row.openLink !== "-" ? `${row.openLink} · ${row.selectLink}` : row.selectLink;
            const siyuanCell = row.imported && row.importedPath ? attachmentMarkdownLink(row.importedPath, "打开") : "-";
            lines.push(`| ${tableText(label)} | ${tableText(row.sizeText)} | ${tableText(row.pagesText)} | ${tableText(statuses.join(" · "))} | ${zoteroCell} | ${siyuanCell} |`);
        });
        return lines.join("\n");
    }

    async homeTemplateExtras(item) {
        const info = await this.attachmentHomeEntries(item);
        const data = item?.data || {};
        const tags = (data.tags || []).map((tag) => tag?.tag || tag).filter(Boolean);
        const readState = this.readStateFor(item?.key);
        const readStatus = readState.status || "";
        const readStatusText = this.readStatusLabel(readState);
        const readProgressText = readState.progress === null ? this.t("readProgressUnset") : `${readState.progress}%`;
        const readSummary = readState.progress === null ? readStatusText : `${readStatusText} · ${readProgressText}`;
        const syncSummary = `> - **附件：**  ${info.attachmentCount} 个（已导入思源 ${info.importedCount}）\n> - **翻译：**  ${info.translated ? "已翻译" : "未翻译"}`;
        return {
            attachments: info.rows,
            attachmentCount: info.attachmentCount,
            importedCount: info.importedCount,
            translated: info.translated,
            translatedText: info.translated ? "已翻译" : "未翻译",
            readStatus,
            readStatusText,
            readProgress: readState.progress === null ? "" : String(readState.progress),
            readProgressText,
            readSummary,
            metadataTable: this.metadataTableMarkdown(item, info, readState),
            attachmentTable: this.attachmentTableMarkdown(info),
            tagList: tags.map((tag) => `- ${markdownText(tag)}`).join("\n"),
            syncSummary,
            refreshButton: `[刷新](zotero-notes://refresh?item=${encodeURIComponent(item?.key || "")})`,
            editButton: `[编辑条目](zotero-notes://edit?item=${encodeURIComponent(item?.key || "")})`,
            updatedAt: formatLocalTimestamp(new Date())
        };
    }

    newBlockId() {
        const now = new Date();
        const timestamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
            .map((value, index) => String(value).padStart(index === 0 ? 4 : 2, "0")).join("");
        const random = new Uint32Array(1);
        crypto.getRandomValues(random);
        return `${timestamp}-${random[0].toString(36).padStart(7, "0").slice(-7)}`;
    }

    databaseSchema(includeUserColumns = false) {
        const columns = [
            ["title", "标题"],
            ["authors", "作者"],
            ["year", "年份"],
            ["journal", "期刊"],
            ["doi", "DOI"],
            ["tags", "标签"],
            ["url", "链接"],
            ["citekey", "引用键"]
        ];
        // 「所属项目」与「备注」由用户在数据库里维护，插件只建列、不回写。
        return includeUserColumns ? [...columns, ["project", this.t("projectColumn")], ["note", this.t("noteColumn")]] : columns;
    }

    databaseCellValue(field, item) {
        if (field === "tags") {
            return { type: "mSelect", mSelect: (item.data?.tags || []).map((tag, index) => ({ content: tag.tag, color: String(index % 14 + 1) })).filter((value) => value.content) };
        }
        if (field === "url") return { type: "url", url: { content: cleanText(item.data?.url) } };
        if (field === "citekey") return { type: "text", text: { content: this.citeKeyFor(item) } };
        const values = {
            title: itemTitle(item),
            authors: itemAuthors(item),
            year: itemYear(item),
            journal: item.data?.publicationTitle || item.data?.journalAbbreviation || item.data?.conferenceName || item.data?.bookTitle || "",
            doi: item.data?.DOI || item.data?.doi || ""
        };
        return { type: "text", text: { content: cleanText(values[field]) } };
    }

    databaseLibraryData(docId) {
        return this.request("/api/attr/getBlockAttrs", { id: docId }).then((attrs) => {
            const raw = attrs?.[ATTR_LIBRARY_DATA];
            if (!raw) return null;
            try {
                const data = JSON.parse(raw);
                if (!data.avID || !data.avBlockId) return null;
                return data;
            } catch {
                return null;
            }
        });
    }

    async ensurePaperDatabase(name = "") {
        const libraryName = cleanText(name) || this.settings.defaultPaperLibrary || DEFAULT_SETTINGS.defaultPaperLibrary;
        const root = await this.ensureRoot();
        const path = `${root.path}/${libraryName}`;
        const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path });
        const docId = ids?.[0] || await this.request("/api/filetree/createDocWithMd", {
            notebook: this.settings.notebook,
            path,
            markdown: ""
        });
        const existing = await this.databaseLibraryData(docId);
        if (existing) return { docId, name: libraryName, ...existing };
        const avID = this.newBlockId();
        const avBlockId = this.newBlockId();
        await this.request("/api/block/appendBlock", {
            dataType: "dom",
            data: `<div class="av" data-node-id="${avBlockId}" data-av-id="${avID}" data-type="NodeAttributeView" data-av-type="table"></div>`,
            parentID: docId
        });
        await this.request("/api/av/renderAttributeView", { id: avID, blockID: avBlockId, page: 1, pageSize: 100, query: "", groupPaging: {}, createIfNotExist: true });
        const fieldKeyIds = {};
        let previousKeyID = "";
        for (const [field, label] of this.databaseSchema(true)) {
            const keyID = this.newBlockId();
            const keyType = field === "tags" || field === "project" ? "mSelect" : field === "url" ? "url" : "text";
            await this.request("/api/av/addAttributeViewKey", { avID, keyID, keyName: label, keyType, keyIcon: "", previousKeyID });
            fieldKeyIds[field] = keyID;
            previousKeyID = keyID;
        }
        await this.request("/api/attr/setBlockAttrs", {
            id: docId,
            attrs: { [ATTR_LIBRARY_DATA]: JSON.stringify({ avID, avBlockId, fieldKeyIds }) }
        });
        return { docId, name: libraryName, avID, avBlockId, fieldKeyIds };
    }

    async syncPaperDatabase(item, libraryName = "") {
        return this.withExclusiveLock(`${PLUGIN_NAME}:database`, async () => {
            const database = await this.ensurePaperDatabase(libraryName);
            let keyChanged = false;
            let previousKeyID = "";
            for (const [field, label] of this.databaseSchema()) {
                if (!database.fieldKeyIds[field]) {
                    const keyID = this.newBlockId();
                    await this.request("/api/av/addAttributeViewKey", {
                        avID: database.avID,
                        keyID,
                        keyName: label,
                        keyType: field === "tags" ? "mSelect" : field === "url" ? "url" : "text",
                        keyIcon: "",
                        previousKeyID
                    });
                    database.fieldKeyIds[field] = keyID;
                    keyChanged = true;
                }
                previousKeyID = database.fieldKeyIds[field];
            }
            if (keyChanged) {
                await this.request("/api/attr/setBlockAttrs", {
                    id: database.docId,
                    attrs: { [ATTR_LIBRARY_DATA]: JSON.stringify({ avID: database.avID, avBlockId: database.avBlockId, fieldKeyIds: database.fieldKeyIds }) }
                });
            }
            const paperDocId = this.bindings[this.bindingKey(item.key)]?.parentDocId || item.key;
            const binding = { avID: database.avID, blockIDs: [paperDocId] };
            let ids = await this.request("/api/av/getAttributeViewItemIDsByBoundIDs", binding);
            let itemID = ids?.[paperDocId];
            if (!itemID) {
                await this.request("/api/av/addAttributeViewBlocks", {
                    avID: database.avID,
                    blockID: database.avBlockId,
                    viewID: "",
                    groupID: "",
                    previousID: "",
                    srcs: [{ id: paperDocId, content: itemTitle(item), isDetached: false }],
                    ignoreDefaultFill: true
                });
                ids = await this.request("/api/av/getAttributeViewItemIDsByBoundIDs", binding);
                itemID = ids?.[paperDocId];
            }
            if (!itemID) throw new Error("Unable to bind the Zotero database row");
            for (const [field] of this.databaseSchema()) {
                await this.request("/api/av/setAttributeViewBlockAttr", {
                    avID: database.avID,
                    keyID: database.fieldKeyIds[field],
                    itemID,
                    value: this.databaseCellValue(field, item)
                });
            }
            return itemID;
        });
    }

    async syncAllPaperDatabases() {
        const errors = [];
        let synced = 0;
        for (const item of this.library.items) {
            const binding = this.bindings[this.bindingKey(item.key)];
            if (!binding?.parentDocId) continue;
            try {
                await this.syncPaperDatabase(item, binding.library || this.settings.defaultPaperLibrary);
                synced++;
            } catch (error) {
                errors.push(`${itemTitle(item)}：${errorMessage(error)}`);
            }
        }
        if (errors.length) this.notify(`部分数据库同步失败：${errors.slice(0, 3).join("；")}`, FAILURE_MESSAGE_MS);
        return { synced, errors };
    }

    async openPaperDatabase(name = "") {
        const database = await this.withExclusiveLock(`${PLUGIN_NAME}:database`, () => this.ensurePaperDatabase(name));
        await this.syncAllPaperDatabases();
        await openTab({ app: this.app, doc: { id: database.docId } });
        return database;
    }

    intakeCandidates() {
        // 用 dateAdded 判断「新增」：Zotero 的 version 在任何修改时都会递增，
        // 老文献被改过标签也会被当成新文献。
        const baseline = Date.parse(this.settings.lastIntakeTime || "") || 0;
        return this.library.items.filter((item) => {
            const added = Date.parse(item.data?.dateAdded || "");
            if (!Number.isFinite(added) || added <= baseline) return false;
            return !this.bindings[this.bindingKey(item.key)]?.parentDocId;
        });
    }

    async intakeNewPapers() {
        await this.refreshLibrary(false);
        const now = new Date().toISOString();
        if (!this.settings.lastIntakeTime) {
            // 首次使用时把基线设为当前时间，只提示此后新增的文献。
            await this.updateSettings({ lastIntakeTime: now });
            showMessage(this.t("intakeNone"));
            return { imported: 0, baseline: now };
        }
        const candidates = this.intakeCandidates();
        if (!candidates.length) {
            await this.updateSettings({ lastIntakeTime: now });
            showMessage(this.t("intakeNone"));
            return { imported: 0 };
        }
        const dialog = new Dialog({
            title: this.t("intakeTitle"),
            content: `<div class="b3-dialog__content"><div class="siyuan-plugin-zotero-notes__intake"></div><select class="b3-select fn__block" data-intake-library style="margin-top:12px;"></select></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${this.t("cancel")}</button><div class="fn__space"></div><button class="b3-button b3-button--text" data-intake-confirm>${this.t("intakeConfirm")}</button></div>`,
            width: "560px"
        });
        this.prepareDialog(dialog);
        const list = dialog.element.querySelector(".siyuan-plugin-zotero-notes__intake");
        const select = dialog.element.querySelector("[data-intake-library]");
        (this.settings.paperLibraries || []).forEach((name) => {
            const option = document.createElement("option");
            option.value = name;
            option.textContent = name;
            select.append(option);
        });
        select.value = this.settings.defaultPaperLibrary;
        candidates.slice(0, 50).forEach((item) => {
            const row = element("label", "siyuan-plugin-zotero-notes__citation-choice");
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = true;
            box.dataset.itemKey = item.key;
            const text = element("span", "", `${itemTitle(item)} · ${itemAuthors(item) || item.key}`);
            row.append(box, text);
            list.append(row);
        });
        if (candidates.length > 50) list.append(element("div", "siyuan-plugin-zotero-notes__settings-hint", `仅显示前 50 条，共 ${candidates.length} 条`));
        dialog.element.querySelector(".b3-button--cancel").addEventListener("click", () => dialog.destroy());
        dialog.element.querySelector("[data-intake-confirm]").addEventListener("click", () => {
            const boxes = Array.from(list.querySelectorAll("input[type=checkbox]"));
            const keys = boxes.filter((box) => box.checked).map((box) => box.dataset.itemKey);
            const uncheckedKeys = boxes.filter((box) => !box.checked).map((box) => box.dataset.itemKey);
            const library = cleanText(select.value) || this.settings.defaultPaperLibrary;
            dialog.destroy();
            this.enqueue(async () => {
                const { imported, errors } = await this.intakePapers(keys, library);
                // 有条目失败时不推进基线，失败的文献下次仍会被列出。
                // 候选超过 50 条时只渲染前 50 条，剩余文献还没被处理，同样不能推进基线。
                if (!errors.length && candidates.length <= 50) {
                    // 只勾选了一部分时不能推进到 now：未勾选的候选 dateAdded 早于 now，会被永久丢弃。
                    const pending = uncheckedKeys
                        .map((key) => this.library.items.find((item) => item.key === key))
                        .filter(Boolean)
                        .map((item) => Date.parse(item.data?.dateAdded || ""))
                        .filter((added) => Number.isFinite(added));
                    const nextBaseline = pending.length ? new Date(Math.min(...pending) - 1).toISOString() : now;
                    await this.updateSettings({ lastIntakeTime: nextBaseline });
                }
                showMessage(errors.length
                    ? `${this.t("intakeDone")} ${imported}；失败 ${errors.length} 条：${errors.slice(0, 2).join("；")}`
                    : `${this.t("intakeDone")} ${imported}`, 8000);
            });
        });
        return { imported: 0, candidates: candidates.length };
    }

    async intakePapers(keys, library) {
        const target = cleanText(library) || this.settings.defaultPaperLibrary;
        let imported = 0;
        const errors = [];
        for (const key of keys) {
            const item = this.library.items.find((candidate) => candidate.key === key);
            if (!item) continue;
            try {
                const opened = await this.createOrOpen(item, { openTab: false });
                const binding = this.bindings[this.bindingKey(item.key)];
                // createOrOpen 在绑定文档缺失时只返回状态、不抛错（recovery-required 等），这类文献不能算已入库：
                // 不建数据库行、不推进基线，下一次仍会被列出。
                const status = opened && opened.status ? String(opened.status) : "";
                const parentDocId = (opened && opened.parentDocId) || (binding && binding.parentDocId) || "";
                if (status || !parentDocId) {
                    errors.push(`${itemTitle(item)}：${status || "未生成论文页文档"}`);
                    continue;
                }
                if (binding && binding.library !== target) {
                    binding.library = target;
                    await this.saveBinding(binding);
                }
                await this.syncPaperDatabase(item, target);
                imported++;
            } catch (error) {
                errors.push(`${itemTitle(item)}：${errorMessage(error)}`);
            }
        }
        return { imported, errors };
    }

    openLibraryManager() {
        const dialog = new Dialog({
            title: this.t("libraryManager"),
            content: `<div class="b3-dialog__content"><div data-library-list></div><div class="fn__flex" style="gap:8px;margin-top:12px;"><input class="b3-text-field fn__flex-1" data-library-name placeholder="${this.t("newLibrary")}"><button class="b3-button b3-button--outline" data-library-create>${this.t("newLibrary")}</button></div></div>`,
            width: "520px"
        });
        this.prepareDialog(dialog);
        const list = dialog.element.querySelector("[data-library-list]");
        const nameInput = dialog.element.querySelector("[data-library-name]");
        const render = () => {
            list.replaceChildren();
            (this.settings.paperLibraries || []).forEach((name) => {
                const row = element("div", "siyuan-plugin-zotero-notes__binding-issue");
                const isDefault = name === this.settings.defaultPaperLibrary;
                const label = element("strong", "", isDefault ? `${name}（${this.t("defaultLibrary")}）` : name);
                const actions = element("div", "fn__flex");
                actions.style.gap = "6px";
                const open = element("button", "b3-button b3-button--outline", this.t("openLibrary"));
                open.addEventListener("click", () => this.enqueue(async () => {
                    await this.openPaperDatabase(name);
                    dialog.destroy();
                }));
                const setDefault = element("button", "b3-button b3-button--outline", this.t("setDefaultLibrary"));
                setDefault.disabled = isDefault;
                setDefault.addEventListener("click", () => this.enqueue(async () => {
                    await this.updateSettings({ defaultPaperLibrary: name });
                    render();
                }));
                actions.append(open, setDefault);
                row.append(label, actions);
                list.append(row);
            });
        };
        dialog.element.querySelector("[data-library-create]").addEventListener("click", () => this.enqueue(async () => {
            const name = cleanText(nameInput.value);
            if (!name) return;
            await this.updateSettings({ paperLibraries: [...new Set([...(this.settings.paperLibraries || []), name])] });
            await this.ensurePaperDatabase(name);
            nameInput.value = "";
            render();
        }));
        render();
    }

    async removePaperFromLibrary(item, libraryName) {
        const binding = this.bindings[this.bindingKey(item.key)];
        const paperDocId = binding?.parentDocId || item.key;
        const root = await this.ensureRoot();
        const ids = await this.request("/api/filetree/getIDsByHPath", {
            notebook: this.settings.notebook,
            path: `${root.path}/${cleanText(libraryName)}`
        });
        const docId = ids?.[0];
        if (!docId) return false;
        const data = await this.databaseLibraryData(docId);
        if (!data) return false;
        const rows = await this.request("/api/av/getAttributeViewItemIDsByBoundIDs", { avID: data.avID, blockIDs: [paperDocId] });
        const rowID = rows?.[paperDocId];
        if (!rowID) return false;
        // srcIDs 要传数据库行 ID，传块 ID 会静默不删除。
        await this.request("/api/av/removeAttributeViewBlocks", { avID: data.avID, srcIDs: [rowID] });
        return true;
    }

    openMoveLibraryDialog(item) {
        const binding = this.bindings[this.bindingKey(item.key)];
        if (!binding?.parentDocId) return;
        const dialog = new Dialog({
            title: this.t("moveToLibrary"),
            content: `<div class="b3-dialog__content"><select class="b3-select fn__block" data-library-select></select></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${this.t("cancel")}</button><div class="fn__space"></div><button class="b3-button b3-button--text" data-library-confirm>${this.t("save")}</button></div>`,
            width: "420px"
        });
        this.prepareDialog(dialog);
        const select = dialog.element.querySelector("[data-library-select]");
        (this.settings.paperLibraries || []).forEach((name) => {
            const option = document.createElement("option");
            option.value = name;
            option.textContent = name;
            select.append(option);
        });
        select.value = binding.library || this.settings.defaultPaperLibrary;
        dialog.element.querySelector(".b3-button--cancel").addEventListener("click", () => dialog.destroy());
        dialog.element.querySelector("[data-library-confirm]").addEventListener("click", () => this.enqueue(async () => {
            const target = cleanText(select.value) || this.settings.defaultPaperLibrary;
            const previous = binding.library || this.settings.defaultPaperLibrary;
            if (previous !== target) await this.removePaperFromLibrary(item, previous);
            binding.library = target;
            await this.saveBinding(binding);
            await this.syncPaperDatabase(item, target);
            dialog.destroy();
            showMessage(`${itemTitle(item)} → ${target}`);
        }));
    }

    async metadataMarkdown(item, noteDocId) {
        const data = item.data || {};
        const attachments = await Promise.all((item.attachments || []).map(async (attachment) => {
            let path = "";
            try {
                const result = await this.zoteroRequest(`${USER_PREFIX}/items/${attachment.key}/file/view/url`);
                path = cleanText(result.data);
            } catch {}
            return { attachment, path };
        }));
        const lines = [];
        if (noteDocId) lines.push(`[Note](siyuan://blocks/${noteDocId})`, "");
        lines.push("# 基本信息", "");
        lines.push(`> - **标题：**  ${markdownText(itemTitle(item))}`);
        lines.push(`> - **作者：**  ${markdownText(itemAuthors(item))}`);
        lines.push(`> - **年份：**  ${markdownText(itemYear(item))}`);
        const journal = data.publicationTitle || data.journalAbbreviation || data.conferenceName || data.bookTitle || "";
        lines.push(`> - **期刊：**  ${markdownText(journal)}`);
        lines.push(`> - **DOI：**  ${markdownText(data.DOI || data.doi || "")}`);
        lines.push("", "## 概要", "", cleanText(data.abstractNote) || "", "", "## 标签", "");
        (data.tags || []).forEach((tag) => lines.push(`- ${markdownText(tag.tag)}`));
        lines.push("", "## 文件", "");
        lines.push("| 文件名 | 本地绝对路径 | 在 Zotero 中选中附件 | 在 Zotero 中直接打开 |");
        lines.push("| --- | --- | --- | --- |");
        attachments.forEach(({ attachment, path }) => {
            const name = cleanText(attachment.data?.title || attachment.data?.filename) || attachment.key;
            const local = path ? `[${markdownLinkText(name)}](${path})` : markdownText(attachment.data?.url || "");
            const select = `[选中](zotero://select/library/items/${attachment.key})`;
            const isPDF = attachment.data?.contentType === "application/pdf" || /\.pdf$/i.test(attachment.data?.filename || "");
            // 链接型附件（imported_url / linked_url）没有本地文件，zotero://open-pdf 会被 Zotero 静默拒绝，
            // 所以只有文件型附件才给「打开」链接；「选中」一列对所有附件照旧。
            const open = isPDF && this.isFileAttachment(attachment) ? `[打开](zotero://open-pdf/library/items/${attachment.key})` : "-";
            lines.push(`| ${tableText(name)} | ${local} | ${select} | ${open} |`);
        });
        if (!attachments.length) lines.push("| - | - | - | - |");
        return lines.join("\n");
    }

    async refreshMetadata(item, options = {}) {
        const result = await this.refreshHomepage(item, { fresh: true, notify: options.notify !== false });
        if (result?.status === "skipped") return;
        return result;
    }

    // ---- 条目写回（编辑）与永久删除 ----

    async itemTypeFieldNames(itemType) {
        const type = cleanText(itemType) || "journalArticle";
        this.itemTypeFieldCache ||= new Map();
        if (this.itemTypeFieldCache.has(type)) return this.itemTypeFieldCache.get(type);
        let fields = null;
        try {
            const result = await this.zoteroRequest(`/itemTypeFields?itemType=${encodeURIComponent(type)}`);
            const raw = result?.data;
            const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : null;
            if (list) {
                const names = list.map((entry) => cleanText(typeof entry === "string" ? entry : entry?.field || entry?.name)).filter(Boolean);
                if (names.length) fields = names;
            }
        } catch (error) {
            if (error?.name === "AbortError") throw error;
        }
        this.itemTypeFieldCache.set(type, fields);
        return fields;
    }

    itemEditFields(itemType, data, supportedFields) {
        return itemEditFieldSpecs(itemType, data, supportedFields);
    }

    async loadItemForEdit(item) {
        const key = cleanText(item?.key);
        if (!key) throw new Error(this.t("itemUnavailable"));
        let raw = null;
        try {
            const result = await this.zoteroRequest(`${USER_PREFIX}/items/${key}`);
            if (result?.data?.data) raw = result.data;
        } catch (error) {
            if (error?.name === "AbortError") throw error;
            throw new Error(`${this.t("editLoadFailed")}：${errorMessage(error)}`);
        }
        if (!raw?.data) throw new Error(this.t("itemUnavailable"));
        const data = { ...raw.data };
        const itemType = cleanText(data.itemType) || "journalArticle";
        const supported = await this.itemTypeFieldNames(itemType);
        const fields = this.itemEditFields(itemType, data, supported);
        const version = raw.version ?? item?.version ?? 0;
        return { item: raw, version, libraryID: raw.library?.id || "", itemType, data, fields };
    }

    applyItemToLibraryCache(item) {
        if (!item?.key || !this.library) return item;
        const items = Array.isArray(this.library.items) ? this.library.items : [];
        const index = items.findIndex((entry) => entry?.key === item.key);
        const attachments = Array.isArray(item.attachments) ? item.attachments : (index >= 0 ? items[index].attachments || [] : []);
        const next = { ...item, attachments, stale: false };
        if (index >= 0) items[index] = { ...items[index], ...next };
        else items.push(next);
        this.library.items = items;
        if (this.library.itemObjects && typeof this.library.itemObjects === "object") {
            this.library.itemObjects[item.key] = { ...(this.library.itemObjects[item.key] || {}), ...item, attachments: undefined };
        }
        return next;
    }

    async persistLibraryCache() {
        if (typeof this.saveData !== "function" || !this.library) return;
        await this.saveData("library-cache.json", {
            serverID: this.library.serverID,
            importedAt: this.library.importedAt,
            itemObjects: this.library.itemObjects || {},
            collectionObjects: this.library.collectionObjects || {}
        });
    }

    async refreshHomepageAfterChange(item) {
        if (typeof this.refreshHomepage !== "function") return { status: "skipped" };
        try {
            return await this.refreshHomepage(item, { notify: false, skipProgressSync: true });
        } catch (error) {
            if (error?.name === "AbortError") throw error;
            return { status: "failed", error: errorMessage(error) };
        }
    }

    // 写回条目字段：PATCH 只带改动过的字段，并强制附带 If-Unmodified-Since-Version。
    // 412 原样抛出给上层选择「重新加载最新数据」或「保留修改」，绝不无条件覆盖。
    async writeItemEdit(itemKey, version, patch) {
        const key = cleanText(itemKey);
        if (!key) throw new Error(this.t("itemUnavailable"));
        if (!patch || typeof patch !== "object" || !Object.keys(patch).length) return { status: "unchanged" };
        await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items/${key}`, {
            method: "PATCH",
            apiKey,
            serverID: this.library.serverID,
            headers: { "If-Unmodified-Since-Version": String(version) },
            body: patch
        }));
        let fresh = null;
        try {
            const result = await this.zoteroRequest(`${USER_PREFIX}/items/${key}`);
            if (result?.data?.data) fresh = result.data;
        } catch (error) {
            if (error?.name === "AbortError") throw error;
        }
        const cached = (this.library?.items || []).find((entry) => entry?.key === key) || null;
        const merged = fresh
            ? { ...fresh, attachments: cached?.attachments || [] }
            : { ...(cached || { key, data: {} }), version: Number(version) + 1, data: { ...(cached?.data || {}), ...patch } };
        const next = this.applyItemToLibraryCache(merged);
        await this.persistLibraryCache();
        await this.refreshHomepageAfterChange(next);
        if (typeof this.render === "function") this.render();
        return { status: "saved", item: next };
    }

    openItemEditDialog(item) {
        if (!item?.key) return null;
        const dialog = new Dialog({
            title: this.t("editItemTitle"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body siyuan-plugin-zotero-notes__edit-dialog-body">
                    <p class="siyuan-plugin-zotero-notes__meta" data-edit-loading>${escapeHTML(this.t("editLoading"))}</p>
                    <div class="siyuan-plugin-zotero-notes__edit-banner" data-edit-banner hidden></div>
                    <div class="siyuan-plugin-zotero-notes__edit-fields" data-edit-fields></div>
                </div>
                <div class="b3-dialog__action siyuan-plugin-zotero-notes__dialog-action">
                    <button class="b3-button b3-button--cancel" data-edit-cancel>${escapeHTML(this.t("cancel"))}</button>
                    <button class="b3-button b3-button--outline" data-edit-save disabled>${escapeHTML(this.t("save"))}</button>
                </div>`,
            width: "min(680px, calc(100vw - 24px))",
            height: "min(720px, calc(100dvh - 48px))"
        });
        this.prepareDialog(dialog);
        const loading = dialog.element.querySelector("[data-edit-loading]");
        const banner = dialog.element.querySelector("[data-edit-banner]");
        const fieldsHost = dialog.element.querySelector("[data-edit-fields]");
        const cancel = dialog.element.querySelector("[data-edit-cancel]");
        const save = dialog.element.querySelector("[data-edit-save]");
        if (cancel) cancel.addEventListener("click", () => dialog.destroy());
        const state = { dialog, itemKey: item.key, load: null, saving: false };
        const clearBanner = () => {
            if (!banner) return;
            banner.hidden = true;
            banner.innerHTML = "";
            banner.className = "siyuan-plugin-zotero-notes__edit-banner";
        };
        const revealBanner = () => {
            // 横幅在可滚动表单里：用户可能停在摘要等下方字段，提示出现后必须能直接看到。
            try { banner?.scrollIntoView?.({ block: "nearest" }); } catch {}
        };
        const showBanner = (kind, html) => {
            if (!banner) return;
            banner.className = `siyuan-plugin-zotero-notes__edit-banner siyuan-plugin-zotero-notes__edit-banner--${kind}`;
            banner.innerHTML = html;
            banner.hidden = false;
            revealBanner();
        };
        const fieldValue = (loaded, spec) => {
            if (spec.kind === "creators") return creatorsToText(loaded.data.creators);
            if (spec.kind === "tags") return tagsToText(loaded.data.tags);
            return String(loaded.data[spec.key] ?? "");
        };
        const renderForm = (loaded, overrides = null) => {
            state.load = loaded;
            if (fieldsHost) {
                fieldsHost.innerHTML = loaded.fields.map((spec) => {
                    const label = escapeHTML(this.t(spec.labelKey));
                    const controlId = `zotero-edit-${spec.key}`;
                    if (spec.kind === "textarea" || spec.kind === "creators") {
                        const hint = spec.kind === "creators" ? `<small class="siyuan-plugin-zotero-notes__edit-hint">${escapeHTML(this.t("editAuthorsHint"))}</small>` : "";
                        return `<label class="siyuan-plugin-zotero-notes__edit-field" for="${controlId}"><span class="siyuan-plugin-zotero-notes__edit-label">${label}</span><textarea id="${controlId}" class="b3-text-field siyuan-plugin-zotero-notes__edit-input siyuan-plugin-zotero-notes__edit-textarea" rows="${spec.kind === "creators" ? 4 : 6}" data-edit-field="${escapeHTML(spec.key)}"></textarea>${hint}</label>`;
                    }
                    const hint = spec.kind === "tags" ? `<small class="siyuan-plugin-zotero-notes__edit-hint">${escapeHTML(this.t("editTagsHint"))}</small>` : "";
                    return `<label class="siyuan-plugin-zotero-notes__edit-field" for="${controlId}"><span class="siyuan-plugin-zotero-notes__edit-label">${label}</span><input id="${controlId}" class="b3-text-field siyuan-plugin-zotero-notes__edit-input" type="text" data-edit-field="${escapeHTML(spec.key)}">${hint}</label>`;
                }).join("");
            }
            loaded.fields.forEach((spec) => {
                const control = dialog.element.querySelector(`[data-edit-field="${spec.key}"]`);
                if (!control) return;
                control.value = overrides && Object.prototype.hasOwnProperty.call(overrides, spec.key) ? overrides[spec.key] : fieldValue(loaded, spec);
            });
            const body = dialog.element.querySelector(".siyuan-plugin-zotero-notes__edit-dialog-body");
            if (body) body.scrollTop = 0;
            if (loading) loading.hidden = true;
            if (save) save.disabled = false;
        };
        const reloadLatest = () => {
            clearBanner();
            if (loading) {
                loading.hidden = false;
                loading.textContent = this.t("editLoading");
            }
            if (save) save.disabled = true;
            this.loadItemForEdit({ key: state.itemKey }).then((loaded) => {
                renderForm(loaded);
            }).catch((error) => {
                if (save) save.disabled = true;
                if (loading) {
                    loading.hidden = false;
                    loading.textContent = `${this.t("editLoadFailed")}：${errorMessage(error)}`;
                }
                showBanner("error", `<strong>${escapeHTML(this.t("editLoadFailed"))}</strong><div>${escapeHTML(errorMessage(error))}</div>`);
            });
        };
        const showConflict = () => {
            const versionText = state.load?.version ?? "";
            showBanner("conflict", `<strong>${escapeHTML(this.t("editConflictTitle"))}</strong><div>${escapeHTML(this.t("editConflictDetail"))}${versionText !== "" ? `（v${escapeHTML(String(versionText))}）` : ""}</div><div class="siyuan-plugin-zotero-notes__edit-banner-actions"><button type="button" class="b3-button b3-button--outline" data-edit-reload>${escapeHTML(this.t("editReloadLatest"))}</button><button type="button" class="b3-button b3-button--text" data-edit-keep>${escapeHTML(this.t("editKeepMine"))}</button></div>`);
            const reload = dialog.element.querySelector("[data-edit-reload]");
            if (reload) reload.addEventListener("click", () => { if (!state.saving) reloadLatest(); });
            const keep = dialog.element.querySelector("[data-edit-keep]");
            if (keep) keep.addEventListener("click", () => clearBanner());
        };
        const submit = async () => {
            if (state.saving || !state.load) return;
            const values = {};
            state.load.fields.forEach((spec) => {
                const control = dialog.element.querySelector(`[data-edit-field="${spec.key}"]`);
                values[spec.key] = control ? String(control.value ?? "") : "";
            });
            const patch = itemEditPatch(state.load, values);
            if (!Object.keys(patch).length) {
                showBanner("info", escapeHTML(this.t("editNoChanges")));
                return;
            }
            clearBanner();
            state.saving = true;
            if (save) save.disabled = true;
            try {
                const result = await this.writeItemEdit(state.itemKey, state.load.version, patch);
                dialog.destroy();
                if (result?.status === "saved") this.notify(this.t("itemSaved"), 3000);
            } catch (error) {
                state.saving = false;
                if (save) save.disabled = false;
                if (error?.status === 412) {
                    showConflict();
                    return;
                }
                showBanner("error", `<strong>${escapeHTML(this.t("editFailed"))}</strong><div>${escapeHTML(errorMessage(error))}</div>`);
                this.reportFailure(error);
            }
        };
        if (save) save.addEventListener("click", () => { submit(); });
        this.loadItemForEdit(item).then((loaded) => {
            renderForm(loaded);
        }).catch((error) => {
            if (loading) {
                loading.hidden = false;
                loading.textContent = `${this.t("editLoadFailed")}：${errorMessage(error)}`;
            }
            showBanner("error", `<strong>${escapeHTML(this.t("editLoadFailed"))}</strong><div>${escapeHTML(errorMessage(error))}</div>`);
        });
        return dialog;
    }

    itemDeleteChildSummary(item) {
        const key = item?.key;
        const objects = this.library?.itemObjects && typeof this.library.itemObjects === "object" ? Object.values(this.library.itemObjects) : [];
        const children = objects.filter((entry) => entry?.data?.parentItem === key);
        const attachments = children.filter((entry) => entry?.data?.itemType === "attachment").length;
        const notes = children.filter((entry) => entry?.data?.itemType === "note").length;
        const cachedAttachments = Array.isArray(item?.attachments) ? item.attachments.length : 0;
        return {
            attachments: Math.max(attachments, cachedAttachments),
            notes,
            total: Math.max(children.length, attachments + notes, cachedAttachments)
        };
    }

    // Zotero 本地 DELETE 是永久删除、不进回收站；版本头同样必须带上，避免删掉别人刚改过的条目。
    async deleteItemFromZotero(item) {
        const key = cleanText(item?.key);
        if (!key) throw new Error(this.t("itemUnavailable"));
        let version = item?.version;
        let fresh = null;
        const detail = await this.zoteroRequest(`${USER_PREFIX}/items/${key}`);
        if (detail?.data?.data) fresh = detail.data;
        if (fresh?.version !== undefined) version = fresh.version;
        if (version === undefined || version === null) version = this.library?.itemObjects?.[key]?.version;
        if (version === undefined || version === null) throw new Error(this.t("deleteMissingVersion"));
        await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items/${key}`, {
            method: "DELETE",
            apiKey,
            serverID: this.library.serverID,
            headers: { "If-Unmodified-Since-Version": String(version) }
        }));
        const cachedItem = (this.library?.items || []).find((entry) => entry?.key === key)
            || { ...(fresh || {}), ...item, data: { ...(item?.data || {}), ...(fresh?.data || {}) } };
        const title = itemTitle(cachedItem);
        this.library.items = (this.library.items || []).filter((entry) => entry?.key !== key);
        if (this.library.itemObjects && typeof this.library.itemObjects === "object") {
            Object.keys(this.library.itemObjects).forEach((objectKey) => {
                const entry = this.library.itemObjects[objectKey];
                if (objectKey === key || entry?.data?.parentItem === key) delete this.library.itemObjects[objectKey];
            });
        }
        if (this.selectedItems?.delete) this.selectedItems.delete(key);
        await this.persistLibraryCache();
        const binding = this.bindings?.[this.bindingKey(key)];
        if (binding) {
            binding.stale = true;
            binding.zoteroDeleted = true;
            if (typeof this.saveData === "function") await this.saveData("bindings.json", this.bindings);
            if (binding.parentDocId && typeof this.writeHomepage === "function" && typeof this.homepageMarkdown === "function") {
                try {
                    const notice = `> **${this.t("deletedHomepageNotice")}**：${this.t("deletedHomepageDetail")}`;
                    const markdown = await this.homepageMarkdown(cachedItem, binding.noteDocId);
                    await this.writeHomepage(cachedItem, binding, `${notice}\n\n${markdown}`);
                } catch (error) {
                    if (error?.name === "AbortError") throw error;
                }
            }
        }
        if (typeof this.render === "function") this.render();
        return { status: "deleted", itemKey: key, title, bindingKept: !!binding, parentDocId: binding?.parentDocId || "", noteDocId: binding?.noteDocId || "" };
    }

    openDeleteItemDialog(target, options = {}) {
        const source = Array.isArray(target) ? target : [target];
        const items = [];
        const seen = new Set();
        source.forEach((entry) => {
            if (!entry?.key || seen.has(entry.key)) return;
            seen.add(entry.key);
            items.push(entry);
        });
        if (!items.length) return null;
        const single = items.length === 1;
        const first = items[0];
        const title = itemTitle(first);
        const count = items.length;
        const summary = items.reduce((total, entry) => {
            const one = this.itemDeleteChildSummary(entry);
            return {
                attachments: total.attachments + one.attachments,
                notes: total.notes + one.notes,
                total: total.total + one.total
            };
        }, { attachments: 0, notes: 0, total: 0 });
        const childText = summary.total
            ? this.t("deleteChildrenKnown").replace("{attachments}", String(summary.attachments)).replace("{notes}", String(summary.notes))
            : this.t("deleteChildrenUnknown");
        let phrase = single
            ? String(title).trim()
            : this.t("deleteBatchConfirmPhrase").replace("{count}", String(count));
        const targetBlock = single
            ? `<div class="siyuan-plugin-zotero-notes__delete-item">
                    <span class="siyuan-plugin-zotero-notes__edit-label">${escapeHTML(this.t("deleteTargetItem"))}</span>
                    <strong>${escapeHTML(title)}</strong> <span class="siyuan-plugin-zotero-notes__meta">${escapeHTML(first.key)}</span>
                </div>`
            : `<div class="siyuan-plugin-zotero-notes__delete-items">
                    <div class="siyuan-plugin-zotero-notes__edit-label" data-delete-target-count>${escapeHTML(this.t("deleteBatchTarget").replace("{count}", String(count)))}</div>
                    <ul class="siyuan-plugin-zotero-notes__delete-list" data-delete-target-list>
                        ${items.map((entry) => `<li data-delete-target-key="${escapeHTML(entry.key)}"><strong>${escapeHTML(itemTitle(entry))}</strong> <span class="siyuan-plugin-zotero-notes__meta">${escapeHTML(entry.key)}</span></li>`).join("")}
                    </ul>
                </div>`;
        const confirmCheck = single
            ? this.t("deleteConfirmCheck")
            : this.t("deleteBatchConfirmCheck").replace("{count}", String(count));
        const confirmLabel = single
            ? this.t("deleteConfirmTitleLabel")
            : this.t("deleteBatchConfirmTitleLabel").replace("{phrase}", phrase);
        const dialog = new Dialog({
            title: this.t("deleteItemTitle"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body siyuan-plugin-zotero-notes__delete-dialog-body">
                    <div class="siyuan-plugin-zotero-notes__delete-warning">
                        <strong>${escapeHTML(this.t("deletePermanentTitle"))}</strong>
                        <p>${escapeHTML(this.t("deletePermanentDetail"))}</p>
                        <p>${escapeHTML(this.t("deleteKeepsSiyuan"))}</p>
                    </div>
                    ${targetBlock}
                    <p class="siyuan-plugin-zotero-notes__delete-children">${escapeHTML(childText)}</p>
                    <label class="siyuan-plugin-zotero-notes__delete-check">
                        <input type="checkbox" data-delete-confirm-check>
                        <span data-delete-confirm-check-label>${escapeHTML(confirmCheck)}</span>
                    </label>
                    <label class="siyuan-plugin-zotero-notes__edit-field">
                        <span class="siyuan-plugin-zotero-notes__edit-label" data-delete-confirm-title-label>${escapeHTML(confirmLabel)}</span>
                        <input class="b3-text-field siyuan-plugin-zotero-notes__edit-input" type="text" data-delete-confirm-title autocomplete="off" placeholder="${escapeHTML(phrase)}">
                    </label>
                    <div class="siyuan-plugin-zotero-notes__edit-banner" data-delete-banner hidden></div>
                </div>
                <div class="b3-dialog__action siyuan-plugin-zotero-notes__dialog-action">
                    <button class="b3-button b3-button--cancel" data-delete-cancel>${escapeHTML(this.t("cancel"))}</button>
                    <button class="b3-button siyuan-plugin-zotero-notes__delete-confirm" data-delete-confirm-button disabled>${escapeHTML(this.t("deleteConfirmButton"))}</button>
                </div>`,
            width: "min(600px, calc(100vw - 24px))"
        });
        this.prepareDialog(dialog);
        const check = dialog.element.querySelector("[data-delete-confirm-check]");
        const titleInput = dialog.element.querySelector("[data-delete-confirm-title]");
        const cancel = dialog.element.querySelector("[data-delete-cancel]");
        const confirm = dialog.element.querySelector("[data-delete-confirm-button]");
        const banner = dialog.element.querySelector("[data-delete-banner]");
        const targetCount = dialog.element.querySelector("[data-delete-target-count]");
        const targetList = dialog.element.querySelector("[data-delete-target-list]");
        const checkLabel = dialog.element.querySelector("[data-delete-confirm-check-label]");
        const titleLabel = dialog.element.querySelector("[data-delete-confirm-title-label]");
        // blocked：412 冲突或部分删除后按钮必须保持不可点，直到用户取消并重新打开确认最新版本。
        const state = { busy: false, blocked: false };
        const satisfied = () => !!check?.checked && String(titleInput?.value || "").trim() === String(phrase);
        const syncButton = () => {
            if (!confirm) return;
            confirm.disabled = state.busy || state.blocked || !satisfied();
            confirm.textContent = state.busy ? this.t("deleteRunning") : this.t("deleteConfirmButton");
        };
        const showError = (message, heading = this.t("deleteFailed")) => {
            if (!banner) return;
            banner.className = "siyuan-plugin-zotero-notes__edit-banner siyuan-plugin-zotero-notes__edit-banner--error";
            banner.innerHTML = `<strong>${escapeHTML(heading)}</strong><div>${escapeHTML(message)}</div>`;
            banner.hidden = false;
            try { banner.scrollIntoView?.({ block: "nearest" }); } catch {}
        };
        check?.addEventListener("change", syncButton);
        titleInput?.addEventListener("input", syncButton);
        cancel?.addEventListener("click", () => dialog.destroy());
        confirm?.addEventListener("click", () => {
            if (state.busy || state.blocked || !satisfied()) return;
            state.busy = true;
            syncButton();
            if (banner) banner.hidden = true;
            const run = async () => {
                const deleted = [];
                let failure = null;
                for (const entry of items) {
                    if (!single && confirm) confirm.textContent = `${this.t("deleteRunning")} ${deleted.length + 1}/${count}`;
                    try {
                        const result = await this.deleteItemFromZotero(entry);
                        deleted.push({ entry, result });
                    } catch (error) {
                        failure = { entry, error };
                        break;
                    }
                }
                return { deleted, failure };
            };
            run().then(({ deleted, failure }) => {
                const deletedKeys = deleted.map((entry) => entry.entry.key);
                if (!failure) {
                    state.busy = false;
                    dialog.destroy();
                    if (single) this.notify(`${this.t("itemDeleted")}：${title}`, 4000);
                    else this.notify(this.t("deleteBatchDeleted").replace("{count}", String(count)), 4000);
                    if (typeof options.onDeleted === "function") {
                        try { options.onDeleted({ items, keys: deletedKeys }); } catch {}
                    }
                    return;
                }
                state.busy = false;
                if (failure.error?.status === 412 || deletedKeys.length) state.blocked = true;
                const message = failure.error?.status === 412 ? this.t("deleteConflict") : errorMessage(failure.error);
                const failedTitle = itemTitle(failure.entry);
                if (deletedKeys.length) {
                    // 部分成功后，弹窗只保留尚未删除的条目，清空确认输入并继续保持禁用，避免旧的数量/标题与后台列表矛盾。
                    const deletedSet = new Set(deletedKeys);
                    const remainingCount = Math.max(1, items.length - deletedKeys.length);
                    if (targetCount) targetCount.textContent = this.t("deleteBatchTarget").replace("{count}", String(remainingCount));
                    if (targetList) {
                        const listRows = targetList.children ? Array.from(targetList.children) : [];
                        listRows.forEach((row) => {
                            const rowKey = row?.dataset?.deleteTargetKey || row?.getAttribute?.("data-delete-target-key") || "";
                            if (!deletedSet.has(rowKey)) return;
                            if (typeof row.remove === "function") row.remove();
                            else if (Array.isArray(targetList.children)) targetList.children = targetList.children.filter((child) => child !== row);
                        });
                    }
                    phrase = this.t("deleteBatchConfirmPhrase").replace("{count}", String(remainingCount));
                    if (checkLabel) checkLabel.textContent = this.t("deleteBatchConfirmCheck").replace("{count}", String(remainingCount));
                    if (titleLabel) titleLabel.textContent = this.t("deleteBatchConfirmTitleLabel").replace("{phrase}", phrase);
                    if (titleInput) {
                        titleInput.value = "";
                        titleInput.setAttribute("placeholder", phrase);
                    }
                    if (check) check.checked = false;
                }
                syncButton();
                if (deletedKeys.length && typeof options.onDeleted === "function") {
                    try { options.onDeleted({ items: deleted.slice().map((entry) => entry.entry), keys: deletedKeys }); } catch {}
                }
                if (deletedKeys.length) {
                    const partialMessage = this.t("deletePartialFailure")
                        .replace("{deleted}", () => String(deletedKeys.length))
                        .replace("{title}", () => failedTitle)
                        .replace("{key}", () => failure.entry.key)
                        .replace("{reason}", () => message);
                    showError(partialMessage, this.t("deletePartialTitle"));
                    this.notify(partialMessage, FAILURE_MESSAGE_MS);
                    return;
                }
                showError(message);
                this.reportFailure(failure.error);
            }).catch((error) => {
                state.busy = false;
                syncButton();
                showError(errorMessage(error));
                this.reportFailure(error);
            });
        });
        syncButton();
        return dialog;
    }

    async resourceAttachmentRows() {
        const ledger = await this.attachmentLedgerData();
        const entries = ledger?.entries || {};
        const serverID = this.library?.serverID || "";
        const rows = [];
        for (const item of (this.library?.items || [])) {
            if (!item?.key) continue;
            for (const attachment of (item.attachments || [])) {
                const data = attachment?.data || {};
                const attachmentKey = cleanText(attachment?.key || data.key);
                if (!attachmentKey) continue;
                const ledgerEntry = entries[this.attachmentLedgerKey(item.key, attachmentKey, serverID)] || null;
                const filename = cleanText(data.filename) || cleanText(data.title) || attachmentKey;
                const contentType = cleanText(data.contentType);
                const isPdf = contentType === "application/pdf" || /\.pdf$/i.test(filename);
                const imported = !!ledgerEntry?.assetPath;
                const translated = ledgerEntry?.translation === true || isTranslationFilename(`${data.title || ""} ${data.filename || ""}`);
                rows.push({
                    key: `${item.key}:${attachmentKey}`,
                    attachmentKey,
                    itemKey: item.key,
                    itemTitle: itemTitle(item),
                    title: cleanText(data.title) || filename,
                    filename,
                    typeText: contentType ? contentType.replace(/^application\//, "").toUpperCase() : (isPdf ? "PDF" : ""),
                    isFile: this.isFileAttachment(attachment),
                    isPdf,
                    imported,
                    assetPath: imported ? cleanText(ledgerEntry.assetPath) : "",
                    translated,
                    attachment
                });
            }
        }
        return rows;
    }

    resourceNoteRows() {
        const rows = [];
        const seen = new Set();
        const items = Array.isArray(this.library?.items) ? this.library.items : [];
        for (const [key, binding] of Object.entries(this.bindings || {})) {
            if (!binding || typeof binding !== "object") continue;
            const item = items.find((candidate) => candidate?.key === binding.itemKey) || null;
            const fallbackTitle = cleanText(binding.path || binding.itemKey) || "Untitled";
            const base = {
                bindingKey: key,
                binding,
                itemKey: cleanText(binding.itemKey) || "",
                serverID: cleanText(binding.serverID) || "",
                homeDocId: cleanText(binding.parentDocId) || "",
                noteDocId: cleanText(binding.noteDocId) || "",
                item,
                title: item ? itemTitle(item) : fallbackTitle,
                deleted: binding.zoteroDeleted === true
            };
            if (base.homeDocId && !seen.has(`home:${base.homeDocId}`)) {
                seen.add(`home:${base.homeDocId}`);
                rows.push({ ...base, key: `home:${base.homeDocId}`, kind: "home", docId: base.homeDocId });
            }
            if (base.noteDocId && !seen.has(`note:${base.noteDocId}`)) {
                seen.add(`note:${base.noteDocId}`);
                rows.push({ ...base, key: `note:${base.noteDocId}`, kind: "note", docId: base.noteDocId });
            }
        }
        rows.sort((left, right) => {
            const compare = left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
            if (compare !== 0) return compare;
            if (left.kind !== right.kind) return left.kind === "home" ? -1 : 1;
            return left.key.localeCompare(right.key);
        });
        return rows;
    }

    async runResourceImportTasks(tasks, onProgress) {
        const list = Array.isArray(tasks) ? tasks : [];
        const summary = { success: 0, skipped: 0, failed: 0, total: list.length };
        for (let index = 0; index < list.length; index += 1) {
            const task = list[index];
            if (task?.skip) {
                summary.skipped += 1;
            } else {
                try {
                    const result = await this.importAttachmentToSiyuan(task.item, task.attachment);
                    if (result?.status === "unchanged") summary.skipped += 1;
                    else summary.success += 1;
                } catch (error) {
                    if (error?.name === "AbortError") throw error;
                    summary.failed += 1;
                }
            }
            if (typeof onProgress === "function") {
                onProgress({ ...summary, current: index + 1, total: list.length, label: cleanText(task?.label) });
            }
        }
        return summary;
    }

    openResourcePage() {
        const state = {
            tab: "items",
            query: "",
            filter: "all",
            rows: { items: [], attachments: [], notes: [] },
            selection: { items: new Set(), attachments: new Set(), notes: new Set() },
            busy: false,
            closed: false
        };
        const dialog = new Dialog({
            title: this.t("resourcePage"),
            content: '<div class="b3-dialog__content siyuan-plugin-zotero-notes__resource-host"></div>',
            width: "min(1040px, calc(100vw - 24px))",
            height: "min(760px, calc(100dvh - 48px))",
            destroyCallback: () => { state.closed = true; }
        });
        this.prepareDialog(dialog);
        const resourceContainer = dialog.element?.querySelector?.(".b3-dialog__container") || dialog.element;
        resourceContainer?.classList?.add?.("siyuan-plugin-zotero-notes__resource-dialog");
        const host = dialog.element?.querySelector?.(".b3-dialog__content") || null;
        if (!host) return dialog;
        host.classList.add("siyuan-plugin-zotero-notes__resource-host");
        const root = element("div", "siyuan-plugin-zotero-notes__resource");
        root.dataset.resourceRoot = "true";
        host.append(root);

        const makeButton = (className, text) => {
            const button = element("button", className, text);
            button.type = "button";
            return button;
        };
        const tabDefs = [["items", "resourceTabItems"], ["attachments", "resourceTabAttachments"], ["notes", "resourceTabNotes"]];
        const tabButtons = {};
        const tabCounts = {};
        const panels = {};
        const lists = {};
        const selectedLabels = {};
        const selectAllButtons = {};
        const clearButtons = {};
        const actionButtons = { items: [], attachments: [], notes: [] };
        const progressUi = {};
        const checkBoxes = { items: [], attachments: [], notes: [] };

        const tabsBar = element("div", "siyuan-plugin-zotero-notes__resource-tabs");
        tabsBar.setAttribute("role", "tablist");
        tabDefs.forEach(([id, key]) => {
            const button = makeButton("siyuan-plugin-zotero-notes__resource-tab", "");
            button.dataset.resourceTab = id;
            button.setAttribute("role", "tab");
            button.setAttribute("aria-selected", String(id === state.tab));
            button.dataset.active = String(id === state.tab);
            button.append(element("span", "siyuan-plugin-zotero-notes__resource-tab-label", this.t(key)));
            const count = element("span", "siyuan-plugin-zotero-notes__resource-count", "0");
            button.append(count);
            button.addEventListener("click", () => switchTab(id));
            tabButtons[id] = button;
            tabCounts[id] = count;
            tabsBar.append(button);
        });
        root.append(tabsBar);

        const panelHost = element("div", "siyuan-plugin-zotero-notes__resource-panels");
        root.append(panelHost);

        const makePanel = (id) => {
            const panel = element("div", "siyuan-plugin-zotero-notes__resource-panel");
            panel.dataset.resourcePanel = id;
            panel.setAttribute("role", "tabpanel");
            panel.hidden = id !== state.tab;
            panels[id] = panel;
            panelHost.append(panel);
            return panel;
        };
        const makeSelectionBar = (panel, id) => {
            const bar = element("div", "siyuan-plugin-zotero-notes__resource-selection");
            const selectAll = makeButton("b3-button b3-button--outline siyuan-plugin-zotero-notes__resource-small", this.t("resourceSelectAll"));
            selectAll.dataset.resourceSelectAll = id;
            selectAll.addEventListener("click", () => {
                if (state.busy) return;
                visibleRowsFor(id).forEach((entry) => state.selection[id].add(entry.key));
                renderTab(id);
                applyBusy();
            });
            const clear = makeButton("b3-button b3-button--outline siyuan-plugin-zotero-notes__resource-small", this.t("resourceSelectClear"));
            clear.dataset.resourceSelectClear = id;
            clear.disabled = true;
            clear.addEventListener("click", () => {
                if (state.busy) return;
                state.selection[id].clear();
                renderTab(id);
                applyBusy();
            });
            const selected = element("span", "siyuan-plugin-zotero-notes__resource-selected", this.t("resourceSelected") + " 0");
            selected.dataset.resourceSelected = id;
            bar.append(selectAll, clear, selected);
            selectAllButtons[id] = selectAll;
            clearButtons[id] = clear;
            selectedLabels[id] = selected;
            panel.append(bar);
        };
        const makeList = (panel, id) => {
            const list = element("div", "siyuan-plugin-zotero-notes__resource-list");
            list.dataset.resourceList = id;
            list.setAttribute("role", "list");
            lists[id] = list;
            panel.append(list);
        };
        const makeProgress = (panel, id) => {
            const wrap = element("div", "siyuan-plugin-zotero-notes__resource-progress");
            wrap.dataset.resourceProgress = id;
            wrap.hidden = true;
            const track = element("div", "siyuan-plugin-zotero-notes__resource-progress-track");
            const fill = element("div", "siyuan-plugin-zotero-notes__resource-progress-fill");
            track.append(fill);
            const text = element("div", "siyuan-plugin-zotero-notes__resource-progress-text", "");
            const summary = element("div", "siyuan-plugin-zotero-notes__resource-summary", "");
            wrap.append(track, text, summary);
            panel.append(wrap);
            progressUi[id] = { wrap, fill, text, summary };
        };
        const makeActionBar = (panel, id, defs) => {
            const bar = element("div", "siyuan-plugin-zotero-notes__resource-actions");
            bar.dataset.resourceActions = id;
            defs.forEach((def) => {
                const className = "b3-button b3-button--outline siyuan-plugin-zotero-notes__resource-action" + (def.className ? " " + def.className : "");
                const button = makeButton(className, this.t(def.labelKey));
                button.dataset.resourceAction = def.action;
                button.disabled = true;
                bar.append(button);
                actionButtons[id].push(button);
            });
            panel.append(bar);
        };

        // 条目面板：搜索 + 阅读状态筛选 + 批量选择 + 列表 + 批量操作 + 导入进度。
        const itemsPanel = makePanel("items");
        const filters = element("div", "siyuan-plugin-zotero-notes__resource-filters");
        const search = document.createElement("input");
        search.type = "search";
        search.className = "b3-text-field siyuan-plugin-zotero-notes__resource-search";
        search.placeholder = this.t("search");
        search.setAttribute("aria-label", this.t("search"));
        search.value = "";
        search.addEventListener("input", () => {
            state.query = search.value || "";
            if (state.closed) return;
            renderTab("items");
            applyBusy();
        });
        const filter = document.createElement("select");
        filter.className = "b3-select siyuan-plugin-zotero-notes__resource-filter";
        filter.setAttribute("aria-label", this.t("readFilter"));
        [["all", "readFilterAll"], ...READ_STATUSES.map((status) => [status, READ_STATUS_LABEL_KEYS[status]]), ["unset", "readStatusUnset"]]
            .forEach(([value, key]) => {
                const option = document.createElement("option");
                option.value = value;
                option.textContent = this.t(key);
                filter.append(option);
            });
        filter.value = state.filter;
        filter.addEventListener("change", () => {
            state.filter = filter.value || "all";
            if (state.closed) return;
            renderTab("items");
            applyBusy();
        });
        filters.append(search, filter);
        itemsPanel.append(filters);
        makeSelectionBar(itemsPanel, "items");
        makeList(itemsPanel, "items");
        makeProgress(itemsPanel, "items");
        makeActionBar(itemsPanel, "items", [
            { action: "import", labelKey: "importAttachments" },
            { action: "openHome", labelKey: "openHome" },
            { action: "openNote", labelKey: "openNote" },
            { action: "refresh", labelKey: "refreshMetadata" },
            { action: "setRead", labelKey: "setReadState" },
            { action: "delete", labelKey: "deleteItem", className: "siyuan-plugin-zotero-notes__resource-action--danger" }
        ]);

        // 附件面板：Zotero 附件与导入思源状态 + 批量导入。
        const attachmentsPanel = makePanel("attachments");
        makeSelectionBar(attachmentsPanel, "attachments");
        makeList(attachmentsPanel, "attachments");
        makeProgress(attachmentsPanel, "attachments");
        makeActionBar(attachmentsPanel, "attachments", [
            { action: "import", labelKey: "importAttachments" }
        ]);

        // 笔记面板：思源里的论文首页与笔记页 + 批量打开。
        const notesPanel = makePanel("notes");
        makeSelectionBar(notesPanel, "notes");
        makeList(notesPanel, "notes");
        makeActionBar(notesPanel, "notes", [
            { action: "openHome", labelKey: "openHome" },
            { action: "openNote", labelKey: "openNote" }
        ]);

        const footer = element("div", "siyuan-plugin-zotero-notes__resource-footer");
        const closeButton = makeButton("b3-button b3-button--cancel", this.t("resourceClose"));
        closeButton.dataset.resourceClose = "true";
        closeButton.addEventListener("click", () => dialog.destroy());
        footer.append(closeButton);
        root.append(footer);

        const visibleRowsFor = (tab) => {
            if (tab !== "items") return state.rows[tab] || [];
            const query = state.query.trim().toLocaleLowerCase();
            return state.rows.items.filter((item) => {
                const status = this.readStateFor(item.key).status;
                if (state.filter === "unset" && status) return false;
                if (state.filter !== "all" && state.filter !== "unset" && status !== state.filter) return false;
                return !query || this.matches(item, query);
            });
        };
        const selectedEntries = (tab) => {
            const keys = state.selection[tab];
            return (state.rows[tab] || []).filter((entry) => keys.has(entry.key));
        };
        const makeCheck = (tab, key, label) => {
            const box = document.createElement("input");
            box.type = "checkbox";
            box.className = "siyuan-plugin-zotero-notes__resource-check";
            box.dataset.resourceCheck = tab;
            box.dataset.key = key;
            box.checked = state.selection[tab].has(key);
            box.disabled = state.busy;
            box.setAttribute("aria-label", label);
            box.addEventListener("change", () => {
                if (state.busy) { box.checked = state.selection[tab].has(key); return; }
                if (box.checked) state.selection[tab].add(key);
                else state.selection[tab].delete(key);
                syncSelection();
            });
            return box;
        };
        const syncSelection = () => {
            tabDefs.forEach(([id]) => {
                const count = state.selection[id].size;
                if (selectedLabels[id]) selectedLabels[id].textContent = this.t("resourceSelected") + " " + count;
                if (clearButtons[id]) clearButtons[id].disabled = state.busy || count === 0;
                if (selectAllButtons[id]) selectAllButtons[id].disabled = state.busy || visibleRowsFor(id).length === 0;
                actionButtons[id].forEach((button) => { button.disabled = state.busy || count === 0; });
            });
        };
        const applyBusy = () => {
            search.disabled = state.busy;
            filter.disabled = state.busy;
            tabDefs.forEach(([id]) => checkBoxes[id].forEach((box) => { box.disabled = state.busy; }));
            syncSelection();
        };
        const setBusy = (busy) => {
            state.busy = busy;
            if (!state.closed) applyBusy();
        };
        const renderTab = (tab) => {
            const list = lists[tab];
            if (!list) return;
            list.replaceChildren();
            checkBoxes[tab] = [];
            if (tab === "items") {
                const rows = visibleRowsFor("items");
                if (!rows.length) {
                    list.append(element("div", "siyuan-plugin-zotero-notes__resource-empty", this.t("resourceEmptyItems")));
                    return;
                }
                rows.forEach((item) => {
                    const row = element("div", "siyuan-plugin-zotero-notes__resource-row");
                    row.setAttribute("role", "listitem");
                    row.dataset.itemKey = item.key;
                    const box = makeCheck("items", item.key, this.t("selectItem") + "：" + itemTitle(item));
                    checkBoxes.items.push(box);
                    const main = element("div", "siyuan-plugin-zotero-notes__resource-row-main");
                    const title = element("div", "siyuan-plugin-zotero-notes__resource-row-title", itemTitle(item));
                    title.title = itemTitle(item);
                    const metaText = [this.formatAuthors(authorList(item), this.settings.authorLimit, this.t("etAl")), itemYear(item)].filter(Boolean).join(" · ") || item.key;
                    main.append(title, element("div", "siyuan-plugin-zotero-notes__resource-row-meta", metaText));
                    const readState = this.readStateFor(item.key);
                    const status = element("div", "siyuan-plugin-zotero-notes__resource-row-status");
                    const badge = element("span", "siyuan-plugin-zotero-notes__resource-badge", this.readStatusLabel(readState));
                    badge.dataset.status = readState.status || "unset";
                    const percentText = readState.progress === null || readState.progress === undefined ? "—" : readState.progress + "%";
                    status.append(badge, element("span", "siyuan-plugin-zotero-notes__resource-percent", percentText));
                    row.append(box, main, status);
                    list.append(row);
                });
                return;
            }
            if (tab === "attachments") {
                const rows = state.rows.attachments || [];
                if (!rows.length) {
                    list.append(element("div", "siyuan-plugin-zotero-notes__resource-empty", this.t("resourceEmptyAttachments")));
                    return;
                }
                rows.forEach((entry) => {
                    const row = element("div", "siyuan-plugin-zotero-notes__resource-row");
                    row.setAttribute("role", "listitem");
                    row.dataset.attachmentKey = entry.attachmentKey;
                    row.dataset.itemKey = entry.itemKey;
                    const box = makeCheck("attachments", entry.key, this.t("resourceTabAttachments") + "：" + entry.filename);
                    checkBoxes.attachments.push(box);
                    const main = element("div", "siyuan-plugin-zotero-notes__resource-row-main");
                    const title = element("div", "siyuan-plugin-zotero-notes__resource-row-title", entry.filename);
                    title.title = entry.filename;
                    const metaText = [entry.itemTitle, entry.typeText].filter(Boolean).join(" · ");
                    main.append(title, element("div", "siyuan-plugin-zotero-notes__resource-row-meta", metaText || entry.itemKey));
                    const status = element("div", "siyuan-plugin-zotero-notes__resource-row-status");
                    const badge = element("span", "siyuan-plugin-zotero-notes__resource-badge", entry.imported ? this.t("resourceImported") : (entry.isFile ? this.t("resourceNotImported") : this.t("resourceLinkOnly")));
                    badge.dataset.state = entry.imported ? "imported" : (entry.isFile ? "pending" : "link");
                    status.append(badge);
                    if (entry.translated) {
                        const translatedBadge = element("span", "siyuan-plugin-zotero-notes__resource-badge", this.t("resourceTranslated"));
                        translatedBadge.dataset.state = "translated";
                        status.append(translatedBadge);
                    }
                    row.append(box, main, status);
                    list.append(row);
                });
                return;
            }
            const rows = state.rows.notes || [];
            if (!rows.length) {
                list.append(element("div", "siyuan-plugin-zotero-notes__resource-empty", this.t("resourceEmptyNotes")));
                return;
            }
            rows.forEach((entry) => {
                const row = element("div", "siyuan-plugin-zotero-notes__resource-row");
                row.setAttribute("role", "listitem");
                row.dataset.docId = entry.docId;
                row.dataset.noteKind = entry.kind;
                const kindLabel = entry.kind === "home" ? this.t("resourceNoteHome") : this.t("resourceNotePage");
                const box = makeCheck("notes", entry.key, kindLabel + "：" + entry.title);
                checkBoxes.notes.push(box);
                const main = element("div", "siyuan-plugin-zotero-notes__resource-row-main");
                const title = element("div", "siyuan-plugin-zotero-notes__resource-row-title", entry.title);
                title.title = entry.title;
                const metaText = [kindLabel, entry.deleted ? this.t("resourceDeletedItem") : "", entry.itemKey].filter(Boolean).join(" · ");
                main.append(title, element("div", "siyuan-plugin-zotero-notes__resource-row-meta", metaText));
                const status = element("div", "siyuan-plugin-zotero-notes__resource-row-status");
                const badge = element("span", "siyuan-plugin-zotero-notes__resource-badge", kindLabel);
                badge.dataset.kind = entry.kind;
                if (entry.deleted) badge.dataset.deleted = "true";
                status.append(badge);
                row.append(box, main, status);
                list.append(row);
            });
        };
        const renderAll = () => {
            if (state.closed) return;
            tabDefs.forEach(([id]) => {
                if (tabCounts[id]) tabCounts[id].textContent = String((state.rows[id] || []).length);
                const scrollTop = lists[id] ? lists[id].scrollTop : 0;
                renderTab(id);
                if (lists[id]) lists[id].scrollTop = scrollTop || 0;
            });
            applyBusy();
        };
        const loadRows = async () => {
            if (state.closed) return;
            const items = Array.isArray(this.library?.items) ? this.library.items.slice() : [];
            let attachments = [];
            try {
                attachments = await this.resourceAttachmentRows();
            } catch (error) {
                if (error?.name === "AbortError") throw error;
                attachments = [];
            }
            if (state.closed) return;
            const notes = this.resourceNoteRows();
            state.rows = { items, attachments, notes };
            tabDefs.forEach(([id]) => {
                const valid = new Set((state.rows[id] || []).map((entry) => entry.key));
                state.selection[id] = new Set([...state.selection[id]].filter((key) => valid.has(key)));
            });
            renderAll();
        };
        const switchTab = (id) => {
            if (!panels[id]) return;
            state.tab = id;
            tabDefs.forEach(([tabId]) => {
                if (panels[tabId]) panels[tabId].hidden = tabId !== id;
                const button = tabButtons[tabId];
                if (button) {
                    const active = tabId === id;
                    button.setAttribute("aria-selected", String(active));
                    button.dataset.active = String(active);
                }
            });
        };
        const updateSummary = (progress, totals) => {
            if (!progress?.summary) return;
            progress.summary.textContent = this.t("resourceImportSuccess") + " " + totals.success + " · " + this.t("resourceImportSkipped") + " " + totals.skipped + " · " + this.t("resourceImportFailed") + " " + totals.failed;
        };
        // 新一轮批量操作开始时清掉上一条导入汇总，避免旧的成功/跳过/失败数字被误读为当前操作的结果。
        const clearImportProgress = () => {
            Object.values(progressUi).forEach((entry) => {
                if (!entry) return;
                if (entry.wrap) entry.wrap.hidden = true;
                if (entry.fill) entry.fill.style.width = "0%";
                if (entry.text) entry.text.textContent = "";
                if (entry.summary) entry.summary.textContent = "";
            });
        };
        const runImport = (tab) => {
            if (state.busy) return;
            const selected = selectedEntries(tab).slice();
            if (!selected.length) return;
            clearImportProgress();
            setBusy(true);
            const progress = progressUi[tab];
            if (progress) {
                progress.wrap.hidden = false;
                progress.fill.style.width = "0%";
                progress.text.textContent = this.t("resourceImportPreparing");
                updateSummary(progress, { success: 0, skipped: 0, failed: 0 });
            }
            const run = async () => {
                const tasks = [];
                let extraSkipped = 0;
                let extraFailed = 0;
                if (tab === "items") {
                    for (const item of selected) {
                        let attachments = [];
                        try {
                            attachments = await this.itemFileAttachments(item);
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            extraFailed += 1;
                            continue;
                        }
                        if (!attachments.length) {
                            extraSkipped += 1;
                            continue;
                        }
                        attachments.forEach((attachment) => {
                            tasks.push({
                                item,
                                attachment,
                                label: cleanText(attachment?.data?.filename || attachment?.data?.title) || attachment?.key || ""
                            });
                        });
                    }
                } else {
                    for (const entry of selected) {
                        if (!entry.isFile) {
                            extraSkipped += 1;
                            continue;
                        }
                        const item = state.rows.items.find((candidate) => candidate.key === entry.itemKey);
                        if (!item) {
                            extraFailed += 1;
                            continue;
                        }
                        tasks.push({ item, attachment: entry.attachment, label: entry.filename });
                    }
                }
                updateSummary(progress, { success: 0, skipped: extraSkipped, failed: extraFailed });
                const summary = await this.runResourceImportTasks(tasks, (step) => {
                    if (step.total > 0) {
                        if (progress) {
                            progress.text.textContent = this.t("resourceImportProgress").replace("{current}", String(step.current)).replace("{total}", String(step.total)).replace("{name}", step.label || "");
                            progress.fill.style.width = Math.round((step.current / step.total) * 100) + "%";
                        }
                    }
                    updateSummary(progress, { success: step.success, skipped: extraSkipped + step.skipped, failed: extraFailed + step.failed });
                });
                const totals = { success: summary.success, skipped: extraSkipped + summary.skipped, failed: extraFailed + summary.failed };
                if (progress) {
                    progress.fill.style.width = "100%";
                    progress.text.textContent = this.t("resourceImportDone");
                    updateSummary(progress, totals);
                }
                this.notify(this.t("resourceImportDone") + "：" + this.t("resourceImportSuccess") + " " + totals.success + " · " + this.t("resourceImportSkipped") + " " + totals.skipped + " · " + this.t("resourceImportFailed") + " " + totals.failed, 5000);
                return totals;
            };
            this.enqueueStrict(run).then(async () => {
                state.busy = false;
                if (state.closed) return;
                await loadRows();
                applyBusy();
            }).catch((error) => {
                state.busy = false;
                if (state.closed) return;
                if (progress?.text) progress.text.textContent = this.t("resourceImportFailed") + "：" + errorMessage(error);
                applyBusy();
                this.reportFailure(error);
            });
        };
        const runOpen = (tab, target) => {
            if (state.busy) return;
            const selected = selectedEntries(tab).slice();
            if (!selected.length) return;
            clearImportProgress();
            setBusy(true);
            const run = async () => {
                let failed = 0;
                const seen = new Set();
                if (tab === "notes") {
                    for (const entry of selected) {
                        const key = entry.bindingKey || entry.key;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        try {
                            if (entry.item) {
                                await this.createOrOpen(entry.item, { openTarget: target });
                            } else {
                                const docId = target === "note" ? entry.noteDocId : entry.homeDocId;
                                if (!docId) {
                                    failed += 1;
                                    continue;
                                }
                                await openTab({ app: this.app, doc: { id: docId } });
                            }
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            failed += 1;
                        }
                    }
                } else {
                    for (const item of selected) {
                        try {
                            await this.createOrOpen(item, { openTarget: target });
                        } catch (error) {
                            if (error?.name === "AbortError") throw error;
                            failed += 1;
                        }
                    }
                }
                if (failed) this.notify(this.t("resourceOpenFailed").replace("{count}", String(failed)), 4000);
                return { status: failed ? "failed" : "opened" };
            };
            this.enqueueStrict(run).then(async () => {
                state.busy = false;
                if (state.closed) return;
                await loadRows();
                applyBusy();
            }).catch((error) => {
                state.busy = false;
                if (!state.closed) applyBusy();
                this.reportFailure(error);
            });
        };
        const runRefresh = () => {
            if (state.busy) return;
            const selected = selectedEntries("items").slice();
            if (!selected.length) return;
            clearImportProgress();
            setBusy(true);
            const run = async () => {
                let success = 0;
                let skipped = 0;
                let failed = 0;
                for (const item of selected) {
                    try {
                        const result = await this.refreshMetadata(item, { notify: false });
                        if (result?.status === "refreshed") success += 1;
                        else if (result?.status === "failed") failed += 1;
                        else skipped += 1;
                    } catch (error) {
                        if (error?.name === "AbortError") throw error;
                        failed += 1;
                    }
                }
                this.notify(this.t("resourceRefreshSummary").replace("{success}", String(success)).replace("{skipped}", String(skipped)).replace("{failed}", String(failed)), 4000);
                return { success, skipped, failed };
            };
            this.enqueueStrict(run).then(async () => {
                state.busy = false;
                if (state.closed) return;
                await loadRows();
                applyBusy();
            }).catch((error) => {
                state.busy = false;
                if (!state.closed) applyBusy();
                this.reportFailure(error);
            });
        };
        const runSetRead = () => {
            if (state.busy) return;
            const selected = selectedEntries("items");
            if (!selected.length) return;
            clearImportProgress();
            this.openReadingStateDialog(selected.map((item) => item.key), {
                onSaved: () => {
                    if (!state.closed) loadRows().catch(() => {});
                }
            });
        };
        const runDelete = () => {
            if (state.busy) return;
            const selected = selectedEntries("items");
            if (!selected.length) return;
            clearImportProgress();
            this.openDeleteItemDialog(selected, {
                onDeleted: () => {
                    if (!state.closed) loadRows().catch(() => {});
                }
            });
        };

        actionButtons.items.forEach((button) => {
            button.addEventListener("click", () => {
                if (state.busy) return;
                const action = button.dataset.resourceAction;
                if (action === "import") runImport("items");
                else if (action === "openHome") runOpen("items", "home");
                else if (action === "openNote") runOpen("items", "note");
                else if (action === "refresh") runRefresh();
                else if (action === "setRead") runSetRead();
                else if (action === "delete") runDelete();
            });
        });
        actionButtons.attachments.forEach((button) => {
            button.addEventListener("click", () => {
                if (!state.busy && button.dataset.resourceAction === "import") runImport("attachments");
            });
        });
        actionButtons.notes.forEach((button) => {
            button.addEventListener("click", () => {
                if (state.busy) return;
                const action = button.dataset.resourceAction;
                if (action === "openHome") runOpen("notes", "home");
                else if (action === "openNote") runOpen("notes", "note");
            });
        });

        renderAll();
        loadRows().catch((error) => {
            if (!state.closed) this.reportFailure(error);
        });
        return dialog;
    }

    async documentSuperblockId(docId) {
        try {
            const blocks = await this.request("/api/block/getChildBlocks", { id: docId });
            if (Array.isArray(blocks)) {
                const superblock = blocks.find((block) => cleanText(block?.type) === "s");
                if (superblock?.id) return superblock.id;
            }
        } catch {}
        return "";
    }

    async homepageBlockId(docId) {
        try {
            const id = String(docId || "").replace(/'/g, "''");
            const rows = await this.request("/api/query/sql", {
                stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_HOME}' AND b.root_id = '${id}' LIMIT 1`
            });
            if (rows?.[0]?.block_id) return rows[0].block_id;
        } catch {}
        // SQL 索引可能刚写入还未更新：直接查文档顶层子块及其属性，避免刚写完就被当成旧文档重复插入。
        try {
            const blocks = await this.request("/api/block/getChildBlocks", { id: docId });
            for (const block of Array.isArray(blocks) ? blocks : []) {
                if (!block?.id) continue;
                try {
                    const attrs = await this.request("/api/attr/getBlockAttrs", { id: block.id });
                    if (attrs?.[ATTR_HOME] === "true") return block.id;
                } catch {}
            }
        } catch {}
        return "";
    }
    blockIdFromTransaction(result) {
        const list = Array.isArray(result) ? result : [result];
        for (const entry of list) {
            const operations = entry?.doOperations || entry?.operations || [];
            for (const operation of operations) {
                if (operation?.action === "insert" && operation.id) return operation.id;
            }
        }
        return "";
    }

    async exportDocumentMarkdown(docId) {
        try {
            const result = await this.request("/api/export/exportMdContent", { id: docId });
            const content = typeof result === "string" ? result : (result?.content ?? result?.md ?? "");
            return String(content || "");
        } catch {
            return "";
        }
    }

    async legacyHomepageOnly(docId, item) {
        try {
            const blocks = await this.request("/api/block/getChildBlocks", { id: docId });
            if (Array.isArray(blocks) && blocks.length) return isLegacyHomepageBlocks(blocks, item);
        } catch {}
        return null;
    }

    async writeHomepage(item, binding, markdown) {
        const docId = binding.parentDocId;
        if (!docId) return { mode: "skipped", blockId: "", markdown };
        const wrapped = homeManagedMarkdown(markdown);
        const existingBlockId = await this.homepageBlockId(docId);
        if (existingBlockId) {
            await this.request("/api/block/updateBlock", { dataType: "markdown", data: wrapped, id: existingBlockId });
            await this.request("/api/attr/setBlockAttrs", { id: existingBlockId, attrs: { [ATTR_HOME]: "true" } });
            return { mode: "updated", blockId: existingBlockId, markdown };
        }
        const existing = await this.exportDocumentMarkdown(docId);
        if (existing.trim()) {
            // 优先按块结构判断：旧首页即使 Zotero 元数据已变化（新增标签/附件/改作者），
            // 只要正文结构仍是旧版插件生成的几段，就整篇迁移；有用户新增块则退回保留原文。
            let legacyOnly = await this.legacyHomepageOnly(docId, item);
            if (legacyOnly === null) {
                const legacy = await this.metadataMarkdown(item, binding.noteDocId);
                legacyOnly = normalizeDocMarkdown(existing) === normalizeDocMarkdown(legacy);
            }
            if (legacyOnly) {
                // 老文档内容完全由旧版元数据生成：整篇替换为受管首页，不会丢用户内容。
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: wrapped, id: docId });
                let blockId = await this.homepageBlockId(docId);
                if (!blockId) blockId = await this.documentSuperblockId(docId);
                if (blockId) await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_HOME]: "true" } });
                return { mode: "migrated", blockId, markdown };
            }
            // 老文档里还有旧元数据之外的内容：保留原文，把受管首页放在最前面。
            const prepended = await this.request("/api/block/prependBlock", { dataType: "markdown", data: wrapped, parentID: docId });
            let blockId = this.blockIdFromTransaction(prepended);
            if (!blockId) blockId = await this.homepageBlockId(docId);
            if (!blockId) blockId = await this.documentSuperblockId(docId);
            if (blockId) await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_HOME]: "true" } });
            return { mode: "prepended", blockId, markdown };
        }
        // 空文档（新建/重建）：直接用 updateBlock 写入文档根，再把受管区块标上属性。
        await this.request("/api/block/updateBlock", { dataType: "markdown", data: wrapped, id: docId });
        let blockId = await this.homepageBlockId(docId);
        if (!blockId) blockId = await this.documentSuperblockId(docId);
        if (blockId) await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_HOME]: "true" } });
        return { mode: "created", blockId, markdown };
    }

    async fetchFreshItem(item) {
        if (!item?.key || typeof this.zoteroRequest !== "function") return null;
        const detail = await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}`);
        const raw = detail?.data?.data ? detail.data : null;
        if (!raw?.data || raw.data.itemType === "attachment") return null;
        let attachments = Array.isArray(item.attachments) ? item.attachments : [];
        try {
            const children = await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}/children`);
            if (Array.isArray(children?.data)) {
                attachments = children.data.filter((child) => child?.data?.itemType === "attachment");
            }
        } catch (error) {
            if (error?.name === "AbortError") throw error;
        }
        const fresh = { ...raw, attachments, stale: false };
        const items = this.library?.items;
        if (Array.isArray(items)) {
            const index = items.findIndex((candidate) => candidate.key === fresh.key);
            if (index >= 0) items[index] = { ...items[index], ...fresh };
        }
        return fresh;
    }

    async refreshHomepage(item, options = {}) {
        if (!item?.key) return { status: "skipped" };
        const binding = this.bindings?.[this.bindingKey(item.key)];
        if (!binding?.parentDocId) return { status: "skipped" };
        let target = item;
        let fetchFailure = null;
        if (options.fresh) {
            try {
                const fresh = await this.fetchFreshItem(item);
                if (fresh) target = fresh;
                else fetchFailure = new Error(this.t("itemUnavailable"));
            } catch (error) {
                if (error?.name === "AbortError") throw error;
                fetchFailure = error;
            }
        }
        const cached = Array.isArray(this.library?.items)
            ? this.library.items.find((candidate) => candidate?.key === item.key) || null
            : null;
        if (options.fresh && fetchFailure && options.notify === true) {
            // 手动刷新时 Zotero 不可达：明确报失败，不把缓存或空数据当成「已刷新」。
            const message = `${this.t("refreshFailed")}：${errorMessage(fetchFailure)}`;
            this.notify(message, FAILURE_MESSAGE_MS);
            return { status: "failed", reason: "zotero-unreachable", error: errorMessage(fetchFailure) };
        }
        if (options.fresh) {
            const targetHasData = !!target?.data && typeof target.data === "object" && Object.keys(target.data).length > 0;
            // 自动刷新时若文库缓存没有该条目且从 Zotero 拉取失败，不能用空元数据重写受管首页。
            if (!targetHasData && !cached) return { status: "skipped", reason: "item-unavailable" };
            if (!targetHasData && cached) target = cached;
        }
        if (!options.skipProgressSync) {
            try {
                await this.syncReadingProgress(target.key, { item: target, serverID: binding.serverID, skipHomepageRefresh: true });
            } catch {}
        }
        const markdown = await this.homepageMarkdown(target, binding.noteDocId);
        const result = await this.writeHomepage(target, binding, markdown);
        this.homepageRefreshedAt ||= new Map();
        this.homepageRefreshedAt.set(binding.parentDocId, Date.now());
        if (options.notify !== false) showMessage(this.t("metadataRefreshed"));
        return { status: "refreshed", ...result };
    }

    homepageDocIdFromEvent(event) {
        const detail = event?.detail || {};
        return cleanText(
            detail.protyle?.block?.rootID
            || detail.protyle?.block?.id
            || detail.block?.rootID
            || detail.rootID
            || ""
        );
    }

    handleHomepageOpened(docId) {
        const id = cleanText(docId);
        if (!id || !this.bindings) return null;
        const entry = Object.entries(this.bindings).find(([, candidate]) => candidate?.parentDocId === id || candidate?.noteDocId === id);
        if (!entry) return null;
        const [, binding] = entry;
        if (!binding?.itemKey) return null;
        if (binding.noteDocId === id && binding.parentDocId !== id) {
            // 打开笔记页也触发进度同步；只更新状态属性与 Dock，不改写笔记正文。
            const item = (this.library?.items || []).find((candidate) => candidate.key === binding.itemKey)
                || { key: binding.itemKey, data: {} };
            return Promise.resolve(this.syncReadingProgress(binding.itemKey, { item, serverID: binding.serverID })).catch(() => null);
        }
        const now = Date.now();
        this.homepageRefreshedAt ||= new Map();
        if (now - (this.homepageRefreshedAt.get(id) || 0) < 15000) return null;
        this.homepageRefreshing ||= new Set();
        if (this.homepageRefreshing.has(id)) return null;
        this.homepageRefreshedAt.set(id, now);
        this.homepageRefreshing.add(id);
        const item = (this.library?.items || []).find((candidate) => candidate.key === binding.itemKey)
            || { key: binding.itemKey, data: {} };
        const run = async () => {
            try {
                return await this.refreshHomepage(item, { fresh: true, notify: false });
            } finally {
                this.homepageRefreshing.delete(id);
            }
        };
        const promise = typeof this.enqueueStrict === "function" ? this.enqueueStrict(run) : run();
        return promise.catch((error) => {
            if (error?.name !== "AbortError") this.reportFailure?.(error);
            return null;
        });
    }

    registerHomepageEvents() {
        this.homepageOpenHandler = (event) => {
            try {
                const docId = this.homepageDocIdFromEvent(event);
                if (docId) this.handleHomepageOpened(docId);
            } catch {}
        };
        this.eventBus.on("loaded-protyle-dynamic", this.homepageOpenHandler);
        this.eventBus.on("loaded-protyle-static", this.homepageOpenHandler);
    }

    async prepareNoteSyncPreview(binding, item) {
        const exported = String(await this.request("/api/lute/copyStdMarkdown", { id: binding.noteDocId }) || "");
        const rawMarkdown = exported.replace(/^# Note(?:\r?\n){2}/, "");
        const markdown = prepareNoteMarkdown(rawMarkdown, { stripTitle: item ? itemTitle(item) : "" });
        const converted = await this.request("/api/lute/md2html", { markdown, mode: "" });
        const sanitized = await this.sanitizeNoteHTML(converted?.html || "");
        return { rawMarkdown, markdown, convertedHTML: converted?.html || "", sanitized };
    }

    openNoteSyncPreviewDialog(item, binding, preview) {
        const { rawMarkdown = "", markdown = "", convertedHTML = "", sanitized = { html: "", warnings: [] } } = preview || {};
        const warningList = Array.isArray(sanitized.warnings) ? sanitized.warnings : [];
        const safeHTML = sanitized.html || "";
        return new Promise((resolve) => {
        let settled = false;
        const settle = (status) => {
            if (settled) return;
            settled = true;
            resolve({ status });
        };
        const dialog = new Dialog({
            title: this.t("syncPreview"),
            content: `<div class="b3-dialog__content"><p>${this.t("syncPreviewTip")}</p><div class="b3-typography siyuan-plugin-zotero-notes__render"></div><div class="siyuan-plugin-zotero-notes__warnings"></div><div class="siyuan-plugin-zotero-notes__losses"></div></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel"></button><div class="fn__space"></div><button class="b3-button b3-button--text"></button></div>`,
            width: "720px",
            height: "620px",
            destroyCallback: () => settle("cancelled")
        });
        this.prepareDialog(dialog);
        const render = dialog.element.querySelector(".siyuan-plugin-zotero-notes__render");
        render.innerHTML = safeHTML;
        const warnings = dialog.element.querySelector(".siyuan-plugin-zotero-notes__warnings");
        const messages = [...warningList];
        if (!markdown.trim()) messages.unshift(this.t("emptyNote"));
        warnings.textContent = messages.join("\n");
        const lossBox = dialog.element.querySelector(".siyuan-plugin-zotero-notes__losses");
        lossBox.append(element("div", "siyuan-plugin-zotero-notes__losses-title", this.t("lossTitle")));
        const losses = analyzeFormatLosses(rawMarkdown, convertedHTML);
        if (losses.length) {
            const list = element("ul");
            losses.forEach((key) => list.append(element("li", "", this.t(`loss${key}`))));
            lossBox.append(list);
        } else {
            lossBox.append(element("div", "siyuan-plugin-zotero-notes__losses-none", this.t("lossNone")));
        }
        const buttons = dialog.element.querySelectorAll("button");
        buttons[0].textContent = this.t("cancel");
        buttons[1].textContent = this.t("confirmSync");
        buttons[0].addEventListener("click", () => dialog.destroy());
        buttons[1].addEventListener("click", async () => {
            buttons[1].disabled = true;
            try {
                // 真正的回传写入仍然走队列，保证与其它操作串行；对话框等待期间不占队列。
                await this.enqueueStrict(async () => {
                    await this.syncNote(item, binding, safeHTML);
                    binding.noteHash = stableHash(markdown);
                    await this.saveBinding(binding);
                });
                settle("synced");
                dialog.destroy();
                showMessage(this.t("syncSuccess"));
            } catch (error) {
                if (error.status === 412) this.notify(this.t("syncConflict"), FAILURE_MESSAGE_MS);
                else this.reportFailure(error);
                settle("failed");
            } finally {
                buttons[1].disabled = false;
            }
        });
        });
    }

    async previewNoteSync(item) {
        const binding = this.bindings[this.bindingKey(item.key)];
        if (!binding?.noteDocId) throw new Error(this.t("openParentFirst"));
        // 导出与转换放进队列串行执行；对话框本身不占用队列，否则用户确认期间其它操作全部卡住。
        const preview = await this.enqueueStrict(() => this.prepareNoteSyncPreview(binding, item));
        return this.openNoteSyncPreviewDialog(item, binding, preview);
    }

    async syncNote(item, binding, sanitizedHTML) {
        const note = `<h1>SiYuan Note</h1>${sanitizedHTML}`;
        if (!this.library.serverID) throw new Error(this.t("connectionFailed"));
        await this.withWriteKey(async (apiKey) => {
            if (binding.noteKey) {
                try {
                    const current = await this.zoteroRequest(`${USER_PREFIX}/items/${binding.noteKey}`);
                    const version = current.data?.data?.version ?? current.data?.version;
                    await this.zoteroRequest(`${USER_PREFIX}/items/${binding.noteKey}`, {
                        method: "PATCH",
                        apiKey,
                        serverID: this.library.serverID,
                        headers: { "If-Unmodified-Since-Version": String(version) },
                        body: { note }
                    });
                    return;
                } catch (error) {
                    if (error.status !== 404) throw error;
                    binding.noteKey = "";
                }
            }
            const created = await this.zoteroRequest(`${USER_PREFIX}/items`, {
                method: "POST",
                apiKey,
                serverID: this.library.serverID,
                headers: { "Zotero-Write-Token": createWriteToken() },
                body: [{ itemType: "note", parentItem: item.key, note, tags: [], collections: [] }]
            });
            const saved = created.data?.successful?.["0"];
            const noteKey = saved?.key || saved?.data?.key;
            if (!noteKey) throw new Error("Zotero did not return the created note key.");
            binding.noteKey = noteKey;
            await this.saveBinding(binding);
        });
        await this.recordActivity("note-synced");
    }

    async withWriteKey(operation) {
        let apiKey = this.writeKeys[this.library.serverID] || "";
        if (!apiKey) apiKey = await this.authorizeWrite();
        try {
            return await operation(apiKey);
        } catch (error) {
            if (error.status !== 401) throw error;
            delete this.writeKeys[this.library.serverID];
            await this.saveData("zotero-write-keys.json", this.writeKeys);
            apiKey = await this.authorizeWrite();
            return operation(apiKey);
        }
    }

    async authorizeWrite() {
        const result = await this.zoteroRequest("/local/authorize", {
            method: "POST",
            serverID: this.library.serverID,
            body: { appName: "SiYuan Zotero Notes" }
        });
        if (!result.data?.key) throw new Error(this.t("authorizationDenied"));
        if (result.data.remember) {
            this.writeKeys[this.library.serverID] = result.data.key;
            await this.saveData("zotero-write-keys.json", this.writeKeys);
        }
        return result.data.key;
    }

    citationText(item, form = "numeric", number, locator = "") {
        const authors = this.citationAuthorText(item);
        const year = itemYear(item) || "n.d.";
        const suffix = locator ? `, ${cleanText(locator)}` : "";
        if (form === "numeric") return `[${number || 1}${suffix}]`;
        if (form === "narrative") return `${authors} (${year}${suffix})`;
        return `(${authors}, ${year}${suffix})`;
    }

    citationAuthorNames(item) {
        return (item?.data?.creators || [])
            .filter((creator) => !creator.creatorType || creator.creatorType === "author")
            .map((creator) => cleanText(creator.lastName) || cleanText(creator.name).split(/\s+/).at(-1))
            .filter(Boolean);
    }

    citationAuthorText(item) {
        const names = this.citationAuthorNames(item);
        if (!names.length) return "Unknown";
        if (names.length === 1) return names[0];
        if (names.length === 2) return `${names[0]} & ${names[1]}`;
        if (names.length === 3) return `${names[0]}, ${names[1]} & ${names[2]}`;
        return `${names[0]} et al.`;
    }

    citationLink(keys, text, form = "numeric") {
        const unique = [...new Set(keys)].filter(Boolean);
        if (!unique.length) return "";
        // 数字式沿用历史的 f=csl 标记：既有文档里的引用链接不改写也能被继续识别
        const safeForm = form === "author-date" || form === "narrative" ? form : "csl";
        const query = `?f=${encodeURIComponent(safeForm)}&zkeys=${encodeURIComponent(unique.join(","))}`;
        return `[${text}](zotero://select/library/items/${unique[0]}${query})`;
    }

    citationLinkKeys(href) {
        const value = String(href || "");
        const match = value.match(/zotero:\/\/select\/library\/items\/([^?)\s]+)(?:\?([^)\s]*))?/);
        if (!match) return [];
        const keys = [];
        for (const part of (match[2] || "").split("&")) {
            const separator = part.indexOf("=");
            if ((separator >= 0 ? part.slice(0, separator) : part) !== "zkeys") continue;
            const raw = separator >= 0 ? part.slice(separator + 1) : "";
            for (const key of decodeURIComponent(raw).split(",")) {
                if (key) keys.push(key);
            }
        }
        if (!keys.length) {
            for (const key of match[1].split(",")) {
                if (key) keys.push(key);
            }
        }
        return [...new Set(keys)];
    }

    citationLinkForm(href) {
        const match = String(href || "").match(/[?&]f=([^&)\s]+)/);
        const form = match ? decodeURIComponent(match[1]) : "";
        return CITATION_FORMS.includes(form) ? form : "numeric";
    }

    renumberCitationMarkdown(markdown, entries) {
        return replaceCitationLinks(markdown, (link) => {
            if (/[?&]bib=1\b/.test(link.href)) return null;
            if (!this.citationCardEligible(link.href)) return null;
            const keys = this.citationLinkKeys(link.href);
            if (!keys.length) return null;
            if (this.citationLinkForm(link.href) !== "numeric") return null;
            const citations = keys.map((key) => entries.find((entry) => entry.key === key));
            if (citations.some((entry) => !entry || !entry.number)) return null;
            return `[[${citations.map((entry) => entry.number).join(", ")}]](${link.href})`;
        });
    }

    mergeCitationEntries(existing, incoming) {
        const result = (existing || []).map((entry) => ({ ...entry }));
        (incoming || []).forEach((entry) => {
            const index = result.findIndex((candidate) => candidate.key === entry.key);
            if (index >= 0) result[index] = { ...result[index], ...entry, locator: entry.locator || result[index].locator || "" };
            else result.push({ ...entry });
        });
        return result;
    }

    plainTextFromHTML(html) {
        return String(html || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
            .replace(/\s+/g, " ")
            .replace(/\s+([.,;:!?])/g, "$1")
            .trim();
    }

    bibliographyEntries(html) {
        const source = String(html || "");
        const tagPattern = /<\/?div\b[^>]*>/gi;
        const entries = [];
        let match;
        while ((match = tagPattern.exec(source))) {
            if (!/^<div\b/i.test(match[0]) || !/class=["'][^"']*csl-entry/i.test(match[0])) continue;
            const entryStart = match.index;
            let depth = 1;
            let end = -1;
            while (depth > 0 && (match = tagPattern.exec(source))) {
                if (/^<div\b/i.test(match[0])) depth++;
                else depth--;
                if (depth === 0) end = match.index;
            }
            if (end >= 0) {
                const start = source.indexOf(">", entryStart) + 1;
                const text = this.plainTextFromHTML(source.slice(start, end));
                if (text) entries.push(text);
            }
        }
        return entries;
    }

    async formatBibliography(itemKeys, style = "apa") {
        const keys = [...new Set(itemKeys)];
        if (!keys.length) return [];
        try {
            const query = encodeURIComponent(keys.join(","));
            const existing = await this.zoteroRequest(`${USER_PREFIX}/items?itemKey=${query}`);
            const existingKeys = keys.filter((key) => (existing.data || []).some((item) => item.key === key));
            let entries = [];
            if (existingKeys.length) {
                const result = await this.zoteroRequest(`${USER_PREFIX}/items?itemKey=${encodeURIComponent(existingKeys.join(","))}&format=bib&style=${encodeURIComponent(style)}&linkwrap=1`);
                entries = this.bibliographyEntries(result.data);
            }
            return keys.map((key) => {
                const index = existingKeys.indexOf(key);
                if (index < 0 || !entries[index]) return { key, text: `[Missing Zotero item: ${key}]`, missing: true };
                return { key, text: entries[index], missing: false };
            });
        } catch {
            return keys.map((key) => ({ key, text: `[Missing Zotero item: ${key}]`, missing: true }));
        }
    }

    citationRegistryFromAttrs(attrs) {
        try {
            const entries = JSON.parse(attrs?.[ATTR_CITES] || "[]");
            return Array.isArray(entries) ? entries.filter((entry) => entry?.key) : [];
        } catch {
            return [];
        }
    }

    async saveCitationRegistry(docId, entries, style = this.settings.citationStyle) {
        return this.withExclusiveLock(`${PLUGIN_NAME}:document:${docId}`, async () => {
            const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
            const merged = this.mergeCitationEntries(this.citationRegistryFromAttrs(attrs), entries);
            await this.request("/api/attr/setBlockAttrs", {
                id: docId,
                attrs: { [ATTR_CITES]: JSON.stringify(merged), [ATTR_STYLE]: style }
            });
            return merged;
        });
    }

    async refreshBibliography(docId) {
        return this.withExclusiveLock(`${PLUGIN_NAME}:bibliography:${docId}`, async () => {
            const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
            const registry = this.citationRegistryFromAttrs(attrs);
            if (!registry.length) {
                const rows = await this.request("/api/query/sql", {
                    stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${docId}'`
                });
                for (const row of Array.isArray(rows) ? rows : []) {
                    await this.request("/api/block/deleteBlock", { id: row.block_id });
                }
                return;
            }
            const style = attrs[ATTR_STYLE] || this.settings.citationStyle;
            const entries = await this.formatBibliography(registry.map((entry) => entry.key), style);
            const snapshot = await this.readCitationSnapshot(docId);
            const nextSnapshot = { ...snapshot };
            const lines = entries.map((entry) => {
                let text = entry.text;
                if (entry.missing) {
                    const saved = snapshot[entry.key];
                    if (saved?.text) text = saved.text;
                    text = `${text}（${this.t("citationMissingItem")}）`;
                } else {
                    nextSnapshot[entry.key] = { text: entry.text };
                }
                return `- ${markdownText(text)} [↗](zotero://select/library/items/${entry.key}?bib=1)`;
            });
            const heading = this.bibliographyHeading();
            const body = heading ? `# ${heading}\n\n${lines.join("\n")}` : lines.join("\n");
            const markdown = `{{{row\n${body}\n}}}`;
            const rows = await this.request("/api/query/sql", {
                stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${docId}' LIMIT 1`
            });
            let blockId = rows?.[0]?.block_id;
            if (blockId) {
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: markdown, id: blockId });
            } else {
                const inserted = await this.request("/api/block/appendBlock", { dataType: "markdown", data: markdown, parentID: docId });
                blockId = inserted?.flatMap((result) => result.doOperations || []).find((operation) => operation.action === "insert")?.id;
            }
            if (!blockId) throw new Error("Unable to locate bibliography block");
            await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_BIB]: "true" } });
            await this.saveCitationSnapshot(docId, nextSnapshot);
        });
    }

    async refreshCitationTree(rootDocId) {
        return this.withExclusiveLock(`${PLUGIN_NAME}:citation-tree:${rootDocId}`, async () => {
            const pathInfo = await this.request("/api/filetree/getPathByID", { id: rootDocId });
            const rootHPath = await this.request("/api/filetree/getHPathByID", { id: rootDocId });
            const referencePath = `${rootHPath}/Reference`;
            const escapedRootHPath = rootHPath.replace(/'/g, "''").replace(/[%_]/g, "\\$&");
            const descendants = await this.request("/api/query/sql", {
                stmt: `SELECT id, hpath FROM blocks WHERE type = 'd' AND hpath LIKE '${escapedRootHPath}/%' ESCAPE '\\' ORDER BY hpath`
            });
            const documents = [{ id: rootDocId, hpath: rootHPath }, ...(descendants || []).filter((document) => document.hpath !== referencePath)];
            const allEntries = [];
            const citationNumbers = new Map();
            let style = this.settings.citationStyle;
            for (const document of documents) {
                const attrs = await this.request("/api/attr/getBlockAttrs", { id: document.id });
                const entries = this.citationRegistryFromAttrs(attrs).map((entry) => {
                    if (!citationNumbers.has(entry.key)) citationNumbers.set(entry.key, citationNumbers.size + 1);
                    return { ...entry, number: citationNumbers.get(entry.key) };
                });
                allEntries.push(...entries);
                style = attrs[ATTR_STYLE] || style;
                await this.request("/api/attr/setBlockAttrs", {
                    id: document.id,
                    attrs: { [ATTR_CITES]: JSON.stringify(entries), [ATTR_STYLE]: style }
                });
                const citationRows = await this.request("/api/query/sql", {
                    stmt: `SELECT id, markdown FROM blocks WHERE root_id = '${document.id}' AND markdown LIKE '%zotero://select/library/items/%'`
                });
                for (const row of Array.isArray(citationRows) ? citationRows : []) {
                    const markdown = this.renumberCitationMarkdown(row.markdown, entries);
                    if (markdown !== row.markdown) {
                        await this.request("/api/block/updateBlock", { dataType: "markdown", data: markdown, id: row.id });
                    }
                }
                const oldBibs = await this.request("/api/query/sql", {
                    stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${document.id}'`
                });
                for (const row of oldBibs || []) {
                    await this.request("/api/block/deleteBlock", { id: row.block_id });
                }
            }
            const registry = this.mergeCitationEntries([], allEntries);
            const existing = await this.request("/api/filetree/getIDsByHPath", { notebook: pathInfo.notebook, path: referencePath });
            const referenceId = existing?.[0] || await this.request("/api/filetree/createDocWithMd", {
                notebook: pathInfo.notebook,
                path: referencePath,
                markdown: ""
            });
            await this.request("/api/attr/setBlockAttrs", {
                id: referenceId,
                attrs: { [ATTR_CITES]: JSON.stringify(registry), [ATTR_STYLE]: style }
            });
            await this.refreshBibliography(referenceId);
            return registry.map((entry) => entry.key);
        });
    }

    async syncConnectedCollection(rootDocId) {
        await this.refreshLibrary(false);
        const itemKeys = await this.refreshCitationTree(rootDocId);
        const synchronize = async () => {
            const collectionKey = await this.ensureResearchCollection(`【【Connected Documents】】→ ${rootDocId}`);
            const missingItemKeys = [];
            for (const key of new Set(itemKeys)) {
                const item = this.library.items.find((candidate) => candidate.key === key);
                if (!item) missingItemKeys.push(key);
                else await this.assignResearchCollection(item, collectionKey);
            }
            if (missingItemKeys.length) {
                const error = new Error(`以下引用在 Zotero 文库中不存在：${missingItemKeys.join(", ")}`);
                error.missingItemKeys = missingItemKeys;
                throw error;
            }
            return collectionKey;
        };
        try {
            return await synchronize();
        } catch (error) {
            if (error.status !== 412) throw error;
            await this.refreshLibrary(false);
            return synchronize();
        }
    }

    async syncCurrentCitationTree() {
        const editor = getActiveEditor();
        const rootDocId = editor?.protyle?.block?.rootID;
        if (!rootDocId) throw new Error("请先打开顶层文档");
        await this.syncConnectedCollection(rootDocId);
    }

    citationMarkdown(items, form = this.settings.citationForm, registry = []) {
        const keys = items.map((item) => item.key);
        if (form === "numeric") {
            const numbers = items.map((item, index) => {
                const foundIndex = registry.findIndex((entry) => entry.key === item.key);
                const found = registry[foundIndex];
                return found?.number || (foundIndex >= 0 ? foundIndex + 1 : registry.length + index + 1);
            });
            return this.citationLink(keys, `[${numbers.join(", ")}]`, form);
        }
        const text = items.map((item) => this.citationText(item, form, registry.findIndex((entry) => entry.key === item.key) + 1)).join("; ");
        return this.citationLink(keys, text, form);
    }

    // 思源 3.8.12 把插入入口从 protyle.insert 挪到了 protyle.getInstance().insert，签名一致；
    // 两个都探不到就明确报错，不要静默什么都不做。
    insertAtCursor(editor, markdown, blockMode = true) {
        const protyle = editor?.protyle;
        if (typeof protyle?.insert === "function") {
            protyle.insert(markdown, blockMode);
            return "protyle";
        }
        const instance = typeof protyle?.getInstance === "function" ? protyle.getInstance() : null;
        if (typeof instance?.insert === "function") {
            instance.insert(markdown, blockMode);
            return "instance";
        }
        throw new Error(this.t("insertUnavailable"));
    }

    async insertCitations(items, options = {}) {
        const editor = getActiveEditor();
        const docId = editor?.protyle?.block?.rootID;
        if (!docId) throw new Error(this.t("openDocumentFirst"));
        return this.withExclusiveLock(`${PLUGIN_NAME}:document:${docId}`, async () => {
            const form = options.form || this.settings.citationForm;
            const style = options.style || this.settings.citationStyle;
            const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
            const existing = this.citationRegistryFromAttrs(attrs);
            const incoming = items.map((item) => ({ key: item.key, form, locator: options.locator || "" }));
            const merged = this.mergeCitationEntries(existing, incoming);
            await this.request("/api/attr/setBlockAttrs", {
                id: docId,
                attrs: { [ATTR_CITES]: JSON.stringify(merged), [ATTR_STYLE]: style }
            });
            try {
                this.insertAtCursor(editor, this.citationMarkdown(items, form, merged), true);
            } catch (error) {
                await this.request("/api/attr/setBlockAttrs", {
                    id: docId,
                    attrs: { [ATTR_CITES]: attrs[ATTR_CITES] || "[]", [ATTR_STYLE]: attrs[ATTR_STYLE] || style }
                });
                throw error;
            }
            await this.refreshBibliography(docId);
        });
    }

    // 选择器里点「插入」时解析选中的条目；一个都没选中（或选中的键已不在文库里）时给出提示，
    // 而不是静默返回——原来点下去什么都不会发生，用户无从判断是没选还是选错了。
    resolveCitationSelection(keys) {
        const wanted = Array.isArray(keys) ? keys : [];
        const items = wanted.map((key) => this.library.items.find((item) => item.key === key)).filter(Boolean);
        const notified = items.length === 0;
        if (notified) showMessage(this.t("selectCitationFirst"));
        return { items, notified };
    }

    openCitationSelector() {
        const dialog = new Dialog({
            title: this.t("insertCitation"),
            content: `<div class="b3-dialog__content"><input class="b3-text-field fn__block" data-citation-search placeholder="${this.t("search")}"><div class="siyuan-plugin-zotero-notes__citation-list"></div><div class="fn__hr"></div><select class="b3-select" data-citation-form><option value="numeric">Numeric</option><option value="author-date">Author-date</option><option value="narrative">Narrative</option></select><select class="b3-select" data-citation-style><option value="ieee">IEEE</option><option value="apa">APA 7</option><option value="china-national-standard-gb-t-7714-2015-numeric">GB/T 7714</option></select></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-citation-insert>${this.t("insertCitation")}</button></div>`,
            width: "680px",
            height: "600px"
        });
        this.prepareDialog(dialog);
        const search = dialog.element.querySelector("[data-citation-search]");
        const list = dialog.element.querySelector(".siyuan-plugin-zotero-notes__citation-list");
        const form = dialog.element.querySelector("[data-citation-form]");
        const style = dialog.element.querySelector("[data-citation-style]");
        form.value = this.settings.citationForm;
        style.value = this.settings.citationStyle;
        const selected = new Set();
        const renderItems = () => {
            const query = search.value.trim().toLocaleLowerCase();
            const items = this.library.items.filter((item) => !query || this.matches(item, query));
            list.replaceChildren();
            items.forEach((item) => {
                const label = element("label", "siyuan-plugin-zotero-notes__citation-choice");
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.value = item.key;
                checkbox.checked = selected.has(item.key);
                checkbox.addEventListener("change", () => {
                    if (checkbox.checked) selected.add(item.key);
                    else selected.delete(item.key);
                });
                label.append(checkbox, element("span", "", `${itemTitle(item)} (${itemYear(item)})`));
                list.append(label);
            });
        };
        search.addEventListener("input", renderItems);
        renderItems();
        dialog.element.querySelector("[data-citation-insert]").addEventListener("click", () => {
            const { items } = this.resolveCitationSelection(Array.from(selected));
            if (!items.length) return;
            this.enqueue(async () => {
                await this.insertCitations(items, { form: form.value, style: style.value });
                dialog.destroy();
            });
        });
    }

    /* ---------------- 引用引擎：编号 / 文末表 / 快照 / 撤销 ---------------- */

    async updateSettings(patch) {
        this.settings = this.normalizeSettings({ ...this.settings, ...(patch || {}) });
        this.settingsDraft = { ...this.settings };
        await this.saveData("settings.json", this.settings);
        return this.settings;
    }

    bibliographyHeading() {
        const value = cleanText(this.settings.bibliographyHeading);
        if (!value || value === "auto") return this.t("bibliographyHeading");
        if (value === "none") return "";
        return value;
    }

    citationLabel(keys, form, numbers) {
        const items = keys.map((key) => this.library.items.find((item) => item.key === key)).filter(Boolean);
        if (!items.length) return "";
        if (form === "numeric") {
            const values = keys.map((key) => numbers?.get(key)).filter((value) => value !== undefined && value !== null);
            if (!values.length) return "";
            return `[${values.join(", ")}]`;
        }
        return items.map((item) => this.citationText(item, form, numbers?.get(item.key))).join("; ");
    }

    async documentCitationSites(docId) {
        const exported = await this.request("/api/export/exportMdContent", { id: docId });
        const content = String(exported?.content || "");
        const sites = [];
        for (const link of findCitationLinks(content)) {
            if (/[?&]bib=1\b/.test(link.href)) continue;
            // 文件表里的「选中」链接指向附件、既没有引用参数也不是文库条目，不能算引用站点，
            // 否则重算注册表时会把附件键写进去、文末出现「Missing Zotero item」。
            if (!this.citationCardEligible(link.href)) continue;
            sites.push({
                text: unescapeCitationLabel(link.label),
                href: link.href,
                keys: this.citationLinkKeys(link.href),
                form: this.citationLinkForm(link.href)
            });
        }
        return sites;
    }

    async citationNumbers(docId) {
        const sites = await this.documentCitationSites(docId);
        const numbers = new Map();
        for (const site of sites) {
            for (const key of site.keys) {
                if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
            }
        }
        return { sites, numbers };
    }

    rewriteCitationMarkdown(markdown, numbers) {
        return replaceCitationLinks(markdown, (link) => {
            if (/[?&]bib=1\b/.test(link.href)) return null;
            if (!this.citationCardEligible(link.href)) return null;
            const keys = this.citationLinkKeys(link.href);
            if (!keys.length) return null;
            const form = this.citationLinkForm(link.href);
            const label = this.citationLabel(keys, form, numbers);
            if (!label) return null;
            return this.citationLink(keys, label, form) || null;
        });
    }

    async rewriteCitationBlocks(docId, numbers) {
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT id, markdown FROM blocks WHERE root_id = '${docId}' AND markdown LIKE '%zotero://select/library/items/%'`
        });
        let changed = 0;
        for (const row of Array.isArray(rows) ? rows : []) {
            const markdown = String(row.markdown || "");
            const next = this.rewriteCitationMarkdown(markdown, numbers);
            if (next !== markdown) {
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: next, id: row.id });
                changed++;
            }
        }
        return changed;
    }

    async readCitationSnapshot(docId) {
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
        try {
            const data = JSON.parse(attrs?.[ATTR_BIBSNAP] || "{}");
            return data && typeof data === "object" ? data : {};
        } catch {
            return {};
        }
    }

    async saveCitationSnapshot(docId, snapshot) {
        await this.request("/api/attr/setBlockAttrs", { id: docId, attrs: { [ATTR_BIBSNAP]: JSON.stringify(snapshot || {}) } });
    }

    async refreshDocumentCitations(docId) {
        const { sites, numbers } = await this.citationNumbers(docId);
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
        const previous = this.citationRegistryFromAttrs(attrs);
        const registry = [];
        const seen = new Set();
        for (const site of sites) {
            for (const key of site.keys) {
                if (seen.has(key)) continue;
                seen.add(key);
                const existing = previous.find((entry) => entry.key === key);
                registry.push(existing ? { ...existing, form: existing.form || site.form } : { key, form: site.form, locator: "" });
            }
        }
        await this.request("/api/attr/setBlockAttrs", {
            id: docId,
            attrs: { [ATTR_CITES]: JSON.stringify(registry), [ATTR_STYLE]: this.settings.citationStyle }
        });
        await this.rewriteCitationBlocks(docId, numbers);
        await this.refreshBibliography(docId);
        return registry.length;
    }

    stripBlockAttributes(kramdown) {
        return String(kramdown || "").replace(/\{:([^{}\n]*)\}/g, (match, body) => {
            const cleaned = body.replace(/\s*id="[^"]*"/g, "").replace(/\s*updated="[^"]*"/g, "").trim();
            return cleaned ? `{:${cleaned}}` : "";
        });
    }

    async patchCitationAt(anchor, mutate) {
        const blockId = anchor?.blockId;
        if (!blockId) throw new Error(this.t("noCitationFound"));
        const result = await this.request("/api/block/getBlockKramdown", { id: blockId });
        const kramdown = String(result?.kramdown || "");
        let changed = false;
        const next = replaceCitationLinks(kramdown, (link) => {
            const keys = this.citationLinkKeys(link.href);
            if (!keys.length || keys.join(",") !== anchor.keys.join(",")) return null;
            if (/[?&]bib=1\b/.test(link.href)) return null;
            const outcome = mutate({ keys, text: unescapeCitationLabel(link.label), form: this.citationLinkForm(link.href) });
            if (!outcome) return null;
            changed = true;
            if (outcome.remove) return "";
            return this.citationLink(outcome.keys, outcome.text, outcome.form) || null;
        });
        if (!changed) return false;
        const snapshot = await this.captureCitationSnapshot(anchor.docId, blockId);
        this.pushCitationUndo(anchor.docId, [{ id: blockId, kramdown }], "修改引用", snapshot);
        await this.request("/api/block/updateBlock", { dataType: "markdown", data: this.stripBlockAttributes(next), id: blockId });
        return true;
    }

    // 撤销要能回滚整次操作改动的块：被改的引用块、文末文献表块，以及文档上的引用登记属性。
    async captureCitationSnapshot(docId, editedBlockId = "") {
        const snapshot = { attrs: null, bibBlock: null };
        if (!docId) return snapshot;
        try {
            const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
            const source = attrs && typeof attrs === "object" ? attrs : {};
            snapshot.attrs = {
                [ATTR_CITES]: source[ATTR_CITES] ?? "",
                [ATTR_STYLE]: source[ATTR_STYLE] ?? "",
                [ATTR_BIBSNAP]: source[ATTR_BIBSNAP] ?? ""
            };
        } catch {}
        try {
            const rows = await this.request("/api/query/sql", {
                stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${sqlQuote(docId)}' LIMIT 1`
            });
            const bibId = rows?.[0]?.block_id;
            if (bibId && bibId !== editedBlockId) {
                const current = await this.request("/api/block/getBlockKramdown", { id: bibId });
                snapshot.bibBlock = { id: bibId, kramdown: String(current?.kramdown || "") };
            }
        } catch {}
        return snapshot;
    }

    pushCitationUndo(docId, blocks, label, snapshot = null) {
        if (!this.citationUndo) this.citationUndo = new Map();
        const stack = this.citationUndo.get(docId) || [];
        stack.push({
            ts: Date.now(),
            label: label || "引用操作",
            blocks: blocks || [],
            attrs: snapshot?.attrs || null,
            bibBlock: snapshot?.bibBlock || null
        });
        while (stack.length > 20) stack.shift();
        this.citationUndo.set(docId, stack);
    }

    async undoLastCitation(preferredDocId = "") {
        const stacks = this.citationUndo || new Map();
        const explicitDocId = cleanText(preferredDocId);
        let docId = explicitDocId || getActiveEditor()?.protyle?.block?.rootID || "";
        if (!explicitDocId && !stacks.get(docId)?.length) {
            let best = "";
            let bestTs = 0;
            for (const [id, stack] of stacks) {
                const ts = stack.length ? stack[stack.length - 1].ts : 0;
                if (ts > bestTs) {
                    bestTs = ts;
                    best = id;
                }
            }
            docId = best;
        }
        const stack = stacks.get(docId) || [];
        if (!stack.length) {
            showMessage("这篇文档没有可撤销的引用操作。", 4000);
            return { status: "empty", docId };
        }
        const entry = stack.pop();
        let restored = 0;
        for (const block of entry.blocks || []) {
            try {
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: block.kramdown, id: block.id });
                restored++;
            } catch (error) {
                console.warn("Zotero citation undo failed", errorMessage(error));
            }
        }
        if (entry.bibBlock?.id && !(entry.blocks || []).some((block) => block.id === entry.bibBlock.id)) {
            try {
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: entry.bibBlock.kramdown, id: entry.bibBlock.id });
                restored++;
            } catch (error) {
                console.warn("Zotero citation undo failed", errorMessage(error));
            }
        }
        if (entry.attrs && typeof entry.attrs === "object" && Object.keys(entry.attrs).length && docId) {
            try {
                await this.request("/api/attr/setBlockAttrs", { id: docId, attrs: entry.attrs });
            } catch (error) {
                console.warn("Zotero citation undo failed", errorMessage(error));
            }
        }
        showMessage(`已撤销「${entry.label}」，回滚 ${restored} 个块（还可撤销 ${stack.length} 步）`, 4000);
        return { status: "undone", docId, label: entry.label, restored, remaining: stack.length };
    }

    citationContextAnchor(event) {
        const target = event?.target;
        const node = target?.closest?.('[data-href*="zotero://select"], a[href*="zotero://select"]');
        if (!node) return null;
        const href = node.getAttribute("data-href") || node.getAttribute("href") || "";
        if (!href || /[?&]bib=1\b/.test(href)) return null;
        const keys = this.citationLinkKeys(href);
        if (!keys.length) return null;
        const blockNode = node.closest("[data-node-id]");
        return {
            href,
            text: node.textContent || "",
            keys,
            form: this.citationLinkForm(href),
            blockId: blockNode?.getAttribute("data-node-id") || "",
            docId: "",
            at: Date.now()
        };
    }

    freshCitationAnchor() {
        const anchor = this.citationContext;
        if (!anchor || !anchor.keys.length) return null;
        if (Date.now() - (anchor.at || 0) > 8000) return null;
        return anchor;
    }

    freshZoteroLink() {
        const link = this.zoteroLinkContext;
        if (!link?.href) return null;
        if (Date.now() - (link.at || 0) > 8000) return null;
        return link;
    }

    captureZoteroLink(event) {
        const href = this.zoteroLinkFromEvent(event);
        this.zoteroLinkContext = href ? { href, at: Date.now() } : null;
        if (href) this.appendZoteroLinkMenuItem();
        return this.zoteroLinkContext;
    }

    // 右键链接时思源打开的是自带的链接菜单，不会触发插件监听的文档菜单事件；这里把入口补进已打开的菜单。
    appendZoteroLinkMenuItem() {
        const link = this.freshZoteroLink();
        if (!link) return;
        setTimeout(() => {
            if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
            const menu = [...document.querySelectorAll(".b3-menu")].find((el) => el.getBoundingClientRect().width > 0);
            if (!menu) return;
            const anchor = this.freshCitationAnchor();
            if (anchor) anchor.docId = anchor.docId || getActiveEditor()?.protyle?.block?.rootID || "";
            const entries = [{ icon: "iconZotero", label: this.t("openZoteroLink"), run: () => this.openZoteroUri(link.href) }];
            if (anchor) {
                entries.push(
                    { icon: "iconEdit", label: `${this.t("editCitation")}…`, run: () => this.enqueue(() => this.editCitationAt(anchor)) },
                    { icon: "iconFont", label: this.t("citationFormNumeric"), run: () => this.enqueue(() => this.setCitationFormAt(anchor, "numeric")) },
                    { icon: "iconFont", label: this.t("citationFormAuthorDate"), run: () => this.enqueue(() => this.setCitationFormAt(anchor, "author-date")) },
                    { icon: "iconFont", label: this.t("citationFormNarrative"), run: () => this.enqueue(() => this.setCitationFormAt(anchor, "narrative")) },
                    { icon: "iconSettings", label: `${this.t("citationStyle")}…`, run: () => this.openCitationStyleDialog() },
                    { icon: "iconDown", label: this.t("locateCitation"), run: () => this.enqueue(() => this.locateCitationInBibliography(anchor)) },
                    { icon: "iconRefresh", label: this.t("refreshCitations"), run: () => this.enqueue(() => this.refreshDocumentCitations(anchor.docId)) }
                );
            }
            this.appendHostMenuEntries(menu, entries);
        }, 0);
    }

    // 宿主的链接菜单只在自己的菜单项处理函数里关闭（冒泡的点击不会让它关闭），
    // 所以补进来的入口点完要自己把它关掉：菜单实例登记在 window.siyuan.menus 上，关闭接口是 remove()。
    closeHostMenu(menuElement) {
        const menus = typeof window !== "undefined" ? window.siyuan?.menus : null;
        const list = Array.isArray(menus) ? menus : menus && typeof menus === "object" ? Object.values(menus) : [];
        const target = list.find((candidate) => candidate?.element === menuElement || menuElement?.contains?.(candidate?.element));
        if (!target) return false;
        try {
            target.remove?.();
        } catch {}
        return true;
    }

    zoteroLinkFromEvent(event) {
        const node = event?.target?.closest?.('[data-href^="zotero://"], a[href^="zotero://"]');
        if (!node) return "";
        const href = node.getAttribute("data-href") || node.getAttribute("href") || "";
        return href.startsWith("zotero://") ? href : "";
    }

    zoteroLinkType(href) {
        const value = String(href || "");
        if (!value.startsWith("zotero://")) return "";
        if (/^zotero:\/\/select\//i.test(value)) return "citation";
        if (/^zotero:\/\/open-pdf\//i.test(value)) return /[?&]annotation=/.test(value) ? "annotation" : "pdf";
        return "other";
    }

    citationLinkBehavior() {
        const value = this.settings?.citationLinkBehavior;
        return CITATION_LINK_BEHAVIORS.includes(value) ? value : DEFAULT_SETTINGS.citationLinkBehavior;
    }

    // 只有真正的引用链接才出信息卡：正文引用带 zkeys/f 参数，文献表的 ↗ 链接指向文库条目；
    // 标注区里指向附件的「选中」链接既没有引用参数、键也不在文库条目里，按显式跳转处理。
    citationCardEligible(href) {
        const value = String(href || "");
        if (!/^zotero:\/\/select\//i.test(value)) return false;
        if (/[?&](zkeys|f)=/.test(value)) return true;
        const items = this.library?.items || [];
        return this.citationLinkKeys(value).some((key) => items.some((item) => item.key === key));
    }

    pluginLinkFromEvent(event) {
        const node = event?.target?.closest?.('[data-href^="zotero-notes://"], a[href^="zotero-notes://"]');
        if (!node) return "";
        const href = node.getAttribute("data-href") || node.getAttribute("href") || "";
        return href.startsWith("zotero-notes://") ? href : "";
    }

    handlePluginLink(href) {
        const match = /^zotero-notes:\/\/([a-z-]+)(?:\?(.*))?$/i.exec(String(href || ""));
        if (!match) return false;
        const command = match[1].toLowerCase();
        const params = new URLSearchParams(match[2] || "");
        if (command === "edit") {
            const itemKey = params.get("item") || "";
            const item = (this.library?.items || []).find((candidate) => candidate.key === itemKey);
            if (!item) {
                showMessage("没有找到对应的 Zotero 文献，请先刷新文库。");
                return false;
            }
            const run = () => this.openItemEditDialog(item);
            if (typeof this.runDetached === "function") this.runDetached(run);
            else Promise.resolve().then(run).catch(() => {});
            return true;
        }
        if (command === "refresh") {
            const itemKey = params.get("item") || "";
            const item = (this.library?.items || []).find((candidate) => candidate.key === itemKey);
            if (!item) {
                showMessage("没有找到对应的 Zotero 文献，请先刷新文库。");
                return false;
            }
            const run = () => this.refreshHomepage(item, { fresh: true, notify: true });
            if (typeof this.enqueueStrict === "function") this.enqueueStrict(run).catch((error) => this.reportFailure?.(error));
            else Promise.resolve().then(run).catch(() => {});
            return true;
        }
        return false;
    }

    handleZoteroLinkClick(event) {
        if (typeof event?.button === "number" && event.button !== 0) return;
        const pluginHref = this.pluginLinkFromEvent(event);
        if (pluginHref) {
            event.preventDefault();
            event.stopPropagation();
            this.handlePluginLink(pluginHref);
            return;
        }
        const href = this.zoteroLinkFromEvent(event);
        if (!href) return;
        // 思源会把链接当成内部链接处理，zotero:// 必须由插件自己决定怎么响应。
        event.preventDefault();
        event.stopPropagation();
        const type = this.zoteroLinkType(href);
        // PDF 跳转、标注链接、未知 zotero:// 链接，以及标注区里指向附件的「选中」链接，都是显式跳转意图；
        // 只有真正的引用链接才按设置处理。
        if (type !== "citation" || event.ctrlKey || event.metaKey || !this.citationCardEligible(href)) {
            this.openZoteroUri(href);
            return;
        }
        const behavior = this.citationLinkBehavior();
        if (behavior === "always") {
            this.openZoteroUri(href);
            return;
        }
        if (behavior === "ctrl") return;
        this.toggleCitationCard(event, href);
    }

    toggleCitationCard(event, href) {
        if (this.citationCard?.href === href) {
            this.closeCitationCard();
            return false;
        }
        this.closeCitationCard();
        const anchor = this.citationContextAnchor(event) || {
            href,
            text: "",
            keys: this.citationLinkKeys(href),
            form: this.citationLinkForm(href),
            blockId: "",
            docId: "",
            at: Date.now()
        };
        anchor.docId = anchor.docId || getActiveEditor()?.protyle?.block?.rootID || "";
        const node = event?.target?.closest?.('[data-href^="zotero://"], a[href^="zotero://"]');
        const item = this.library.items.find((candidate) => candidate.key === anchor.keys[0]);
        const card = element("div", "siyuan-plugin-zotero-notes__citation-card");
        card.setAttribute("role", "dialog");
        card.append(element("div", "siyuan-plugin-zotero-notes__citation-card-title", item ? itemTitle(item) : (anchor.text || this.t("noTitle"))));
        const meta = [item ? itemAuthors(item) : "", item ? itemYear(item) : "", item ? cleanText(item.data?.publicationTitle || item.data?.journalAbbreviation || "") : ""].filter(Boolean).join(" · ");
        if (meta) card.append(element("div", "siyuan-plugin-zotero-notes__citation-card-meta", meta));
        const actions = element("div", "siyuan-plugin-zotero-notes__citation-card-actions");
        const open = element("button", "b3-button b3-button--outline", this.t("openInZotero"));
        open.type = "button";
        open.addEventListener("click", () => {
            this.closeCitationCard();
            this.openZoteroUri(href);
        });
        const edit = element("button", "b3-button b3-button--outline", this.t("editCitation"));
        edit.type = "button";
        edit.addEventListener("click", () => {
            this.closeCitationCard();
            this.enqueue(() => this.editCitationAt(anchor));
        });
        const locate = element("button", "b3-button b3-button--outline", this.t("locateCitation"));
        locate.type = "button";
        locate.addEventListener("click", () => {
            this.closeCitationCard();
            this.enqueue(() => this.locateCitationInBibliography(anchor));
        });
        actions.append(open, edit, locate);
        card.append(actions);
        document.body.append(card);
        const onKey = (keyEvent) => {
            if (keyEvent.key !== "Escape") return;
            keyEvent.preventDefault();
            this.closeCitationCard();
        };
        const onOutside = (clickEvent) => {
            const target = clickEvent?.target;
            if (card.contains?.(target) || node?.contains?.(target)) return;
            this.closeCitationCard();
        };
        this.citationCard = {
            href,
            element: card,
            cleanup: () => {
                window.removeEventListener("keydown", onKey, true);
                window.removeEventListener("click", onOutside, true);
            }
        };
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("click", onOutside, true);
        this.positionCitationCard(card, node);
        return true;
    }

    positionCitationCard(card, node) {
        const rect = node?.getBoundingClientRect?.();
        const width = card.offsetWidth || 320;
        const height = card.offsetHeight || 120;
        const viewportWidth = window.innerWidth || 1280;
        const viewportHeight = window.innerHeight || 800;
        let left = rect ? rect.left : 24;
        let top = rect ? rect.bottom + 6 : 24;
        if (left + width > viewportWidth - 12) left = Math.max(12, viewportWidth - width - 12);
        if (top + height > viewportHeight - 12) top = Math.max(12, (rect ? rect.top : 24) - height - 6);
        card.style.left = `${Math.round(left)}px`;
        card.style.top = `${Math.round(top)}px`;
    }

    closeCitationCard() {
        const card = this.citationCard;
        if (!card) return false;
        card.cleanup?.();
        card.element?.remove?.();
        this.citationCard = null;
        return true;
    }

    openZoteroUri(uri) {
        if (!uri || !uri.startsWith("zotero://")) return false;
        window.open(uri);
        return true;
    }

    boundItemForDocument(docId) {
        if (!docId) return null;
        const entry = Object.entries(this.bindings).find(([, binding]) => binding.parentDocId === docId || binding.noteDocId === docId);
        if (!entry) return null;
        return this.library.items.find((candidate) => candidate.key === entry[1].itemKey) || null;
    }

    activeDocumentItem() {
        return this.boundItemForDocument(getActiveEditor()?.protyle?.block?.rootID || "");
    }

    async openActiveDocumentPdf() {
        const item = this.activeDocumentItem();
        if (!item) {
            showMessage(this.t("noBoundDocument"));
            return { status: "aborted" };
        }
        return this.openItemPdf(item);
    }

    async openActiveDocumentAnnotations() {
        const item = this.activeDocumentItem();
        if (!item) {
            showMessage(this.t("noBoundDocument"));
            return { status: "aborted" };
        }
        return this.openAnnotationPicker(item);
    }

    async editCitationAt(anchor) {
        const docId = anchor.docId || getActiveEditor()?.protyle?.block?.rootID;
        if (!docId) throw new Error("请先打开文档。");
        const { numbers } = await this.citationNumbers(docId);
        const dialog = new Dialog({
            title: this.t("editCitation"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body"><strong>当前引用</strong><div data-cite-current></div><div class="fn__hr"></div><input class="b3-text-field fn__block" data-cite-search placeholder="${this.t("search")}"><div data-cite-results></div></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-cite-apply>${this.t("save")}</button></div>`,
            width: "min(620px, calc(100vw - 24px))"
        });
        this.prepareDialog(dialog);
        const current = dialog.element.querySelector("[data-cite-current]");
        const results = dialog.element.querySelector("[data-cite-results]");
        const search = dialog.element.querySelector("[data-cite-search]");
        const selected = new Set(anchor.keys);
        const renderCurrent = () => {
            current.replaceChildren();
            for (const key of selected) {
                const item = this.library.items.find((candidate) => candidate.key === key);
                const row = element("label", "siyuan-plugin-zotero-notes__citation-choice");
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.checked = true;
                checkbox.addEventListener("change", () => {
                    if (checkbox.checked) selected.add(key);
                    else selected.delete(key);
                });
                row.append(checkbox, element("span", "", item ? `${itemTitle(item)} (${itemYear(item)})` : `${key}（${this.t("citationMissingItem")}）`));
                current.append(row);
            }
            if (!selected.size) current.append(element("p", "siyuan-plugin-zotero-notes__empty", this.t("noCitationFound")));
        };
        const renderResults = () => {
            const query = search.value.trim().toLocaleLowerCase();
            results.replaceChildren();
            for (const item of this.library.items.filter((candidate) => !query || this.matches(candidate, query)).slice(0, 60)) {
                const row = element("label", "siyuan-plugin-zotero-notes__citation-choice");
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.checked = selected.has(item.key);
                checkbox.addEventListener("change", () => {
                    if (checkbox.checked) selected.add(item.key);
                    else selected.delete(item.key);
                    renderCurrent();
                });
                row.append(checkbox, element("span", "", `${itemTitle(item)} (${itemYear(item)})`));
                results.append(row);
            }
        };
        search.addEventListener("input", renderResults);
        renderCurrent();
        renderResults();
        dialog.element.querySelector("[data-cite-apply]").addEventListener("click", () => {
            dialog.destroy();
            this.enqueue(async () => {
                const keys = [...selected];
                if (!keys.length) {
                    await this.patchCitationAt(anchor, () => ({ remove: true }));
                } else {
                    const label = this.citationLabel(keys, anchor.form, numbers) || anchor.text;
                    await this.patchCitationAt(anchor, () => ({ keys, text: label, form: anchor.form }));
                }
                await this.refreshDocumentCitations(docId);
            });
        });
    }

    async setCitationFormAt(anchor, form) {
        const docId = anchor.docId || getActiveEditor()?.protyle?.block?.rootID;
        if (!docId) throw new Error("请先打开文档。");
        const { numbers } = await this.citationNumbers(docId);
        const label = this.citationLabel(anchor.keys, form, numbers);
        if (!label) throw new Error(this.t("noCitationFound"));
        await this.patchCitationAt(anchor, () => ({ keys: anchor.keys, text: label, form }));
    }

    async locateCitationInBibliography(anchor) {
        const docId = anchor.docId || getActiveEditor()?.protyle?.block?.rootID;
        if (!docId) throw new Error("请先打开文档。");
        const rows = await this.request("/api/query/sql", {
            stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_BIB}' AND b.root_id = '${docId}' LIMIT 1`
        });
        const blockId = rows?.[0]?.block_id;
        if (!blockId) {
            showMessage("本文档还没有文末文献表，插入引用或执行「刷新本篇引用」后即可定位。", 5000);
            return;
        }
        this.focusBlock(blockId);
        showMessage(`已定位到文末文献表（${anchor.keys.length} 条引用）`, 3000);
    }

    focusBlock(blockId) {
        const node = document.querySelector(`[data-node-id="${blockId}"]`);
        if (!node) return false;
        node.scrollIntoView({ block: "center" });
        node.classList.add("siyuan-plugin-zotero-notes__flash");
        setTimeout(() => node.classList.remove("siyuan-plugin-zotero-notes__flash"), 1900);
        return true;
    }

    openCitationStyleDialog() {
        const options = CITATION_STYLES.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
        const dialog = new Dialog({
            title: this.t("citationStyle"),
            content: `<div class="b3-dialog__content"><select class="b3-select fn__block" data-cite-style>${options}</select></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-cite-style-apply>${this.t("save")}</button></div>`,
            width: "420px"
        });
        this.prepareDialog(dialog);
        const select = dialog.element.querySelector("[data-cite-style]");
        select.value = this.settings.citationStyle;
        dialog.element.querySelector("[data-cite-style-apply]").addEventListener("click", () => {
            dialog.destroy();
            this.enqueue(async () => {
                await this.updateSettings({ citationStyle: select.value });
                const docId = getActiveEditor()?.protyle?.block?.rootID;
                if (docId) await this.refreshDocumentCitations(docId);
                showMessage(`引用样式已切换为 ${select.options[select.selectedIndex].text}`, 3000);
            });
        });
    }

    /* ---------------- 环境自检 / 引导 / 文献库增强 ---------------- */

    async openEnvironmentCheck() {
        const dialog = new Dialog({
            title: this.t("environmentCheck"),
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body" data-env-report><p class="siyuan-plugin-zotero-notes__meta">正在检查…</p></div>`,
            width: "min(560px, calc(100vw - 24px))"
        });
        this.prepareDialog(dialog);
        const report = dialog.element.querySelector("[data-env-report]");
        const row = (label, ok, detail) => {
            const node = element("div", "siyuan-plugin-zotero-notes__env-row");
            node.append(element("strong", "", `${ok ? "✓" : "✗"} ${label}`));
            node.append(element("span", "siyuan-plugin-zotero-notes__meta", detail || ""));
            return node;
        };
        let zoteroOK = false;
        let zoteroDetail = "";
        try {
            const result = await this.zoteroPage(`${USER_PREFIX}/items?limit=1`);
            zoteroOK = !!result.serverID;
            zoteroDetail = zoteroOK ? `文库 ID ${result.serverID}` : "未返回文库 ID";
        } catch (error) {
            zoteroDetail = errorMessage(error);
        }
        let pdfOK = false;
        let pdfDetail = "";
        const executable = cleanText(this.settings.pdf2zhPath) || "pdf2zh";
        try {
            const result = await this.defaultProcessRunner(executable, ["--help"], { signal: AbortSignal.timeout(15000) });
            pdfOK = !result || result.code === 0;
            pdfDetail = pdfOK ? "可执行" : `退出码 ${result?.code}`;
        } catch (error) {
            pdfDetail = errorMessage(error);
        }
        const secrets = Array.isArray(this.settings.translationSecretNames) ? this.settings.translationSecretNames : [];
        report.replaceChildren(
            row("Zotero 连接", zoteroOK, zoteroDetail),
            row("pdf2zh 可执行文件", pdfOK, `${executable} · ${pdfDetail}`),
            row("翻译密钥名称", secrets.length > 0, secrets.length ? secrets.join(", ") : "未配置（仅翻译时需要）"),
            row("文库条目", true, `${this.library.items.length} 篇`),
            row("论文文档绑定", Object.keys(this.bindings || {}).length > 0, `${Object.keys(this.bindings || {}).length} 篇`)
        );
    }

    openOnboarding() {
        const steps = [
            {
                title: "1 · 选择存放笔记本",
                text: "在插件设置里选择论文笔记所在的笔记本。插件会在该笔记本下建立 Zotero 根文档，所有论文页都放在它下面。",
                action: { label: "打开插件设置", run: () => this.openSetting() }
            },
            {
                title: "2 · 刷新文库索引",
                text: "在左侧 Zotero 文库面板点「刷新文库」，把 Zotero 条目读进思源。刷新只建立索引，不会批量创建文档。",
                action: { label: "立即刷新文库", run: () => this.refreshLibrary(true) }
            },
            {
                title: "3 · 创建论文笔记",
                text: "在文库条目上点「新建笔记」，插件会创建论文页与可写的 Note 子文档；写完后可一键回传到 Zotero 子笔记。",
                action: { label: "打开 Zotero 文库", run: () => this.focusDock() }
            },
            {
                title: "4 · 插入引用",
                text: "编辑器里输入 /zotero 回车即可插入引用；右键引用可编辑条目、切换形态与样式，或定位到文末文献表。",
                action: { label: "插入一条引用", run: () => this.openCitationSelector() }
            }
        ];
        let index = 0;
        const dialog = new Dialog({
            title: "Zotero 笔记使用引导",
            content: `<div class="b3-dialog__content siyuan-plugin-zotero-notes__dialog-body" data-onboard-body></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-onboard-skip>跳过</button><button class="b3-button b3-button--text" data-onboard-prev>上一步</button><button class="b3-button b3-button--text" data-onboard-next>下一步</button></div>`,
            width: "min(560px, calc(100vw - 24px))"
        });
        this.prepareDialog(dialog);
        const body = dialog.element.querySelector("[data-onboard-body]");
        const prev = dialog.element.querySelector("[data-onboard-prev]");
        const next = dialog.element.querySelector("[data-onboard-next]");
        const render = () => {
            const step = steps[index];
            body.replaceChildren();
            body.append(element("h3", "", step.title), element("p", "", step.text));
            const button = element("button", "b3-button b3-button--outline", step.action.label);
            button.addEventListener("click", () => this.enqueue(() => step.action.run()));
            body.append(button);
            prev.disabled = index === 0;
            next.textContent = index === steps.length - 1 ? "完成" : "下一步";
        };
        prev.addEventListener("click", () => {
            index = Math.max(0, index - 1);
            render();
        });
        next.addEventListener("click", () => {
            if (index === steps.length - 1) {
                dialog.destroy();
                this.enqueue(() => this.updateSettings({ onboardingCompleted: true }));
                return;
            }
            index = Math.min(steps.length - 1, index + 1);
            render();
        });
        dialog.element.querySelector("[data-onboard-skip]").addEventListener("click", () => {
            dialog.destroy();
            this.enqueue(() => this.updateSettings({ onboardingCompleted: true }));
        });
        render();
    }

    async applyDefaultPaperTags(docId) {
        const tags = String(this.settings.defaultPaperTags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
        if (!docId || !tags.length) return false;
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
        const current = String(attrs?.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
        const merged = [...new Set([...current, ...tags])];
        if (merged.length === current.length) return false;
        await this.request("/api/attr/setBlockAttrs", { id: docId, attrs: { tags: merged.join(",") } });
        return true;
    }

    async applyDefaultPaperTagsToAll() {
        const errors = [];
        let applied = 0;
        for (const binding of Object.values(this.bindings || {})) {
            if (!binding?.parentDocId) continue;
            try {
                if (await this.applyDefaultPaperTags(binding.parentDocId)) applied++;
            } catch (error) {
                errors.push(errorMessage(error));
            }
        }
        return { applied, errors };
    }

    citeKeyFor(item) {
        const data = item?.data || {};
        const existing = cleanText(data.citationKey || data["citation-key"]);
        if (existing) return existing;
        const format = cleanText(this.settings.citeKeyFormat);
        if (!format) return item?.key || "untitled";
        const surname = this.citationAuthorNames(item)[0] || "anon";
        const year = itemYear(item) || "nd";
        const title = itemTitle(item).split(/\s+/)[0] || "untitled";
        const key = format
            .replace(/\{author\}/g, surname)
            .replace(/\{year\}/g, year)
            .replace(/\{title\}/g, title)
            .replace(/[^\p{L}\p{N}_-]/gu, "")
            .toLowerCase()
            .slice(0, 64);
        return key || item?.key || "untitled";
    }

    async mergeIntoZoteroItem(item, paper) {
        const data = paper?.data || paper || {};
        const payload = {};
        const target = item?.data || {};
        if (!cleanText(target.title) && cleanText(data.title)) payload.title = cleanText(data.title);
        if (!cleanText(target.abstractNote) && cleanText(data.abstractNote || data.abstract)) payload.abstractNote = cleanText(data.abstractNote || data.abstract);
        if (!cleanText(target.DOI) && cleanText(data.DOI || data.doi)) payload.DOI = cleanText(data.DOI || data.doi);
        if (!cleanText(target.url) && cleanText(data.url)) payload.url = cleanText(data.url);
        if (!cleanText(target.publicationTitle) && cleanText(data.publicationTitle)) payload.publicationTitle = cleanText(data.publicationTitle);
        if (!itemYear(item) && cleanText(data.date)) payload.date = cleanText(data.date);
        if (!(target.creators || []).length && Array.isArray(data.creators) && data.creators.length) payload.creators = data.creators;
        if (!(target.tags || []).length && Array.isArray(data.tags) && data.tags.length) payload.tags = data.tags;
        if (!Object.keys(payload).length) return false;
        await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}`, { method: "PATCH", body: payload });
        return true;
    }

    updateTranslationStatusBar(summary) {
        if (typeof document === "undefined") return;
        const nodeId = "siyuan-plugin-zotero-notes-translation-status";
        let node = document.getElementById(nodeId);
        if (!summary || !summary.total) {
            node?.remove();
            return;
        }
        if (!node) {
            node = element("div", "siyuan-plugin-zotero-notes__status-bar");
            node.id = nodeId;
            document.body.append(node);
        }
        const detail = cleanText(summary.detail);
        node.textContent = `翻译：运行 ${summary.running} · 完成 ${summary.completed} · 失败 ${summary.failed} · 取消 ${summary.cancelled}${detail ? ` · ${detail}` : ""}`;
        node.dataset.failed = String(summary.failed > 0);
    }

    annotationMarkdown(annotations) {
        return annotations.map((annotation) => {
            const data = annotation.data || {};
            const page = cleanText(data.pageLabel || data.annotationPageLabel) || (data.position?.pageIndex >= 0 ? String(data.position.pageIndex + 1) : "?");
            const text = cleanText(data.annotationText || data.text || data.annotationType);
            const comment = cleanText(data.annotationComment || data.comment);
            const link = this.annotationUri(annotation);
            return `- **第 ${markdownText(page)} 页：** ${markdownText(text)}\n  ${comment ? `批注：${markdownText(comment)}\n  ` : ""}[打开标注](${link})`;
        }).join("\n");
    }

    isFileAttachment(attachment) {
        const linkMode = attachment?.data?.linkMode;
        // Zotero 的 open-pdf 只接受文件型附件；URL 型（imported_url / linked_url）没有文件，会被静默拒绝。
        return !linkMode || linkMode === "imported_file" || linkMode === "linked_file";
    }

    pdfAttachments(item) {
        return (item?.attachments || []).filter((attachment) => this.isFileAttachment(attachment)
            && (attachment.data?.contentType === "application/pdf" || /\.pdf$/i.test(attachment.data?.filename || "")));
    }

    annotationUri(annotation) {
        const data = annotation?.data || {};
        // Zotero 的 open-pdf 把 page 当作页索引（pageIndex = page - 1）。本地 API 的标注数据没有 position，
        // 所以只有在页标签是纯数字（通常就是物理页号）时才用它兜底，罗马数字等标签不写进 URI。
        const index = data.position?.pageIndex;
        const label = cleanText(data.pageLabel || data.annotationPageLabel);
        const page = Number.isInteger(index) && index >= 0 ? String(index + 1) : (/^\d+$/.test(label) ? label : "");
        const query = [];
        if (page) query.push(`page=${encodeURIComponent(page)}`);
        if (annotation?.key) query.push(`annotation=${annotation.key}`);
        return `zotero://open-pdf/library/items/${annotation?.attachmentKey || ""}${query.length ? `?${query.join("&")}` : ""}`;
    }

    async openItemPdf(item) {
        if (!item) throw new Error(this.t("noBoundDocument"));
        let attachments = this.pdfAttachments(item);
        if (!attachments.length) {
            const result = await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}/children`);
            attachments = (result.data || []).filter((child) => child.data?.itemType === "attachment" && this.isFileAttachment(child)
                && (child.data?.contentType === "application/pdf" || /\.pdf$/i.test(child.data?.filename || "")));
        }
        if (!attachments.length) {
            showMessage(this.t("noPdfAttachment"));
            return { status: "aborted" };
        }
        this.openZoteroUri(`zotero://open-pdf/library/items/${attachments[0].key}`);
        return { status: "opened", attachmentKey: attachments[0].key };
    }

    async openAnnotationPicker(item) {
        if (!item) {
            showMessage(this.t("noBoundDocument"));
            return { status: "aborted" };
        }
        const annotations = await this.fetchAnnotations(item);
        if (!annotations.length) {
            showMessage(this.t("noAnnotations"));
            return { status: "aborted" };
        }
        return new Promise((resolve) => {
            let settled = false;
            const settle = (status) => {
                if (settled) return;
                settled = true;
                resolve({ status });
            };
            const dialog = new Dialog({
                title: this.t("annotationPickerTitle"),
                content: `<div class="b3-dialog__content"><div class="siyuan-plugin-zotero-notes__annotation-list"></div></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel"></button><div class="fn__space"></div><button class="b3-button b3-button--text" data-annotation-pdf></button></div>`,
                width: "640px",
                height: "520px",
                destroyCallback: () => settle("cancelled")
            });
            this.prepareDialog(dialog);
            const list = dialog.element.querySelector(".siyuan-plugin-zotero-notes__annotation-list");
            annotations.forEach((annotation) => {
                const data = annotation.data || {};
                const page = cleanText(data.pageLabel || data.annotationPageLabel) || (data.position?.pageIndex >= 0 ? String(data.position.pageIndex + 1) : "?");
                const row = element("div", "siyuan-plugin-zotero-notes__annotation-row");
                row.append(element("div", "siyuan-plugin-zotero-notes__annotation-text", `第 ${page} 页 · ${cleanText(data.annotationText || data.text || data.annotationType) || this.t("noTitle")}`));
                const comment = cleanText(data.annotationComment || data.comment);
                if (comment) row.append(element("div", "siyuan-plugin-zotero-notes__annotation-comment", comment));
                const open = element("button", "b3-button b3-button--outline", this.t("openAnnotation"));
                open.type = "button";
                open.addEventListener("click", () => this.openZoteroUri(this.annotationUri(annotation)));
                row.append(open);
                list.append(row);
            });
            const cancel = dialog.element.querySelector(".b3-button--cancel");
            const openPdf = dialog.element.querySelector("[data-annotation-pdf]");
            cancel.textContent = this.t("cancel");
            openPdf.textContent = this.t("openAttachmentPdf");
            cancel.addEventListener("click", () => dialog.destroy());
            openPdf.addEventListener("click", () => { this.openItemPdf(item).catch((error) => this.reportFailure(error)); });
        });
    }

    async fetchAnnotations(item) {
        // 本地 API 不支持 parentItem 过滤（会返回整个文库），必须按附件取子条目并限定 itemType=annotation。
        const attachments = this.pdfAttachments(item);
        const groups = await Promise.all(attachments.map(async (attachment) => {
            const rows = [];
            let start = 0;
            for (let page = 0; page < 50; page += 1) {
                const result = await this.zoteroRequest(`${USER_PREFIX}/items/${attachment.key}/children?itemType=annotation&start=${start}&limit=${PAGE_SIZE}`);
                const data = Array.isArray(result.data) ? result.data : [];
                rows.push(...data);
                if (!data.length) break;
                const total = Number(result.response?.headers?.get?.("Total-Results"));
                if (Number.isFinite(total) && total > 0) {
                    if (rows.length >= total) break;
                } else if (data.length < PAGE_SIZE) {
                    break;
                }
                start += PAGE_SIZE;
            }
            return rows.filter((child) => child.data?.itemType === "annotation").map((annotation) => ({
                ...annotation,
                attachmentKey: attachment.key
            }));
        }));
        return groups.flat();
    }

    async importAnnotations(item) {
        const binding = this.bindings[this.bindingKey(item.key)];
        if (!binding?.noteDocId) throw new Error(this.t("openParentFirst"));
        return this.withExclusiveLock(`${PLUGIN_NAME}:annotations:${binding.noteDocId}`, async () => {
            const annotations = await this.fetchAnnotations(item);
            if (!annotations.length) {
                showMessage(this.t("noAnnotations"));
                return { status: "aborted" };
            }
            const markdown = `{{{row\n## PDF 标注\n\n${this.annotationMarkdown(annotations)}\n}}}`;
            const rows = await this.request("/api/query/sql", {
                stmt: `SELECT a.block_id FROM attributes a JOIN blocks b ON a.block_id = b.id WHERE a.name = '${ATTR_ANNOTATIONS}' AND b.root_id = '${binding.noteDocId}' LIMIT 1`
            });
            let blockId = rows?.[0]?.block_id;
            if (blockId) {
                await this.request("/api/block/updateBlock", { dataType: "markdown", data: markdown, id: blockId });
            } else {
                const inserted = await this.request("/api/block/appendBlock", { dataType: "markdown", data: markdown, parentID: binding.noteDocId });
                blockId = inserted?.flatMap((result) => result.doOperations || []).find((operation) => operation.action === "insert")?.id;
            }
            if (!blockId) throw new Error("Unable to locate annotation section");
            await this.request("/api/attr/setBlockAttrs", { id: blockId, attrs: { [ATTR_ANNOTATIONS]: "true" } });
            showMessage(`已导入 ${annotations.length} 条标注`);
            await this.recordActivity("annotations-imported");
            return { status: "imported", count: annotations.length, noteDocId: binding.noteDocId, blockId };
        });
    }

    async itemFileAttachments(item) {
        const seen = new Set();
        const list = [];
        const add = (attachment) => {
            if (!attachment?.key || seen.has(attachment.key)) return;
            if (attachment.data?.itemType && attachment.data.itemType !== "attachment") return;
            if (!this.isFileAttachment(attachment)) return;
            seen.add(attachment.key);
            list.push(attachment);
        };
        if (item?.key) {
            try {
                const result = await this.zoteroRequest(`${USER_PREFIX}/items/${item.key}/children`);
                const children = Array.isArray(result?.data) ? result.data : [];
                children.forEach((child) => {
                    if (child?.data?.itemType === "attachment") add(child);
                });
            } catch (error) {
                if (error?.name === "AbortError") throw error;
            }
        }
        (Array.isArray(item?.attachments) ? item.attachments : []).forEach(add);
        return list;
    }

    async readZoteroAttachment(attachment, options = {}) {
        const result = await this.zoteroRequest(`${USER_PREFIX}/items/${attachment.key}/file/view/url`, { signal: options.signal });
        const raw = cleanText(result?.data);
        if (!raw) throw new Error(`无法获取 Zotero 附件文件：${attachment.key}`);
        const fs = this.nodeRequire("fs");
        const path = this.nodeRequire("path");
        let filePath;
        if (/^file:\/\//i.test(raw)) {
            try {
                filePath = decodeURIComponent(new URL(raw).pathname).replace(/^\/+/, "");
            } catch {
                filePath = raw.replace(/^file:\/\//i, "");
            }
            if (!/^[A-Za-z]:\//.test(filePath) && /^file:\/\/\//i.test(raw)) filePath = `/${filePath}`.replace(/^\/\//, "/");
        } else {
            filePath = raw;
        }
        const filename = cleanText(attachment.data?.filename) || path.basename(filePath);
        let bytes;
        try {
            bytes = new Uint8Array(fs.readFileSync(filePath));
        } catch (error) {
            throw new Error(`读取 Zotero 附件文件失败：${errorMessage(error)}`);
        }
        let modified = 0;
        try { modified = Number(fs.statSync(filePath).mtimeMs) || 0; } catch {}
        return { bytes, filename, modified };
    }

    attachmentLedgerKey(itemKey, attachmentKey, serverID = this.library?.serverID) {
        return `${cleanText(serverID) || "unknown"}:${cleanText(itemKey) || "item"}:${cleanText(attachmentKey) || "attachment"}`;
    }

    async attachmentLedgerData() {
        if (!this.attachmentLedger) {
            let stored = null;
            try {
                stored = typeof this.loadData === "function" ? await this.loadData(ATTACHMENT_LEDGER_FILE) : null;
            } catch {}
            this.attachmentLedger = normalizeAttachmentLedger(stored);
        }
        return this.attachmentLedger;
    }

    async saveAttachmentLedger() {
        const state = this.attachmentLedger || normalizeAttachmentLedger(null);
        this.attachmentLedger = state;
        await this.saveData(ATTACHMENT_LEDGER_FILE, state);
    }

    attachmentBytesHash(bytes) {
        const crypto = this.nodeRequire("crypto");
        return crypto.createHash("md5").update(bytes).digest("hex");
    }

    async siyuanAssetExists(assetPath, options = {}) {
        const response = await fetch("/api/file/getFile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: `/data/${assetPath}` }),
            signal: options.signal || this.abortController?.signal
        });
        return response.status === 200;
    }

    async uploadSiyuanAsset(bytes, filename, directory, options = {}) {
        const dir = normalizeAttachmentImportDir(directory);
        const name = safeAttachmentFilename(filename, "attachment.pdf");
        const form = new FormData();
        const type = /\.pdf$/i.test(name) ? "application/pdf" : "application/octet-stream";
        form.append("file[]", new Blob([bytes], { type }), name);
        form.append("assetsDirPath", `${dir}/`);
        const response = await fetch("/api/asset/upload", {
            method: "POST",
            body: form,
            signal: options.signal || this.abortController?.signal
        });
        const text = await response.text();
        let result = null;
        try { result = text ? JSON.parse(text) : null; } catch {}
        if (!response.ok || result?.code !== 0) {
            throw new Error(cleanText(result?.msg) || `思源附件上传失败（HTTP ${response.status}）`);
        }
        const data = result.data || {};
        const succMap = data.succMap && typeof data.succMap === "object" ? data.succMap : {};
        let assetPath = cleanText(succMap[name]) || cleanText(Object.values(succMap)[0]);
        if (!assetPath && Array.isArray(data.succFiles)) {
            const matched = data.succFiles.find((entry) => entry?.name === name) || data.succFiles[0];
            assetPath = cleanText(matched?.path);
        }
        assetPath = assetPath.replace(/\\/g, "/").replace(/^\/+/, "");
        if (!assetPath || !/^assets\//.test(assetPath)) throw new Error("思源未返回可用的 assets 引用路径");
        const assetDir = assetPath.split("/").slice(0, -1).join("/");
        if (assetDir !== dir && !assetDir.startsWith(`${dir}/`)) throw new Error("思源返回的附件路径不在设置的导入目录内");
        return { assetPath, filename: assetPath.split("/").pop() };
    }

    async deleteSiyuanAsset(assetPath, options = {}) {
        if (!assetPath) return;
        await this.request("/api/file/removeFile", { path: `/data/${assetPath}` }, { signal: options.signal });
    }

    attachmentImportResult(status, entry) {
        return {
            status,
            attachmentKey: entry.attachmentKey,
            itemKey: entry.itemKey,
            assetPath: entry.assetPath,
            reference: entry.assetPath,
            markdown: attachmentMarkdownLink(entry.assetPath, entry.filename),
            filename: entry.filename,
            importedFilename: entry.importedFilename,
            size: entry.size,
            hash: entry.hash,
            importedAt: entry.importedAt
        };
    }

    async importAttachmentData(item, descriptor, options = {}) {
        const itemKey = cleanText(item?.key);
        const attachmentKey = cleanText(descriptor?.key);
        if (!itemKey) throw new Error("缺少文献条目 key");
        if (!attachmentKey) throw new Error("缺少附件 key");
        if (options.signal?.aborted) throw translationAbortError();
        const rawBytes = descriptor?.bytes;
        const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
        if (!bytes.byteLength) throw new Error("附件文件为空，无法导入思源");
        const filename = safeAttachmentFilename(descriptor?.filename || `${attachmentKey}.pdf`, `${attachmentKey}.pdf`);
        return this.withExclusiveLock(`${PLUGIN_NAME}:attachment-ledger`, async () => {
            const ledger = await this.attachmentLedgerData();
            const serverID = cleanText(this.library?.serverID);
            const ledgerKey = this.attachmentLedgerKey(itemKey, attachmentKey, serverID);
            const previous = ledger.entries[ledgerKey] || null;
            const hash = this.attachmentBytesHash(bytes);
            const baseDir = normalizeAttachmentImportDir(this.settings?.attachmentImportDir);
            const directory = `${baseDir}/${safePathSegment(itemKey, "item")}`;
            const unchanged = previous
                && previous.hash === hash
                && Number(previous.size) === bytes.byteLength
                && String(previous.assetPath || "").startsWith(`${directory}/`);
            if (unchanged && await this.siyuanAssetExists(previous.assetPath, options)) {
                if (previous.filename !== filename || previous.itemKey !== itemKey || previous.serverID !== serverID) {
                    const updated = { ...previous, filename, itemKey, serverID };
                    ledger.entries[ledgerKey] = updated;
                    await this.saveAttachmentLedger();
                    return this.attachmentImportResult("unchanged", updated);
                }
                return this.attachmentImportResult("unchanged", previous);
            }
            const uploaded = await this.uploadSiyuanAsset(bytes, filename, directory, options);
            if (previous?.assetPath && previous.assetPath !== uploaded.assetPath) {
                try {
                    await this.deleteSiyuanAsset(previous.assetPath, options);
                } catch (error) {
                    if (error?.name === "AbortError") throw error;
                }
            }
            const entry = {
                attachmentKey,
                itemKey,
                serverID,
                assetPath: uploaded.assetPath,
                filename,
                importedFilename: uploaded.filename || uploaded.assetPath.split("/").pop(),
                size: bytes.byteLength,
                hash,
                sourceModified: Number(descriptor?.modified) || 0,
                importedAt: Date.now(),
                translation: options.translation === true || previous?.translation === true
            };
            ledger.entries[ledgerKey] = entry;
            await this.saveAttachmentLedger();
            const status = !previous ? "imported" : (previous.hash === hash ? "restored" : "updated");
            return this.attachmentImportResult(status, entry);
        });
    }

    async importAttachmentToSiyuan(item, attachment, options = {}) {
        const source = await this.readZoteroAttachment(attachment, options);
        return this.importAttachmentData(item, {
            key: attachment.key,
            filename: source.filename || attachment.data?.filename || `${attachment.key}.pdf`,
            bytes: source.bytes,
            modified: source.modified
        }, options);
    }

    async importTranslatedAttachment(item, translated, options = {}) {
        const mode = translated?.mode === "dual" ? "dual" : "mono";
        const attachmentKey = cleanText(options.attachmentKey || translated?.key) || `${cleanText(item?.key) || "item"}:translation:${mode}`;
        return this.importAttachmentData(item, {
            key: attachmentKey,
            filename: translated?.filename || `${cleanText(item?.key) || "paper"}-${mode}.pdf`,
            bytes: translated?.bytes,
            modified: 0
        }, { ...options, translation: true });
    }

    async importItemAttachments(item, options = {}) {
        if (!item?.key) throw new Error(this.t("noBoundDocument"));
        return this.withOperationLock(item.key, async () => {
            const attachments = await this.itemFileAttachments(item);
            if (!attachments.length) {
                showMessage(this.t("noAttachmentsToImport"));
                return { status: "aborted", imported: 0, skipped: 0, failed: 0, results: [] };
            }
            const results = [];
            let failed = 0;
            for (const attachment of attachments) {
                if (options.signal?.aborted) throw translationAbortError();
                try {
                    results.push(await this.importAttachmentToSiyuan(item, attachment, options));
                } catch (error) {
                    if (error?.name === "AbortError") throw error;
                    failed++;
                    results.push({ status: "failed", attachmentKey: attachment.key, error: errorMessage(error) });
                }
            }
            const imported = results.filter((result) => ["imported", "updated", "restored"].includes(result.status)).length;
            const skipped = results.filter((result) => result.status === "unchanged").length;
            const dir = normalizeAttachmentImportDir(this.settings?.attachmentImportDir);
            showMessage(`导入附件到思源：新增或更新 ${imported}，未变化 ${skipped}${failed ? `，失败 ${failed}` : ""} → ${dir}`, 6000);
            try { await this.recordActivity("attachments-imported"); } catch {}
            return { status: imported || skipped ? "completed" : "failed", imported, skipped, failed, results };
        });
    }

    bibEntry(item) {
        const data = item.data || {};
        const key = this.citeKeyFor(item);
        const type = data.itemType === "book" ? "book" : data.itemType === "conferencePaper" ? "inproceedings" : data.itemType === "thesis" ? "thesis" : "article";
        const authors = (data.creators || []).map((creator) => cleanText(creator.name) || `${cleanText(creator.lastName)}, ${cleanText(creator.firstName)}`).filter(Boolean).join(" and ");
        const escape = (value) => cleanText(value).replace(/\\/g, "\\textbackslash ").replace(/([{}])/g, "\\$1");
        const fields = [
            ["title", data.title],
            ["author", authors],
            ["year", itemYear(item)],
            ["journal", data.publicationTitle],
            ["publisher", data.publisher],
            ["doi", data.DOI || data.doi],
            ["url", data.url]
        ].filter(([, value]) => cleanText(value));
        return `@${type}{${key},\n${fields.map(([name, value]) => `  ${name} = {${escape(value)}}`).join(",\n")}\n}`;
    }

    async exportCitations(items, format) {
        const keys = items.map((item) => item.key);
        if (["gbt", "apa", "ieee"].includes(format)) {
            const style = format === "gbt" ? "china-national-standard-gb-t-7714-2015-numeric" : format;
            const entries = await this.formatBibliography(keys, style);
            return entries.map((entry) => entry.text).join("\n\n");
        }
        if (format === "typst") return items.map((item) => `#cite(<${this.citeKeyFor(item)}>)`).join("\n");
        if (format === "latex") return items.map((item) => `\\cite{${this.citeKeyFor(item)}}`).join("\n");
        return items.map((item) => this.bibEntry(item)).join("\n\n");
    }

    getExportEditor() {
        return getActiveEditor();
    }

    async downloadBlob(filename, blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async downloadText(filename, content, mime = "text/plain;charset=utf-8") {
        await this.downloadBlob(filename, new Blob([content], { type: mime }));
    }

    async exportDocument(format, docIdArg = "") {
        const editor = this.getExportEditor();
        const docId = cleanText(docIdArg) || editor?.protyle?.block?.rootID;
        if (!docId) throw new Error("Please open a document before exporting.");
        const exported = await this.request("/api/export/exportMdContent", { id: docId });
        const title = safeDocumentTitle(exported.hPath.split("/").at(-1) || "Document", docId);
        if (format === "markdown") {
            const filename = `${title}.md`;
            await this.downloadText(filename, exported.content, "text/markdown;charset=utf-8");
            return { status: "exported", docId, format: "markdown", title, filename, contentLength: String(exported.content || "").length };
        }
        const extension = format === "docx" ? "docx" : "tex";
        const directory = `zotero-notes-${Date.now()}`;
        const form = new FormData();
        form.append("path", `/temp/convert/pandoc/${directory}/input.md`);
        form.append("file", new Blob([exported.content], { type: "text/markdown" }), "input.md");
        const uploaded = await fetch("/api/file/putFile", { method: "POST", body: form, signal: this.abortController.signal });
        const uploadResult = await uploaded.json();
        if (!uploaded.ok || uploadResult.code !== 0) throw new Error(uploadResult.msg || "Pandoc upload failed");
        await this.request("/api/convert/pandoc", {
            dir: directory,
            args: ["--to", format === "docx" ? "docx" : "latex", "input.md", "-o", `output.${extension}`]
        });
        const response = await fetch("/api/file/getFile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: `/temp/convert/pandoc/${directory}/output.${extension}` }),
            signal: this.abortController.signal
        });
        if (!response.ok) throw new Error(`Export download failed: ${response.status}`);
        const filename = `${title}.${extension}`;
        await this.downloadBlob(filename, await response.blob());
        return { status: "exported", docId, format, title, filename };
    }

    async exportCurrentCitations(format, docIdArg = "") {
        const editor = this.getExportEditor();
        const docId = cleanText(docIdArg) || editor?.protyle?.block?.rootID;
        if (!docId) throw new Error("Please open a document before exporting citations.");
        const attrs = await this.request("/api/attr/getBlockAttrs", { id: docId });
        const registry = this.citationRegistryFromAttrs(attrs);
        if (!registry.length) throw new Error("This document has no citations.");
        const items = registry.map((entry) => this.library.items.find((item) => item.key === entry.key)).filter(Boolean);
        const content = await this.exportCitations(items, format);
        const extensions = { biblatex: "bib", bibtex: "bib", typst: "typ", latex: "tex", gbt: "txt", apa: "txt", ieee: "txt" };
        const filename = `citations.${extensions[format] || "txt"}`;
        await this.downloadText(filename, content);
        return { status: "exported", docId, format, title: filename, filename, count: items.length, content };
    }

    openExportDialog() {
        const dialog = new Dialog({
            title: this.t("exportContent"),
            content: `<div class="b3-dialog__content"><select class="b3-select fn__block" data-export-format><option value="markdown">Markdown document</option><option value="docx">Word document</option><option value="latex">LaTeX document</option><option value="gbt">GB/T 7714 citations</option><option value="apa">APA citations</option><option value="ieee">IEEE citations</option><option value="bibtex">BibTeX</option><option value="biblatex">BibLaTeX</option><option value="typst">Typst</option></select></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-export-confirm>${this.t("exportContent")}</button></div>`,
            width: "480px"
        });
        this.prepareDialog(dialog);
        const format = dialog.element.querySelector("[data-export-format]");
        dialog.element.querySelector("[data-export-confirm]").addEventListener("click", () => {
            this.enqueue(async () => {
                if (["markdown", "docx", "latex"].includes(format.value)) await this.exportDocument(format.value);
                else await this.exportCurrentCitations(format.value);
                dialog.destroy();
            });
        });
    }

    normalizeCSLItem(entry) {
        const typeMap = {
            "article-journal": "journalArticle",
            "paper-conference": "conferencePaper",
            "book-chapter": "bookSection",
            chapter: "bookSection",
            article: "journalArticle",
            "posted-content": "preprint",
            book: "book",
            thesis: "thesis",
            webpage: "webpage",
            preprint: "preprint"
        };
        const issued = entry.issued?.["date-parts"]?.[0] || [];
        const url = cleanText(entry.URL || entry.url);
        const arxiv = url.match(/arxiv\.org\/(?:abs|pdf)\/([^\s/?#]+)/i)?.[1] || cleanText(entry.arxivId || entry.arxiv_id);
        return {
            itemType: typeMap[entry.type] || "journalArticle",
            title: cleanText(Array.isArray(entry.title) ? entry.title.filter(Boolean).join(" ") : entry.title),
            creators: (entry.author || entry.creators || []).map((creator) => ({
                creatorType: "author",
                family: cleanText(creator.family || creator.lastName),
                given: cleanText(creator.given || creator.firstName)
            })),
            date: issued.filter(Boolean).join("-"),
            abstract: cleanText(entry.abstract || entry.abstractNote),
            doi: cleanText(entry.DOI || entry.doi),
            isbn: cleanText(entry.ISBN || entry.isbn),
            issn: cleanText(entry.ISSN || entry.issn),
            url,
            publicationTitle: cleanText(Array.isArray(entry["container-title"]) ? entry["container-title"].filter(Boolean).join(" ") : entry["container-title"] || entry.journal || entry.publicationTitle),
            publisher: cleanText(entry.publisher),
            arxiv_id: arxiv,
            tags: cleanText(entry.keyword).split(/[,;]/).map((tag) => tag.trim()).filter(Boolean),
            key: cleanText(entry.id || entry["citation-key"])
        };
    }

    bibUnescape(value) {
        return value.replace(/\\([&{}])/g, "$1").replace(/\\textbackslash\s*/g, "\\");
    }

    bibFields(body) {
        const fields = {};
        let position = 0;
        while (position < body.length) {
            const match = body.slice(position).match(/^\s*([A-Za-z][\w-]*)\s*=\s*/);
            if (!match) break;
            const name = match[1].toLowerCase();
            position += match[0].length;
            let value = "";
            let depth = 0;
            let quoted = false;
            let started = false;
            while (position < body.length) {
                const char = body[position];
                if (char === "\\") {
                    value += char + (body[position + 1] || "");
                    position += 2;
                    continue;
                }
                if (char === '"') quoted = !quoted;
                if (!quoted) {
                    if (char === "{") {
                        depth++;
                        started = true;
                    } else if (char === "}") {
                        depth--;
                    } else if (char === "," && depth <= 0) {
                        position++;
                        break;
                    }
                }
                value += char;
                position++;
                started = true;
            }
            fields[name] = this.bibUnescape(value.trim().replace(/^\{(.*)\}$/s, "$1").trim());
            if (!started) break;
        }
        return fields;
    }

    parseBibTeX(source) {
        const entries = [];
        let position = 0;
        const text = String(source || "");
        while (position < text.length) {
            const at = text.indexOf("@", position);
            if (at < 0) break;
            const header = text.slice(at).match(/^@(\w+)\s*\{\s*([^,\s]+)\s*,/);
            if (!header) break;
            const type = header[1].toLowerCase();
            const key = header[2];
            const bodyStart = at + header[0].length;
            let depth = 1;
            let quoted = false;
            let end = bodyStart;
            for (; end < text.length && depth > 0; end++) {
                const char = text[end];
                if (char === "\\") {
                    end++;
                    continue;
                }
                if (char === '"') quoted = !quoted;
                if (!quoted) {
                    if (char === "{") depth++;
                    else if (char === "}") depth--;
                }
            }
            const body = text.slice(bodyStart, end - 1);
            const fields = this.bibFields(body);
            const creators = (fields.author || "").split(/\s+and\s+/i).filter(Boolean).map((name) => {
                const parts = name.includes(",") ? name.split(",", 2) : [name.split(/\s+/).at(-1), name.split(/\s+/).slice(0, -1).join(" ")];
                return { creatorType: "author", family: cleanText(parts[0]), given: cleanText(parts[1]) };
            });
            const data = {
                key,
                itemType: type === "book" ? "book" : type === "inproceedings" || type === "conference" ? "conferencePaper" : type === "thesis" || type === "phdthesis" || type === "mastersthesis" ? "thesis" : "journalArticle",
                title: cleanText(fields.title),
                creators,
                date: cleanText(fields.year || fields.date),
                abstractNote: cleanText(fields.abstract),
                DOI: cleanText(fields.doi),
                ISBN: cleanText(fields.isbn),
                ISSN: cleanText(fields.issn),
                url: cleanText(fields.url),
                publicationTitle: cleanText(fields.journal || fields.booktitle),
                publisher: cleanText(fields.publisher),
                citationKey: key,
                tags: cleanText(fields.keywords).split(/[,;]/).map((tag) => tag.trim()).filter(Boolean)
            };
            data.archiveID = data.url.match(/arxiv\.org\/(?:abs|pdf)\/([^\s/?#]+)/i)?.[1] || "";
            entries.push({ key, data });
            position = end;
        }
        if (!entries.length) throw new Error("无法识别 BibTeX 内容");
        return entries;
    }

    parseImportData(source) {
        const text = String(source || "").trim();
        if (text.startsWith("[") || text.startsWith("{")) {
            const parsed = JSON.parse(text);
            const entries = Array.isArray(parsed) ? parsed : parsed.items;
            if (!Array.isArray(entries)) throw new Error("CSL-JSON 必须是条目数组");
            return { papers: entries.map((entry) => this.normalizeCSLItem(entry)), errors: [] };
        }
        const entries = this.parseBibTeX(text);
        return {
            papers: entries.map((item) => this.normalizeCSLItem({
                id: item.key,
                type: item.data.itemType,
                title: item.data.title,
                author: item.data.creators.map((creator) => ({ family: creator.family, given: creator.given })),
                issued: { "date-parts": [[item.data.date]] },
                abstract: item.data.abstractNote,
                DOI: item.data.DOI,
                ISBN: item.data.ISBN,
                ISSN: item.data.ISSN,
                URL: item.data.url,
                "container-title": item.data.publicationTitle,
                publisher: item.data.publisher,
                keyword: item.data.tags.join(",")
            })),
            errors: []
        };
    }

    async importPapers(papers, options = {}) {
        const action = options.duplicateAction || "skip";
        const candidates = [];
        const merges = [];
        let skipped = 0;
        for (const paper of papers) {
            const duplicate = this.library.items.find((item) => this.researchItemMatches(item, paper));
            if (duplicate && action === "skip") {
                skipped++;
                continue;
            }
            if (duplicate && action === "merge") {
                merges.push({ item: duplicate, paper });
                continue;
            }
            candidates.push(paper);
        }
        let merged = 0;
        const mergeErrors = [];
        for (const entry of merges) {
            try {
                if (await this.mergeIntoZoteroItem(entry.item, entry.paper)) merged++;
            } catch (error) {
                console.warn("Zotero merge failed", errorMessage(error));
                mergeErrors.push({ itemStatus: "error", title: cleanText(entry.paper?.title), error: errorMessage(error) });
            }
        }
        const created = candidates.length ? await this.ensurePapers(candidates, { forceCreate: action === "create" }) : [];
        const errors = [...created.filter((result) => result.itemStatus === "error"), ...mergeErrors];
        return { imported: created.length - errors.length, skipped, merged, errors };
    }

    async importFile(file, duplicateAction = "skip") {
        const result = this.parseImportData(await file.text());
        const imported = await this.importPapers(result.papers, { duplicateAction });
        return { ...imported, errors: [...(imported.errors || []), ...(result.errors || [])] };
    }

    openImportDialog() {
        const dialog = new Dialog({
            title: "导入文献 / Import papers",
            content: `<div class="b3-dialog__content"><input type="file" class="b3-text-field fn__block" data-import-file accept=".json,.bib,.bibtex"><select class="b3-select fn__block" data-import-duplicate><option value="skip">重复条目：跳过</option><option value="merge">重复条目：合并（只补空字段）</option><option value="create">重复条目：仍创建副本</option></select><div data-import-result></div></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-import-confirm>导入</button></div>`,
            width: "520px"
        });
        this.prepareDialog(dialog);
        const fileInput = dialog.element.querySelector("[data-import-file]");
        const action = dialog.element.querySelector("[data-import-duplicate]");
        const result = dialog.element.querySelector("[data-import-result]");
        dialog.element.querySelector("[data-import-confirm]").addEventListener("click", () => {
            const file = fileInput.files?.[0];
            if (!file) {
                result.textContent = "请选择 CSL-JSON 或 BibTeX 文件";
                return;
            }
            this.enqueue(async () => {
                try {
                    const outcome = await this.importFile(file, action.value);
                    const failures = (outcome.errors || [])
                        .map((entry) => cleanText(entry?.error || errorMessage(entry)))
                        .filter(Boolean);
                    result.textContent = `已导入 ${outcome.imported} 篇，跳过重复 ${outcome.skipped} 篇${outcome.merged ? `，合并 ${outcome.merged} 篇` : ""}${failures.length ? `，失败 ${failures.length} 条` : ""}`;
                    if (failures.length) result.textContent += `\n${failures.slice(0, 3).join("\n")}`;
                } catch (error) {
                    result.textContent = `${this.t("operationFailed")}: ${errorMessage(error)}`;
                }
            });
        });
    }

    normalizeIdentifier(input) {
        const value = cleanText(input);
        if (/^arxiv:/i.test(value)) return { kind: "arxiv", value: value.replace(/^arxiv:\s*/i, "").replace(/v\d+$/i, "") };
        if (/^10\.\d{4,9}\//i.test(value)) return { kind: "doi", value: value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "") };
        if (/^pmid:/i.test(value)) return { kind: "pmid", value: value.replace(/^pmid:/i, "") };
        if (/^pmc/i.test(value)) return { kind: "pmcid", value: value.toUpperCase() };
        if (/^\d{10}(?:\d{3})?$/.test(value.replace(/[- ]/g, ""))) return { kind: "isbn", value: value.replace(/[- ]/g, "") };
        if (/^\d+$/.test(value)) return { kind: "pmid", value };
        if (/^https?:\/\//i.test(value)) return { kind: "url", value };
        throw new Error("无法识别该 DOI、arXiv、ISBN、PMID/PMCID 或 URL");
    }

    async externalJSON(url, options = {}) {
        const response = await fetch(url, { ...options, signal: AbortSignal.any([this.abortController.signal, AbortSignal.timeout(15000)]) });
        if (!response.ok) throw new Error(`元数据接口失败：${response.status}`);
        return response.json();
    }

    async externalText(url, options = {}) {
        const response = await fetch(url, { ...options, signal: AbortSignal.any([this.abortController.signal, AbortSignal.timeout(15000)]) });
        if (!response.ok) throw new Error(`元数据接口失败：${response.status}`);
        return response.text();
    }

    xmlTag(source, tag) {
        return cleanText(source.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"))?.[1]);
    }

    async lookupIdentifier(input) {
        const identifier = this.normalizeIdentifier(input);
        if (identifier.kind === "doi") {
            try {
                const result = await this.externalJSON(`https://api.crossref.org/works/${encodeURIComponent(identifier.value)}`);
                return this.normalizeCSLItem(result.message);
            } catch (error) {
                const arxiv = identifier.value.match(/arxiv\.([^/]+)/i)?.[1];
                if (!arxiv) throw error;
                const result = await this.lookupIdentifier(`arXiv:${arxiv}`);
                return { ...result, doi: identifier.value };
            }
        }
        if (identifier.kind === "arxiv") {
            const xml = await this.externalText(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(identifier.value)}`);
            const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || xml;
            return this.normalizeCSLItem({
                type: "preprint",
                title: this.xmlTag(entry, "title"),
                author: Array.from(entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)).map((match) => {
                    const parts = match[1].trim().split(/\s+/);
                    return { family: parts.at(-1), given: parts.slice(0, -1).join(" ") };
                }),
                issued: { "date-parts": [[this.xmlTag(entry, "published").slice(0, 4)]] },
                abstract: this.xmlTag(entry, "summary"),
                URL: this.xmlTag(entry, "id"),
                keyword: Array.from(entry.matchAll(/<category[^>]*term="([^"]+)"/g)).map((match) => match[1]).join(",")
            });
        }
        if (identifier.kind === "isbn") {
            const result = await this.externalJSON(`https://openlibrary.org/search.json?isbn=${encodeURIComponent(identifier.value)}`);
            const book = result.docs?.[0];
            if (!book) throw new Error("未找到 ISBN 元数据");
            return this.normalizeCSLItem({
                type: "book",
                title: book.title,
                author: (book.author_name || []).map((name) => ({ family: name.split(/\s+/).at(-1), given: name.split(/\s+/).slice(0, -1).join(" ") })),
                issued: { "date-parts": [[book.first_publish_year]] },
                publisher: book.publisher?.[0],
                ISBN: identifier.value
            });
        }
        if (identifier.kind === "pmid") {
            const result = await this.externalJSON(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(identifier.value)}&retmode=json`);
            const paper = result.result?.[identifier.value];
            if (!paper) throw new Error("未找到 PubMed 元数据");
            return this.normalizeCSLItem({
                type: "article-journal",
                title: paper.title,
                author: (paper.authors || []).map((author) => ({ family: author.name.split(/\s+/)[0], given: author.name.split(/\s+/).slice(1).join(" ") })),
                issued: { "date-parts": [[paper.pubdate]] },
                "container-title": paper.fulljournalname,
                DOI: paper.elocationid?.replace(/^doi:\s*/i, ""),
                URL: `https://pubmed.ncbi.nlm.nih.gov/${identifier.value}/`
            });
        }
        if (identifier.kind === "pmcid") {
            const converted = await this.externalJSON(`https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/?ids=${encodeURIComponent(identifier.value)}&format=json`);
            const pmid = converted.records?.[0]?.pmid;
            if (pmid) return this.lookupIdentifier(pmid);
            return this.lookupIdentifier(`https://pmc.ncbi.nlm.nih.gov/articles/${identifier.value}/`);
        }
        const result = await this.externalJSON(`https://www.mediawiki.org/api/rest_v1/data/citation/zotero/${encodeURIComponent(identifier.value)}`);
        const item = Array.isArray(result) ? result[0] : result;
        if (!item) throw new Error("未找到网页元数据");
        const data = item.data || item;
        return this.normalizeCSLItem({
            type: data.itemType,
            title: data.title,
            author: (data.creators || []).map((creator) => ({ family: creator.lastName || creator.name, given: creator.firstName })),
            issued: { "date-parts": [[data.date]] },
            abstract: data.abstractNote,
            DOI: data.DOI || data.doi,
            ISBN: data.ISBN,
            ISSN: data.ISSN,
            URL: data.url,
            "container-title": data.publicationTitle,
            publisher: data.publisher,
            keyword: (data.tags || []).map((tag) => tag.tag).join(",")
        });
    }

    pdfTextFromStream(bytes) {
        const source = new TextDecoder("latin1").decode(bytes);
        const strings = [];
        for (const match of source.matchAll(/\(([^()]*(?:\\.[^()]*)*)\)\s*Tj/g)) {
            const text = match[1].replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t").replace(/\\([()\\])/g, "$1").replace(/\\([0-7]{1,3})/g, (_, code) => String.fromCharCode(Number.parseInt(code, 8))).trim();
            if (text.length >= 8) strings.push(text);
        }
        return strings.sort((a, b) => b.length - a.length)[0] || "";
    }

    async extractPDFMetadata(bytes, filename = "paper.pdf") {
        if (bytes.byteLength > 64 * 1024 * 1024) throw new Error("PDF 超过 64 MiB 限制");
        const source = new TextDecoder("utf-8").decode(bytes);
        const latin1Source = new TextDecoder("latin1").decode(bytes);
        const warnings = [];
        const fallback = filename.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim() || "Untitled PDF";
        const xmpTitle = source.match(/<dc:title[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i)?.[1];
        const creatorBlock = source.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i)?.[1] || "";
        const creators = Array.from(creatorBlock.matchAll(/<rdf:li[^>]*>([^<]+)<\/rdf:li>/g)).map((match) => {
            const parts = match[1].trim().split(/\s+/);
            return { creatorType: "author", family: parts.at(-1), given: parts.slice(0, -1).join(" ") };
        });
        const abstract = this.plainTextFromHTML(source.match(/<dc:description[^>]*>([\s\S]*?)<\/dc:description>/i)?.[1] || "");
        const date = source.match(/<xmp:CreateDate[^>]*>([^<]+)/i)?.[1] || "";
        let title = cleanText(xmpTitle);
        let confidence = 0;
        let provider = "";
        if (title) {
            confidence = 0.85;
            provider = "XMP";
        } else {
            let text = this.pdfTextFromStream(bytes);
            if (!text && /FlateDecode/.test(source)) {
                try {
                    const streamMatch = latin1Source.match(/stream\r?\n([\s\S]*?)endstream/);
                    if (streamMatch) {
                        const start = streamMatch.index + streamMatch[0].indexOf("\n") + 1;
                        let end = streamMatch.index + streamMatch[0].length - "endstream".length;
                        while (end > start && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end--;
                        const compressed = bytes.subarray(start, end);
                        const inflated = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
                        text = this.pdfTextFromStream(inflated);
                    }
                } catch {
                    warnings.push("压缩文本流无法解析");
                }
            }
            if (text) {
                title = cleanText(text);
                confidence = 0.55;
                provider = "PDF text";
            }
        }
        if (!title) {
            title = fallback;
            confidence = 0.25;
            provider = "filename";
            warnings.push("未识别可靠元数据，使用文件名兜底");
        }
        return {
            itemType: "journalArticle",
            title,
            creators,
            date,
            abstract,
            doi: "",
            isbn: "",
            issn: "",
            url: "",
            publicationTitle: "",
            publisher: "",
            arxiv_id: "",
            tags: [],
            confidence,
            provider,
            warnings
        };
    }

    openAdvancedImportDialog() {
        const dialog = new Dialog({
            title: "检索 / PDF 导入",
            content: `<div class="b3-dialog__content"><input class="b3-text-field fn__block" data-advanced-identifier placeholder="DOI、arXiv、ISBN、PMID/PMCID、URL"><input type="file" class="b3-text-field fn__block" data-advanced-pdf accept="application/pdf,.pdf"><select class="b3-select fn__block" data-advanced-duplicate><option value="skip">重复条目：跳过</option><option value="merge">重复条目：合并（只补空字段）</option><option value="create">重复条目：仍创建副本</option></select><button class="b3-button b3-button--outline" data-advanced-fetch>检索 / 解析</button><input class="b3-text-field fn__block" data-advanced-title placeholder="识别标题（可编辑）"><div data-advanced-preview></div></div><div class="b3-dialog__action"><button class="b3-button b3-button--text" data-advanced-import>确认导入</button></div>`,
            width: "600px"
        });
        this.prepareDialog(dialog);
        const identifier = dialog.element.querySelector("[data-advanced-identifier]");
        const pdf = dialog.element.querySelector("[data-advanced-pdf]");
        const duplicate = dialog.element.querySelector("[data-advanced-duplicate]");
        const title = dialog.element.querySelector("[data-advanced-title]");
        const preview = dialog.element.querySelector("[data-advanced-preview]");
        let pending = null;
        dialog.element.querySelector("[data-advanced-fetch]").addEventListener("click", () => {
            this.enqueue(async () => {
                if (pdf.files?.[0]) pending = await this.extractPDFMetadata(await pdf.files[0].arrayBuffer(), pdf.files[0].name);
                else pending = await this.lookupIdentifier(identifier.value);
                title.value = pending.title;
                const source = pending.provider || pending.kind || "online";
                preview.textContent = `来源：${source}；置信度：${pending.confidence ?? "在线接口"}${pending.warnings?.length ? `；${pending.warnings.join("；")}` : ""}`;
            });
        });
        dialog.element.querySelector("[data-advanced-import]").addEventListener("click", () => {
            this.enqueue(async () => {
                if (!pending) {
                    preview.textContent = "请先检索或解析";
                    return;
                }
                pending.title = cleanText(title.value) || pending.title;
                const result = await this.importPapers([pending], { duplicateAction: duplicate.value });
                preview.textContent = `已导入 ${result.imported} 篇，跳过重复 ${result.skipped} 篇`;
            });
        });
    }

    nodeRequire(name) {
        const requireFn = globalThis.window?.require || globalThis.require || require;
        if (typeof requireFn !== "function") throw new Error(`Node 模块不可用：${name}`);
        return requireFn(name);
    }

    async translationEnvironment(overrides = {}) {
        const names = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP", "LANG", "LC_ALL"];
        const env = {};
        names.forEach((name) => {
            if (process.env[name]) env[name] = process.env[name];
        });
        Object.entries(overrides).forEach(([name, value]) => {
            if (!/(?:key|secret|token|password|passwd|credential)/i.test(name)) env[name] = value;
        });
        const configuredNames = Array.isArray(this.settings.translationSecretNames)
            ? this.settings.translationSecretNames
            : String(this.settings.translationSecretNames || "").split(",");
        for (const name of new Set(configuredNames.map((value) => String(value).trim()).filter((value) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)))) {
            if (typeof this.getSecret !== "function") throw new Error("思源密钥接口不可用 / SiYuan secret API unavailable");
            const value = await this.getSecret(name);
            if (typeof value === "string" && value) env[name] = value;
        }
        return env;
    }

    async defaultProcessRunner(executable, args, options = {}) {
        const { spawn } = this.nodeRequire("child_process");
        return new Promise((resolve, reject) => {
            const child = spawn(executable, args, {
                env: options.env,
                windowsHide: true,
                signal: options.signal
            });
            let stdout = "";
            let stderr = "";
            let settled = false;
            const append = (target, value, limit = 1024 * 1024) => target.length < limit ? value.slice(0, limit - target.length) : "";
            child.stdout.on("data", (data) => { stdout += append(stdout, data.toString()); });
            child.stderr.on("data", (data) => { stderr += append(stderr, data.toString()); });
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                child.kill();
                const error = new Error(`pdf2zh 进程超时 / Process timeout after ${options.timeout || 30 * 60 * 1000} ms`);
                error.code = "ETIMEDOUT";
                reject(error);
            }, options.timeout || 30 * 60 * 1000);
            timer.unref?.();
            child.on("error", (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
            child.on("close", (code) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve({ code, stdout, stderr });
            });
        });
    }

    translationBackend() {
        return this.settings?.translationBackend === "server" ? "server" : "cli";
    }

    httpRequest(urlString, options = {}) {
        return new Promise((resolve, reject) => {
            let url;
            try {
                url = new URL(urlString);
            } catch {
                reject(new Error(`翻译服务地址无效：${urlString}`));
                return;
            }
            if (!/^https?:$/.test(url.protocol)) {
                reject(new Error(`翻译服务地址必须是 http/https：${urlString}`));
                return;
            }
            const httpModule = this.nodeRequire(url.protocol === "https:" ? "https" : "http");
            const BufferCtor = this.nodeRequire("buffer").Buffer || globalThis.Buffer;
            const signal = options.signal;
            if (signal?.aborted) {
                reject(translationAbortError());
                return;
            }
            const headers = { ...(options.headers || {}) };
            let body = null;
            if (options.json !== undefined) {
                body = BufferCtor.from(JSON.stringify(options.json), "utf8");
                headers["Content-Type"] = "application/json";
                headers["Content-Length"] = String(body.byteLength);
            } else if (typeof options.body === "string") {
                body = BufferCtor.from(options.body, "utf8");
                headers["Content-Length"] = String(body.byteLength);
            }
            const timeout = Math.max(1, Number(options.timeout) || 30000);
            let settled = false;
            let request = null;
            const cleanup = () => { signal?.removeEventListener?.("abort", onAbort); };
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                cleanup();
                fn(value);
            };
            const onAbort = () => {
                try { request?.destroy(); } catch {}
                finish(reject, translationAbortError());
            };
            try {
                request = httpModule.request(url, {
                    method: options.method || "GET",
                    headers,
                    timeout
                }, (response) => {
                    const chunks = [];
                    response.on("data", (chunk) => chunks.push(BufferCtor.isBuffer(chunk) ? chunk : BufferCtor.from(chunk)));
                    response.on("error", (error) => finish(reject, error));
                    response.on("end", () => finish(resolve, {
                        status: response.statusCode || 0,
                        headers: response.headers || {},
                        buffer: BufferCtor.concat(chunks)
                    }));
                });
            } catch (error) {
                finish(reject, error);
                return;
            }
            signal?.addEventListener?.("abort", onAbort, { once: true });
            request.on("timeout", () => {
                const error = new Error(`翻译服务请求超时（${Math.round(timeout / 1000)} 秒）`);
                error.code = "ETIMEDOUT";
                request.destroy(error);
            });
            request.on("error", (error) => finish(reject, signal?.aborted ? translationAbortError() : error));
            if (body) request.write(body);
            request.end();
        });
    }

    parseServerJson(response) {
        try {
            return JSON.parse(response.buffer.toString("utf8"));
        } catch {
            return null;
        }
    }

    pdf2zhServerFailure(payload, fallback = "翻译失败") {
        const result = payload?.result || {};
        const code = cleanText(result.errorCode || payload?.errorCode);
        const message = cleanText(result.userMessage || payload?.userMessage || payload?.message || payload?.error || result.message);
        if (code && PDF2ZH_SERVER_ERROR_MESSAGES[code]) return new Error(PDF2ZH_SERVER_ERROR_MESSAGES[code]);
        if (code) return new Error(`${fallback}（${code}）：${message || "未知错误"}`);
        return new Error(message ? `${fallback}：${message}` : fallback);
    }

    pickPdf2zhServerFile(fileList, mode) {
        const path = this.nodeRequire("path");
        const names = (Array.isArray(fileList) ? fileList : []).map((entry) => {
            if (typeof entry === "string") return entry;
            return cleanText(entry?.name || entry?.fileName || entry?.filename || entry?.path);
        }).filter(Boolean).map((name) => path.basename(name));
        const matchers = mode === "dual"
            ? [/\.LR_dual\.pdf$/i, /\.TB_dual\.pdf$/i, /_dual\.pdf$/i, /\.dual\.pdf$/i]
            : [/\.mono\.pdf$/i];
        for (const matcher of matchers) {
            const hit = names.find((name) => matcher.test(name));
            if (hit) return hit;
        }
        return names.find((name) => /\.pdf$/i.test(name)) || "";
    }

    delayWithAbort(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                reject(translationAbortError());
                return;
            }
            const timer = setTimeout(() => {
                cleanup();
                resolve();
            }, ms);
            const onAbort = () => {
                cleanup();
                reject(translationAbortError());
            };
            const cleanup = () => {
                clearTimeout(timer);
                signal?.removeEventListener?.("abort", onAbort);
            };
            signal?.addEventListener?.("abort", onAbort, { once: true });
        });
    }

    async cancelPdf2zhServerTask(baseUrl, taskId) {
        if (!baseUrl || !taskId) return;
        try {
            await this.httpRequest(`${baseUrl}/api/task/cancel`, {
                method: "POST",
                json: { taskId },
                timeout: 10000
            });
        } catch {}
    }

    pdf2zhServerExtraData(reasoningEffort = "") {
        // 默认不发送 temperature（官方模型固定温度、不接受该参数），也不发送 reasoning_effort
        // （与 Zotero PDF2zh 官方插件默认一致；部分模型强制思考，传 none 会报错）。
        const extraData = {
            openai_compatible_timeout: "300",
            openai_compatible_send_temperature: false
        };
        const effort = cleanText(reasoningEffort).toLowerCase();
        if (REASONING_EFFORTS.includes(effort)) {
            extraData.openai_compatible_reasoning_effort = effort;
            extraData.openai_compatible_send_reasoning_effort = true;
        }
        return extraData;
    }

    async runPdf2zhServer(options = {}) {
        const mode = options.mode === "dual" ? "dual" : "mono";
        const signal = options.signal;
        const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
        const baseUrl = (cleanText(this.settings.translationServerUrl) || DEFAULT_SETTINGS.translationServerUrl).replace(/\/+$/, "");
        let parsedBase;
        try {
            parsedBase = new URL(baseUrl);
        } catch {
            throw new Error(`翻译服务地址无效：${baseUrl}`);
        }
        if (!/^https?:$/.test(parsedBase.protocol)) throw new Error(`翻译服务地址必须是 http/https：${baseUrl}`);
        const engine = cleanText(this.settings.translationServerEngine) || DEFAULT_SETTINGS.translationServerEngine;
        const service = cleanText(this.settings.translationServerService) || DEFAULT_SETTINGS.translationServerService;
        const model = cleanText(this.settings.translationServerModel) || DEFAULT_SETTINGS.translationServerModel;
        const rawReasoningEffort = cleanText(this.settings.translationServerReasoningEffort).toLowerCase();
        const reasoningEffort = REASONING_EFFORTS.includes(rawReasoningEffort) ? rawReasoningEffort : "";
        const apiUrl = cleanText(this.settings.translationServerApiUrl) || DEFAULT_SETTINGS.translationServerApiUrl;
        const secretName = cleanText(this.settings.translationServerSecretName);
        if (!secretName) throw new Error("未配置翻译服务密钥名称：请在插件设置 → 翻译中填写思源密钥库里的变量名。");
        if (typeof this.getSecret !== "function") throw new Error("思源密钥接口不可用 / SiYuan secret API unavailable");
        const apiKey = await this.getSecret(secretName);
        if (typeof apiKey !== "string" || !apiKey.trim()) {
            throw new Error(`思源密钥库中找不到密钥「${secretName}」：请在思源 设置 → 密钥和变量 中配置后再翻译。`);
        }
        if (signal?.aborted) throw translationAbortError();
        const fs = this.nodeRequire("fs");
        const path = this.nodeRequire("path");
        const BufferCtor = this.nodeRequire("buffer").Buffer || globalThis.Buffer;
        const pdfBytes = fs.readFileSync(options.input);
        if (!pdfBytes || !pdfBytes.byteLength) throw new Error("PDF 原稿为空，无法翻译");

        let healthResponse;
        try {
            healthResponse = await this.httpRequest(`${baseUrl}/health`, { method: "GET", signal, timeout: 10000 });
        } catch (error) {
            if (error?.name === "AbortError" || signal?.aborted) throw translationAbortError();
            const detail = error?.code ? `（${error.code}）` : "";
            throw new Error(`无法连接 Zotero PDF2zh Server（${baseUrl}）：请确认 8890 服务已启动，或检查设置里的服务地址。${detail}`);
        }
        const health = this.parseServerJson(healthResponse);
        if (healthResponse.status !== 200 || health?.status !== "ok") {
            throw new Error(`Zotero PDF2zh Server 健康检查失败（HTTP ${healthResponse.status}）${health?.message ? `：${health.message}` : ""}`);
        }
        if (Array.isArray(health.engines) && health.engines.length && !health.engines.includes(engine)) {
            throw new Error(`翻译服务不支持引擎「${engine}」；当前可用引擎：${health.engines.join("、")}`);
        }

        const requestBody = {
            fileName: path.basename(options.input) || "paper.pdf",
            fileContent: BufferCtor.from(pdfBytes).toString("base64"),
            engine,
            service,
            sourceLang: cleanText(this.settings.translationSource) || "en",
            targetLang: pdf2zhServerTargetLang(this.settings.translationTarget),
            mono: mode === "mono",
            dual: mode === "dual",
            noDual: mode === "mono",
            noMono: mode === "dual",
            noWatermark: true,
            dualMode: "LR",
            qps: Math.max(1, Math.min(128, Number(this.settings.translationDualConcurrency) || 4)),
            poolSize: 0,
            asyncJob: true,
            llm_api: {
                apiType: "openai-compatible",
                configMode: "replace",
                apiUrl,
                model,
                apiKey: apiKey.trim(),
                extraData: this.pdf2zhServerExtraData(reasoningEffort)
            }
        };
        let acceptedResponse;
        try {
            acceptedResponse = await this.httpRequest(`${baseUrl}/translate`, {
                method: "POST",
                headers: {
                    "X-PDF2zh-Protocol": "accepted",
                    "X-PDF2zh-Plugin-Version": PLUGIN_VERSION
                },
                json: requestBody,
                signal,
                timeout: 60000
            });
        } catch (error) {
            if (error?.name === "AbortError" || signal?.aborted) throw translationAbortError();
            throw new Error(`提交翻译任务失败：${errorMessage(error)}`);
        }
        const accepted = this.parseServerJson(acceptedResponse);
        if (acceptedResponse.status < 200 || acceptedResponse.status >= 300 || !accepted?.taskId) {
            throw this.pdf2zhServerFailure(accepted, `提交翻译任务失败（HTTP ${acceptedResponse.status}）`);
        }
        const taskId = accepted.taskId;
        const pollInterval = Math.max(10, Number(options.pollIntervalMs) || 1000);
        const timeoutMs = Math.max(pollInterval, Number(options.timeoutMs) || 30 * 60 * 1000);
        const deadline = Date.now() + timeoutMs;
        let lastProgress = { progress: 0, message: "已提交翻译任务，等待服务端接收…" };
        onProgress(lastProgress);
        let finalTask = null;

        try {
            while (true) {
                if (signal?.aborted) throw translationAbortError();
                if (Date.now() > deadline) {
                    await this.cancelPdf2zhServerTask(baseUrl, taskId);
                    const error = new Error(`翻译超时（${Math.round(timeoutMs / 60000)} 分钟），已请求服务端取消任务`);
                    error.code = "ETIMEDOUT";
                    throw error;
                }
                const tasksResponse = await this.httpRequest(`${baseUrl}/api/tasks`, { method: "GET", signal, timeout: 15000 });
                const tasksPayload = this.parseServerJson(tasksResponse);
                let task = (Array.isArray(tasksPayload?.tasks) ? tasksPayload.tasks : []).find((entry) => entry?.taskId === taskId);
                if (!task) {
                    const historyResponse = await this.httpRequest(`${baseUrl}/api/history`, { method: "GET", signal, timeout: 15000 });
                    const historyPayload = this.parseServerJson(historyResponse);
                    task = (Array.isArray(historyPayload?.history) ? historyPayload.history : []).find((entry) => entry?.taskId === taskId);
                }
                if (task) {
                    const status = cleanText(task.status);
                    const progressValue = Number(task.progress);
                    const progress = Number.isFinite(progressValue) ? progressValue : lastProgress.progress;
                    const queueValue = Number(task.queuePosition);
                    const queuePosition = Number.isFinite(queueValue) ? queueValue : undefined;
                    const message = cleanText(task.message || task.error);
                    if (progress !== lastProgress.progress || queuePosition !== lastProgress.queuePosition || message !== lastProgress.message) {
                        lastProgress = { progress, message, queuePosition };
                        onProgress(lastProgress);
                    }
                    const finished = task.finished === true || ["完成", "失败", "已取消", "success", "failed", "cancelled"].includes(status);
                    if (finished) {
                        finalTask = task;
                        break;
                    }
                }
                await this.delayWithAbort(pollInterval, signal);
            }
        } catch (error) {
            if (error?.name === "AbortError" || signal?.aborted) {
                await this.cancelPdf2zhServerTask(baseUrl, taskId);
                throw translationAbortError();
            }
            throw error;
        }

        const finalStatus = cleanText(finalTask.status);
        if (["已取消", "cancelled", "canceled"].includes(finalStatus)) throw new Error("翻译任务已被取消");
        const fileList = Array.isArray(finalTask.fileList) && finalTask.fileList.length
            ? finalTask.fileList
            : (Array.isArray(finalTask.result?.fileList) ? finalTask.result.fileList : []);
        const failed = ["失败", "failed", "error"].includes(finalStatus) || finalTask.error || finalTask.result?.errorCode || finalTask.result?.status === "error";
        if (failed && !fileList.length) throw this.pdf2zhServerFailure(finalTask, "翻译失败");
        if (!fileList.length) throw new Error("翻译任务已完成，但服务端没有返回译文文件");
        const filename = this.pickPdf2zhServerFile(fileList, mode);
        if (!filename) throw new Error("翻译结果中没有找到可用的 PDF 译文文件");
        onProgress({ progress: 100, message: `正在下载译文 ${filename}`, queuePosition: undefined });
        let downloadResponse;
        try {
            downloadResponse = await this.httpRequest(`${baseUrl}/translatedFile/${encodeURIComponent(filename)}`, { method: "GET", signal, timeout: 120000 });
        } catch (error) {
            if (error?.name === "AbortError" || signal?.aborted) throw translationAbortError();
            throw new Error(`下载译文失败：${errorMessage(error)}`);
        }
        if (downloadResponse.status !== 200) {
            const payload = this.parseServerJson(downloadResponse);
            throw new Error(`下载译文失败（HTTP ${downloadResponse.status}）：${cleanText(payload?.message) || filename}`);
        }
        const bytes = new Uint8Array(downloadResponse.buffer);
        if (!bytes.byteLength) throw new Error("下载到的译文文件为空");
        return { bytes, filename, mode, taskId };
    }

    async runPdf2zh(options) {
        const mode = options.mode === "dual" ? "dual" : "mono";
        const runner = this.processRunner || this.defaultProcessRunner.bind(this);
        const executable = this.settings.pdf2zhPath || "pdf2zh";
        const args = [
            options.input,
            "--output", options.outputDir,
            "--li", this.settings.translationSource || "en",
            "--lo", this.settings.translationTarget || "zh",
            "-t", String(this.settings.translationDualConcurrency || 4),
            mode === "mono" ? "--no-dual" : "--no-mono"
        ];
        const result = await runner(executable, args, {
            env: await this.translationEnvironment(options.env),
            signal: options.signal || this.abortController.signal,
            timeout: options.timeout
        });
        if (result.code !== 0) throw new Error(`pdf2zh 退出码 ${result.code}：${result.stderr || result.stdout || "未知错误"}`);
        const path = this.nodeRequire("path");
        const base = path.basename(options.input, path.extname(options.input));
        return { outputPath: path.join(options.outputDir, `${base}-${mode}.pdf`), mode };
    }

    async uploadZoteroFile(itemKey, bytes, filename, options = {}) {
        const digest = this.nodeRequire("crypto").createHash("md5").update(bytes).digest();
        const md5 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
        return this.withWriteKey(async (apiKey) => {
            const authorization = new URLSearchParams({
                md5,
                filename,
                filesize: String(bytes.byteLength),
                mtime: String(Date.now())
            }).toString();
            const initialized = await this.zoteroRequest(`${USER_PREFIX}/items/${itemKey}/file`, {
                method: "POST",
                apiKey,
                rawBody: authorization,
                headers: { "If-None-Match": "*", "Content-Type": "application/x-www-form-urlencoded" },
                signal: options.signal
            });
            if (initialized.data?.exists) return { key: itemKey, exists: true };
            const uploadURL = initialized.data?.url;
            if (!uploadURL) throw new Error("Zotero 未返回附件上传地址");
            const encoder = new TextEncoder();
            const prefix = encoder.encode(initialized.data.prefix || "");
            const suffix = encoder.encode(initialized.data.suffix || "");
            const uploadBody = new Uint8Array(prefix.byteLength + bytes.byteLength + suffix.byteLength);
            uploadBody.set(prefix);
            uploadBody.set(bytes, prefix.byteLength);
            uploadBody.set(suffix, prefix.byteLength + bytes.byteLength);
            await this.zoteroRequest(uploadURL, {
                method: "POST",
                rawBody: uploadBody,
                headers: { "Content-Type": initialized.data.contentType || "application/x-www-form-urlencoded" },
                signal: options.signal
            });
            const registration = new URLSearchParams({ upload: initialized.data.uploadKey }).toString();
            await this.zoteroRequest(`${USER_PREFIX}/items/${itemKey}/file`, {
                method: "POST",
                apiKey,
                rawBody: registration,
                headers: { "If-None-Match": "*", "Content-Type": "application/x-www-form-urlencoded" },
                signal: options.signal
            });
            return { key: itemKey, exists: false };
        });
    }

    async translationAttachment(item, mode = "mono", options = {}) {
        // 只认文件型 PDF 附件：链接型（imported_url / linked_url）没有本地文件，/file/view/url 会返回 400。
        const attachment = this.pdfAttachments(item)[0];
        if (!attachment) throw new Error("没有可翻译的 PDF 原稿");
        const result = await this.zoteroRequest(`${USER_PREFIX}/items/${attachment.key}/file/view/url`, { signal: options.signal });
        const input = decodeURIComponent(new URL(result.data).pathname).replace(/^\/+/, "");
        let translated;
        if (this.translationBackend() === "server") {
            translated = await this.runPdf2zhServer({ input, mode, signal: options.signal, onProgress: options.onProgress });
        } else {
            const outputDir = this.nodeRequire("path").dirname(input);
            translated = await this.runPdf2zh({ input, outputDir, mode, signal: options.signal });
        }
        let bytes;
        let filename;
        if (translated.bytes) {
            bytes = translated.bytes;
            filename = translated.filename;
        } else {
            const fs = this.nodeRequire("fs");
            bytes = new Uint8Array(fs.readFileSync(translated.outputPath));
            filename = this.nodeRequire("path").basename(translated.outputPath);
        }
        const created = await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items`, {
            method: "POST",
            apiKey,
            headers: { "Zotero-Write-Token": createWriteToken() },
            body: [{
                itemType: "attachment",
                linkMode: "imported_file",
                parentItem: item.key,
                title: filename,
                contentType: "application/pdf",
                tags: [],
                collections: []
            }],
            signal: options.signal
        }));
        const createdEntry = created.data?.successful?.["0"];
        const key = createdEntry?.key || createdEntry?.data?.key;
        if (!key) throw new Error("译稿附件创建失败");
        let uploaded;
        try {
            uploaded = await this.uploadZoteroFile(key, bytes, filename, { signal: options.signal });
            await this.recordActivity("translation");
        } catch (error) {
            try {
                await this.withWriteKey(async (apiKey) => {
                    let version = createdEntry?.version ?? createdEntry?.data?.version;
                    if (version === undefined) {
                        const current = await this.zoteroRequest(`${USER_PREFIX}/items/${key}`, { apiKey });
                        version = current.data?.data?.version ?? current.data?.version;
                    }
                    await this.zoteroRequest(`${USER_PREFIX}/items/${key}`, {
                        method: "DELETE",
                        apiKey,
                        headers: { "If-Unmodified-Since-Version": String(version) }
                    });
                });
            } catch {}
            throw error;
        }
        if (!options.importToSiyuan) return uploaded;
        const siyuan = await this.importAttachmentData(item, {
            key,
            filename,
            bytes,
            modified: 0
        }, { signal: options.signal, translation: true });
        return { ...uploaded, siyuan };
    }

    initTranslationState() {
        if (this.translationJobs) return;
        this.translationJobs = new Map();
        this.translationControllers = new Map();
        this.translationQueue = [];
        this.translationActive = 0;
        this.translationCancelled = false;
    }

    async queueTranslations(itemKeys, mode = "mono") {
        this.initTranslationState();
        this.translationCancelled = false;
        const items = [...new Set(itemKeys)].map((key) => this.library.items.find((item) => item.key === key)).filter(Boolean);
        for (const item of items) {
            const status = this.translationJobs.get(item.key)?.status;
            if (status === "running" || status === "pending") continue;
            this.translationQueue.push(item);
            this.translationJobs.set(item.key, { status: "pending", mode, error: "" });
        }
        this.processTranslationQueue();
    }

    processTranslationQueue() {
        const concurrency = Math.max(1, Math.min(8, Number(this.settings.translationConcurrency) || 1));
        while (!this.translationCancelled && this.translationActive < concurrency && this.translationQueue.length) {
            const item = this.translationQueue.shift();
            const controller = new AbortController();
            this.translationControllers.set(item.key, controller);
            this.translationActive++;
            this.translationJobs.set(item.key, { status: "running", mode: this.translationJobs.get(item.key)?.mode || "mono", error: "" });
            this.runTranslationJob(item, controller).finally(() => {
                this.translationActive--;
                this.translationControllers.delete(item.key);
                this.processTranslationQueue();
            });
        }
        this.renderTranslationStatus();
    }

    async runTranslationJob(item, controller) {
        const mode = this.translationJobs.get(item.key)?.mode || "mono";
        const onProgress = (progress) => {
            const job = this.translationJobs.get(item.key);
            if (!job || job.status !== "running") return;
            this.translationJobs.set(item.key, {
                ...job,
                progress: Number.isFinite(Number(progress?.progress)) ? Number(progress.progress) : job.progress,
                message: cleanText(progress?.message || ""),
                queuePosition: progress?.queuePosition
            });
            this.renderTranslationStatus();
        };
        try {
            const result = await this.translationAttachment(item, mode, { signal: controller.signal, onProgress });
            this.translationJobs.set(item.key, { status: controller.signal.aborted ? "cancelled" : "completed", mode, error: "", result, progress: 100 });
        } catch (error) {
            const cancelled = controller.signal.aborted || error.name === "AbortError";
            this.translationJobs.set(item.key, { status: cancelled ? "cancelled" : "error", mode, error: errorMessage(error) });
        }
        this.renderTranslationStatus();
    }

    async waitForTranslationIdle(timeoutMs = 31 * 60 * 1000) {
        const deadline = Date.now() + timeoutMs;
        while (this.translationActive > 0 || this.translationQueue.length) {
            if (Date.now() >= deadline) throw new Error("等待翻译队列结束超时 / Translation queue wait timeout");
            await new Promise((resolve) => {
                setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now())));
            });
        }
    }

    cancelTranslation(itemKey) {
        this.initTranslationState();
        const job = this.translationJobs.get(itemKey);
        if (job && ["running", "pending"].includes(job.status)) {
            this.translationJobs.set(itemKey, { ...job, status: "cancelled", error: "" });
        }
        this.translationQueue = this.translationQueue.filter((item) => item.key !== itemKey);
        this.translationControllers.get(itemKey)?.abort();
        this.renderTranslationStatus();
    }

    cancelTranslations() {
        this.initTranslationState();
        this.translationCancelled = true;
        for (const item of this.translationQueue) {
            this.translationJobs.set(item.key, { status: "cancelled", mode: this.translationJobs.get(item.key)?.mode || "mono", error: "" });
        }
        this.translationQueue = [];
        for (const controller of this.translationControllers.values()) controller.abort();
        this.renderTranslationStatus();
    }

    renderTranslationStatus() {
        if (!this.translationJobs) return;
        const values = [...this.translationJobs.values()];
        const running = values.filter((job) => job.status === "running").length;
        const completed = values.filter((job) => job.status === "completed").length;
        const failed = values.filter((job) => job.status === "error").length;
        const cancelled = values.filter((job) => job.status === "cancelled").length;
        const detail = values
            .filter((job) => job.status === "running")
            .map((job) => job.message || (Number.isFinite(Number(job.progress)) ? `进度 ${Number(job.progress)}%` : ""))
            .filter(Boolean)
            .join("；");
        this.renderStatus(`翻译：运行 ${running}，完成 ${completed}，失败 ${failed}，取消 ${cancelled}${detail ? `（${detail}）` : ""}`);
        this.updateTranslationStatusBar({ running, completed, failed, cancelled, total: values.length, detail });
    }

    openTranslationDialog(item) {
        const dialog = new Dialog({
            title: `翻译 / ${itemTitle(item)}`,
            content: `<div class="b3-dialog__content"><select class="b3-select fn__block" data-translation-mode><option value="mono">单语译稿</option><option value="dual">双语对照译稿</option></select><p>使用 pdf2zh 创建独立译稿附件，不覆盖原始 PDF。</p></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel" data-translation-cancel>取消此文献翻译</button><button class="b3-button b3-button--text" data-translation-start>开始翻译</button></div>`,
            width: "480px"
        });
        this.prepareDialog(dialog);
        const mode = dialog.element.querySelector("[data-translation-mode]");
        dialog.element.querySelector("[data-translation-start]").addEventListener("click", () => {
            this.enqueue(() => this.queueTranslations([item.key], mode.value));
            dialog.destroy();
        });
        dialog.element.querySelector("[data-translation-cancel]").addEventListener("click", () => {
            this.cancelTranslation(item.key);
            dialog.destroy();
        });
    }

    researchPaperIdentity(paper) {
        const arxiv = cleanText(paper?.arxiv_id || paper?.arxivId).replace(/^arxiv:\s*/i, "").replace(/v\d+$/i, "").toLowerCase();
        const doi = cleanText(paper?.doi || paper?.DOI).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").toLowerCase();
        const title = cleanText(paper?.title).toLocaleLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").trim();
        return { arxiv, doi, title };
    }

    researchItemMatches(item, paper) {
        const expected = this.researchPaperIdentity(paper);
        const data = item?.data || {};
        const actual = this.researchPaperIdentity({
            arxiv_id: data.archiveID || data.extra?.match(/arxiv:\s*([^\s;]+)/i)?.[1] || data.url?.match(/arxiv\.org\/(?:abs|pdf)\/([^\s/]+)/i)?.[1] || "",
            doi: data.DOI || data.doi,
            title: data.title
        });
        if (expected.arxiv && actual.arxiv) return expected.arxiv === actual.arxiv;
        if (expected.doi && actual.doi) return expected.doi === actual.doi;
        return !!expected.title && expected.title === actual.title;
    }

    researchItemData(paper, itemType = paper?.itemType || "preprint") {
        const identity = this.researchPaperIdentity(paper);
        // Zotero 拒绝同时带 name 与 firstName/lastName 的作者，必须二选一。
        const creators = Array.isArray(paper.creators)
            ? paper.creators.map((creator) => {
                const creatorType = creator.creatorType || "author";
                const lastName = cleanText(creator.family || creator.lastName);
                const firstName = cleanText(creator.given || creator.firstName);
                if (lastName || firstName) return { creatorType, lastName, firstName };
                const name = cleanText(creator.name);
                return name ? { creatorType, name } : null;
            }).filter(Boolean)
            : (Array.isArray(paper.authors) ? paper.authors : [])
                .map((name) => cleanText(name))
                .filter(Boolean)
                .map((name) => ({ creatorType: "author", name }));
        const data = {
            itemType,
            title: cleanText(paper.title),
            creators,
            abstractNote: cleanText(paper.abstract || paper.summary),
            date: cleanText(paper.published || paper.date),
            url: cleanText(paper.url) || (identity.arxiv ? `https://arxiv.org/abs/${identity.arxiv}` : ""),
            DOI: cleanText(paper.doi || paper.DOI),
            extra: identity.arxiv ? `arXiv: ${identity.arxiv}` : "",
            tags: (Array.isArray(paper.tags) ? paper.tags : []).filter(Boolean).map((tag) => ({ tag: cleanText(tag) })),
            collections: []
        };
        if (itemType === "preprint") {
            data.repository = identity.arxiv ? "arXiv" : cleanText(paper.venue);
            data.archiveID = identity.arxiv;
        } else {
            data.publicationTitle = cleanText(paper.venue || paper.publicationTitle || paper.journal);
        }
        return data;
    }

    async ensureResearchCollection(name) {
        const normalized = cleanText(name).toLocaleLowerCase();
        const existing = (this.library.collections || []).find((collection) => cleanText(collection.data?.name).toLocaleLowerCase() === normalized);
        if (existing) return existing.key;
        const created = await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/collections`, {
            method: "POST",
            apiKey,
            headers: { "Zotero-Write-Token": createWriteToken() },
            body: [{ name: cleanText(name), parentCollection: false }]
        }));
        const saved = created.data?.successful?.["0"];
        const key = saved?.key || saved?.data?.key;
        if (!key) throw new Error("Zotero did not return the created collection key.");
        const collection = { key, data: { ...saved.data, key } };
        this.library.collections.push(collection);
        if (this.library.collectionObjects) this.library.collectionObjects[key] = collection;
        return key;
    }

    async assignResearchCollection(item, collectionKey) {
        const collections = Array.isArray(item.data?.collections) ? item.data.collections : [];
        if (collections.includes(collectionKey)) return false;
        const nextCollections = [...collections, collectionKey];
        await this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items/${item.key}`, {
            method: "PATCH",
            apiKey,
            headers: { "If-Unmodified-Since-Version": String(item.data?.version ?? item.version) },
            body: { collections: nextCollections }
        }));
        item.data.collections = nextCollections;
        return true;
    }

    async createResearchItem(paper, collectionKey = "") {
        return this.withWriteKey(async (apiKey) => {
            let created;
            const itemData = this.researchItemData(paper);
            itemData.collections = collectionKey ? [collectionKey] : [];
            try {
                created = await this.zoteroRequest(`${USER_PREFIX}/items`, {
                    method: "POST",
                    apiKey,
                    headers: { "Zotero-Write-Token": createWriteToken() },
                    body: [itemData]
                });
            } catch (error) {
                if (error.status !== 400 || !/itemtype|preprint/i.test(errorMessage(error))) throw error;
                const fallbackData = this.researchItemData(paper, "journalArticle");
                fallbackData.collections = collectionKey ? [collectionKey] : [];
                created = await this.zoteroRequest(`${USER_PREFIX}/items`, {
                    method: "POST",
                    apiKey,
                    headers: { "Zotero-Write-Token": createWriteToken() },
                    body: [fallbackData]
                });
            }
            // Zotero 的逐条失败是 HTTP 200 + failed 映射：类型被拒时同样要回退一次。
            const rejected = created.data?.failed?.["0"];
            const rejectedReason = cleanText(rejected?.message || rejected?.data?.message || "");
            if (!created.data?.successful?.["0"] && /itemtype|preprint/i.test(rejectedReason)) {
                const retryData = this.researchItemData(paper, "journalArticle");
                retryData.collections = collectionKey ? [collectionKey] : [];
                created = await this.zoteroRequest(`${USER_PREFIX}/items`, {
                    method: "POST",
                    apiKey,
                    headers: { "Zotero-Write-Token": createWriteToken() },
                    body: [retryData]
                });
            }
            const saved = created.data?.successful?.["0"];
            const key = saved?.key || saved?.data?.key;
            if (!key) {
                const failed = created.data?.failed?.["0"];
                const reason = cleanText(failed?.message || failed?.data?.message || "");
                throw new Error(`Zotero did not return the created item key.${reason ? ` ${reason}` : ""}`);
            }
            return { key, data: { ...saved.data, key } };
        });
    }

    async createResearchAttachment(itemKey, paper) {
        const url = cleanText(paper.pdf_url || paper.pdfUrl);
        if (!url || !/^https?:\/\//i.test(url)) return null;
        return this.withWriteKey((apiKey) => this.zoteroRequest(`${USER_PREFIX}/items`, {
            method: "POST",
            apiKey,
            headers: { "Zotero-Write-Token": createWriteToken() },
            body: [{
                itemType: "attachment",
                linkMode: "linked_url",
                parentItem: itemKey,
                title: "PDF",
                url,
                contentType: "application/pdf",
                tags: [],
                collections: []
            }]
        }));
    }

    async ensurePapers(papers, options = {}) {
        if (!Array.isArray(papers) || papers.length > 50) throw new Error("papers must be an array of at most 50 items.");
        if (!papers.length) return [];
        if (!this.settings.notebook) throw new Error(this.t("selectNotebook"));
        await this.refreshLibrary(false);
        const collectionKey = await this.ensureResearchCollection("daily");
        const results = [];
        let changed = false;
        for (const paper of papers) {
            try {
                if (!cleanText(paper?.title)) throw new Error("Paper title is required.");
                let item = this.library.items.find((candidate) => this.researchItemMatches(candidate, paper));
                let itemStatus = "existing";
                if (!item || options.forceCreate) {
                    item = await this.createResearchItem(paper, collectionKey);
                    itemStatus = "created";
                    changed = true;
                    this.library.items.push(item);
                    if (this.library.itemObjects) this.library.itemObjects[item.key] = item;
                    await this.createResearchAttachment(item.key, paper);
                }
                if (await this.assignResearchCollection(item, collectionKey)) changed = true;
                const documents = await this.createOrOpen(item, { openTab: false });
                results.push({
                    arxivId: this.researchPaperIdentity(paper).arxiv,
                    title: cleanText(paper.title),
                    itemKey: item.key,
                    itemStatus,
                    ...documents
                });
            } catch (error) {
                results.push({
                    arxivId: this.researchPaperIdentity(paper).arxiv,
                    title: cleanText(paper?.title),
                    itemStatus: "error",
                    error: errorMessage(error)
                });
            }
        }
        if (changed) await this.refreshLibrary(false);
        return results;
    }

    researchDocumentPath(path) {
        const value = cleanText(path);
        if (!value.startsWith("/") || value.includes("\\") || value.split("/").some((part) => part === "..")) {
            throw new Error("Invalid document path.");
        }
        const segments = value.split("/").filter(Boolean).map((part) => safeDocumentTitle(part, "doc"));
        if (!segments.length) throw new Error("Invalid document path.");
        return `/${segments.join("/")}`;
    }

    researchContentHash(exported) {
        const withoutTitle = String(exported || "").replace(/^# [^\n]+(?:\r?\n){2}/, "");
        return stableHash(prepareNoteMarkdown(withoutTitle));
    }

    validateResearchWrite(operation) {
        if (cleanText(operation?.markdown).length > 2 * 1024 * 1024) throw new Error("Markdown is too large.");
        Object.keys(operation?.attrs || {}).forEach((name) => {
            if (!name.startsWith("custom-research-")) throw new Error("Unsupported document attribute.");
        });
        if (operation?.path) this.researchDocumentPath(operation.path);
        if (operation?.onConflict && !["report", "overwrite"].includes(operation.onConflict)) {
            throw new Error("Unsupported conflict policy.");
        }
    }

    async readResearchDocument(docId) {
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                return await this.request("/api/lute/copyStdMarkdown", { id: docId });
            } catch (error) {
                if (!/document metadata is not ready/i.test(errorMessage(error)) || attempt === 4) throw error;
                await new Promise((resolve) => setTimeout(resolve, this.researchReadRetryDelay ?? 500));
            }
        }
        throw new Error("Unable to read document metadata.");
    }

    async createResearchDocumentWithMd(path, markdown) {
        const segments = this.researchDocumentPath(path).split("/").filter(Boolean);
        let currentPath = "";
        let docId = "";
        for (let index = 0; index < segments.length; index++) {
            currentPath += `/${segments[index]}`;
            const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path: currentPath });
            if (ids?.length) {
                docId = ids[0];
                continue;
            }
            docId = await this.request("/api/filetree/createDocWithMd", {
                notebook: this.settings.notebook,
                path: currentPath,
                markdown: index === segments.length - 1 ? String(markdown || "") : ""
            });
            if (index < segments.length - 1) await this.readResearchDocument(docId);
        }
        return docId;
    }

    async writeDocuments(documents) {
        if (!Array.isArray(documents) || documents.length > 50) throw new Error("documents must be an array of at most 50 items.");
        documents.forEach((operation) => this.validateResearchWrite(operation));
        const results = [];
        for (const operation of documents) {
            try {
                let docId = cleanText(operation.docId);
                let path = operation.path ? this.researchDocumentPath(operation.path) : "";
                if (!docId && path) {
                    const ids = await this.request("/api/filetree/getIDsByHPath", { notebook: this.settings.notebook, path });
                    docId = ids?.[0] || "";
                }
                if (!docId && !path) throw new Error("docId or path is required.");
                if (!docId) {
                    if (operation.expectedHash !== null && operation.onConflict !== "overwrite") {
                        results.push({ path, status: "conflict", error: "Document does not exist." });
                        continue;
                    }
                    docId = await this.createResearchDocumentWithMd(path, operation.markdown);
                } else {
                    const current = await this.readResearchDocument(docId);
                    const currentHash = this.researchContentHash(current);
                    if (operation.onConflict !== "overwrite" && currentHash !== operation.expectedHash) {
                        results.push({ docId, path, status: "conflict", contentHash: currentHash });
                        continue;
                    }
                    await this.request("/api/block/updateBlock", {
                        dataType: "markdown",
                        data: String(operation.markdown || ""),
                        id: docId
                    });
                }
                const exported = await this.readResearchDocument(docId);
                const contentHash = this.researchContentHash(exported);
                await this.request("/api/attr/setBlockAttrs", {
                    id: docId,
                    attrs: {
                        ...(operation.attrs || {}),
                        "custom-research-content-hash": contentHash
                    }
                });
                results.push({ docId, path, status: "written", contentHash });
            } catch (error) {
                results.push({ docId: operation.docId || "", path: operation.path || "", status: "error", error: errorMessage(error) });
            }
        }
        return results;
    }

    workflowJobPath(directory, name) {
        if (!/^[a-zA-Z0-9_.-]+\.json$/.test(name)) throw new Error("Invalid workflow job name.");
        return `/data/storage/petal/${PLUGIN_NAME}/jobs/${directory}/${name}`;
    }

    async listWorkflowJobs(directory) {
        const rows = await this.request("/api/file/readDir", {
            path: `/data/storage/petal/${PLUGIN_NAME}/jobs/${directory}`
        });
        return (rows || []).filter((row) => !row.isDir && /\.json$/.test(row.name)).map((row) => ({
            name: row.name,
            updated: Number(row.updated || 0)
        })).sort((a, b) => a.updated - b.updated || a.name.localeCompare(b.name));
    }

    async readWorkflowJob(directory, name) {
        const response = await fetch("/api/file/getFile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: this.workflowJobPath(directory, name) }),
            signal: this.abortController.signal
        });
        if (!response.ok) throw new Error(`Unable to read workflow job: ${response.status}`);
        return response.json();
    }

    async writeWorkflowJob(directory, name, value) {
        const body = new FormData();
        const path = this.workflowJobPath(directory, name);
        body.append("path", path);
        body.append("isDir", "false");
        body.append("modTime", String(Math.floor(Date.now() / 1000)));
        body.append("file", new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), name);
        const response = await fetch("/api/file/putFile", {
            method: "POST",
            body,
            signal: this.abortController.signal
        });
        if (!response.ok) throw new Error(`Unable to write workflow job: ${response.status}`);
        const result = await response.json();
        if (result.code !== 0) throw new Error(result.msg || "Unable to write workflow job.");
    }

    async moveWorkflowJob(from, to) {
        await this.request("/api/file/renameFile", { path: from, newPath: to });
    }

    async removeWorkflowJob(directory, name) {
        await this.request("/api/file/removeFile", { path: this.workflowJobPath(directory, name) });
    }

    async claimWorkflowJob() {
        return this.withExclusiveLock(`${PLUGIN_NAME}:workflow-jobs`, async () => {
            const jobs = await this.listWorkflowJobs("pending");
            if (!jobs.length) return null;
            const name = jobs[0].name;
            const job = await this.readWorkflowJob("pending", name);
            await this.moveWorkflowJob(
                this.workflowJobPath("pending", name),
                this.workflowJobPath("processing", name)
            );
            return { ...job, _name: name };
        });
    }

    async recoverWorkflowJobs(now = Date.now()) {
        const jobs = await this.listWorkflowJobs("processing");
        const staleBefore = now - 15 * 60 * 1000;
        for (const job of jobs) {
            const updated = job.updated > 0 && job.updated < 1000000000000 ? job.updated * 1000 : job.updated;
            if (updated > staleBefore) continue;
            await this.moveWorkflowJob(
                this.workflowJobPath("processing", job.name),
                this.workflowJobPath("pending", job.name)
            );
        }
    }

    async processWorkflowJob(job) {
        try {
            if (!cleanText(job?.id)) throw new Error("Job id is required.");
            let result;
            if (job.type === "ensure_papers") {
                const papers = await this.ensurePapers(job.payload?.papers);
                result = { papers };
                const failures = papers.filter((paper) => paper.itemStatus === "error");
                return {
                    status: failures.length === papers.length ? "failed" : failures.length ? "partial" : "completed",
                    result,
                    error: failures.length ? `${failures.length} paper operation(s) failed.` : undefined
                };
            }
            if (job.type === "write_documents") {
                const documents = await this.writeDocuments(job.payload?.documents);
                result = { documents };
                const failures = documents.filter((document) => document.status === "error");
                return {
                    status: failures.length === documents.length ? "failed" : failures.length ? "partial" : "completed",
                    result,
                    error: failures.length ? `${failures.length} document operation(s) failed.` : undefined
                };
            }
            return { status: "failed", error: `Unsupported workflow job type: ${job.type}` };
        } catch (error) {
            return { status: "failed", error: errorMessage(error) };
        }
    }

    async finishWorkflowJob(job, outcome) {
        const directory = outcome.status === "failed" ? "failed" : "completed";
        await this.writeWorkflowJob(directory, job._name, {
            id: job.id,
            type: job.type,
            status: outcome.status,
            result: outcome.result || null,
            error: outcome.error || "",
            completedAt: new Date().toISOString()
        });
        await this.removeWorkflowJob("processing", job._name);
    }

    async processWorkflowQueue() {
        if (this.workflowQueueRunning) return;
        this.workflowQueueRunning = true;
        try {
            const job = await this.claimWorkflowJob();
            if (!job) return;
            const outcome = await this.processWorkflowJob(job);
            await this.finishWorkflowJob(job, outcome);
        } finally {
            this.workflowQueueRunning = false;
        }
    }

    startWorkflowQueue() {
        if (this.settings.workflowQueueEnabled === false || this.workflowQueueTimer) return;
        this.recoverWorkflowJobs().catch(() => {});
        this.processWorkflowQueue().catch(() => {});
        this.workflowQueueTimer = setInterval(() => {
            this.processWorkflowQueue().catch(() => {});
        }, 2000);
    }

    stopWorkflowQueue() {
        if (this.workflowQueueTimer) clearInterval(this.workflowQueueTimer);
        this.workflowQueueTimer = null;
        this.workflowQueueRunning = false;
    }

    async sanitizeNoteHTML(html) {
        const documentNode = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
        const allowed = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "STRONG", "B", "EM", "I", "DEL", "S", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "A", "IMG", "HR", "BR", "SUP", "SUB", "DIV", "SPAN"]);
        const removeWithContent = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH"]);
        const walk = (node) => {
            Array.from(node.children).forEach((child) => {
                walk(child);
                if (removeWithContent.has(child.tagName)) {
                    child.remove();
                    return;
                }
                if (!allowed.has(child.tagName)) {
                    child.replaceWith(...Array.from(child.childNodes));
                    return;
                }
                Array.from(child.attributes).forEach((attribute) => {
                    const name = attribute.name.toLowerCase();
                    const keep = (child.tagName === "A" && ["href", "title"].includes(name))
                        || (child.tagName === "IMG" && ["src", "alt", "title"].includes(name))
                        || (["TD", "TH"].includes(child.tagName) && ["colspan", "rowspan"].includes(name));
                    if (!keep) child.removeAttribute(attribute.name);
                });
                if (child.tagName === "A") {
                    const href = safeExternalURL(child.getAttribute("href"));
                    if (href) child.setAttribute("href", href);
                    else child.removeAttribute("href");
                }
            });
        };
        walk(documentNode.body);
        const warnings = [];
        let totalBytes = 0;
        const images = Array.from(documentNode.body.querySelectorAll("img"));
        for (const image of images) {
            const src = image.getAttribute("src") || "";
            if (/^data:/i.test(src)) {
                if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)) image.remove();
                continue;
            }
            if (/^https?:\/\//i.test(src)) continue;
            let normalized;
            try {
                normalized = decodeURIComponent(src.replace(/^\//, ""));
            } catch {
                warnings.push(`${src}: invalid image path encoding`);
                image.remove();
                continue;
            }
            if (!/^assets\/[a-zA-Z0-9_.?=&%\/-]+$/.test(normalized) || normalized.includes("..")) {
                warnings.push(`${src}: unsupported image path`);
                image.remove();
                continue;
            }
            try {
                const response = await fetch("/api/file/getFile", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ path: `/data/${normalized}` }),
                    signal: this.abortController.signal
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const blob = await response.blob();
                if (blob.size > MAX_IMAGE_BYTES || totalBytes + blob.size > MAX_TOTAL_IMAGE_BYTES) {
                    throw new Error("image size limit exceeded");
                }
                if (!/^image\/(?:png|jpeg|gif|webp)$/.test(blob.type)) throw new Error(`unsupported image type ${blob.type}`);
                totalBytes += blob.size;
                image.setAttribute("src", await this.blobToDataURL(blob));
            } catch (error) {
                warnings.push(`${src}: ${errorMessage(error)}`);
                image.remove();
            }
        }
        return { html: documentNode.body.innerHTML, warnings };
    }

    blobToDataURL(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    }
}

ZoteroNotesPlugin.isDirectChildOfRoot = isDirectChildOfRoot;
ZoteroNotesPlugin.collisionTitle = collisionTitle;
ZoteroNotesPlugin.stableHash = stableHash;
ZoteroNotesPlugin.diffObjectVersions = diffObjectVersions;
ZoteroNotesPlugin.composeLibraryFromObjects = composeLibraryFromObjects;
ZoteroNotesPlugin.cacheToLibrary = cacheToLibrary;
ZoteroNotesPlugin.totalResultsHeader = totalResultsHeader;
ZoteroNotesPlugin.isPdfAttachment = isPdfAttachment;
ZoteroNotesPlugin.pdfParentsFromItemObjects = pdfParentsFromItemObjects;
ZoteroNotesPlugin.attachmentCountFromItemObjects = attachmentCountFromItemObjects;
ZoteroNotesPlugin.analyzeFormatLosses = analyzeFormatLosses;
ZoteroNotesPlugin.prepareNoteMarkdown = prepareNoteMarkdown;
ZoteroNotesPlugin.stripLeadingTitleHeading = stripLeadingTitleHeading;
ZoteroNotesPlugin.normalizeReadStatus = normalizeReadStatus;
ZoteroNotesPlugin.normalizeReadProgress = normalizeReadProgress;
ZoteroNotesPlugin.readStateFromAttrs = readStateFromAttrs;
ZoteroNotesPlugin.readStateAttrs = readStateAttrs;
ZoteroNotesPlugin.normalizeReadingStateCache = normalizeReadingStateCache;
ZoteroNotesPlugin.ATTR_READ_STATUS = ATTR_READ_STATUS;
ZoteroNotesPlugin.ATTR_READ_PROGRESS = ATTR_READ_PROGRESS;
ZoteroNotesPlugin.READ_STATUSES = READ_STATUSES;
ZoteroNotesPlugin.ACTIVITY_TYPES = ACTIVITY_TYPES;
ZoteroNotesPlugin.ACTIVITY_WINDOW_DAYS = ACTIVITY_WINDOW_DAYS;
ZoteroNotesPlugin.normalizeActivityLog = normalizeActivityLog;
ZoteroNotesPlugin.pruneActivityLog = pruneActivityLog;
ZoteroNotesPlugin.summarizeActivity = summarizeActivity;
ZoteroNotesPlugin.summarizeReadStatus = summarizeReadStatus;
ZoteroNotesPlugin.countCitationKeys = countCitationKeys;
ZoteroNotesPlugin.csvCell = csvCell;
ZoteroNotesPlugin.buildStatisticsCsv = buildStatisticsCsv;
ZoteroNotesPlugin.statisticsExportPath = statisticsExportPath;
ZoteroNotesPlugin.ATTR_RELATED = ATTR_RELATED;
ZoteroNotesPlugin.ATTR_RELATED_LINK = ATTR_RELATED_LINK;
ZoteroNotesPlugin.RELATION_TYPES = RELATION_TYPES;
ZoteroNotesPlugin.relationKeysFromUris = relationKeysFromUris;
ZoteroNotesPlugin.creatorTokens = creatorTokens;
ZoteroNotesPlugin.tagTokens = tagTokens;
ZoteroNotesPlugin.collectionTokens = collectionTokens;
ZoteroNotesPlugin.sharedTokens = sharedTokens;
ZoteroNotesPlugin.buildSimilarityCandidates = buildSimilarityCandidates;
ZoteroNotesPlugin.mergeRelationCandidates = mergeRelationCandidates;
ZoteroNotesPlugin.sortAndLimitCandidates = sortAndLimitCandidates;
ZoteroNotesPlugin.normalizeManualRelations = normalizeManualRelations;
ZoteroNotesPlugin.DEFAULT_ATTACHMENT_IMPORT_DIR = DEFAULT_ATTACHMENT_IMPORT_DIR;
ZoteroNotesPlugin.ATTACHMENT_LEDGER_FILE = ATTACHMENT_LEDGER_FILE;
ZoteroNotesPlugin.normalizeAttachmentImportDir = normalizeAttachmentImportDir;
ZoteroNotesPlugin.safeAttachmentFilename = safeAttachmentFilename;
ZoteroNotesPlugin.attachmentMarkdownLink = attachmentMarkdownLink;
ZoteroNotesPlugin.normalizeAttachmentLedger = normalizeAttachmentLedger;
ZoteroNotesPlugin.DEFAULT_HOME_TEMPLATE = DEFAULT_HOME_TEMPLATE;
ZoteroNotesPlugin.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
ZoteroNotesPlugin.REASONING_EFFORTS = REASONING_EFFORTS;
ZoteroNotesPlugin.ATTR_HOME = ATTR_HOME;
ZoteroNotesPlugin.pdfPageCountFromBytes = pdfPageCountFromBytes;
ZoteroNotesPlugin.isTranslationFilename = isTranslationFilename;
ZoteroNotesPlugin.computeReadingProgress = computeReadingProgress;
ZoteroNotesPlugin.deriveReadStatusFromProgress = deriveReadStatusFromProgress;
ZoteroNotesPlugin.parseLastPageIndexSettings = parseLastPageIndexSettings;
ZoteroNotesPlugin.FAILURE_MESSAGE_MS = FAILURE_MESSAGE_MS;
ZoteroNotesPlugin.ATTR_CITES = ATTR_CITES;
ZoteroNotesPlugin.ATTR_STYLE = ATTR_STYLE;
ZoteroNotesPlugin.ATTR_BIBSNAP = ATTR_BIBSNAP;
ZoteroNotesPlugin.ITEM_EDITOR_FIELDS = ITEM_EDITOR_FIELDS;
ZoteroNotesPlugin.itemEditFieldSpecs = itemEditFieldSpecs;
ZoteroNotesPlugin.creatorsToText = creatorsToText;
ZoteroNotesPlugin.parseCreatorsText = parseCreatorsText;
ZoteroNotesPlugin.tagsToText = tagsToText;
ZoteroNotesPlugin.parseTagsText = parseTagsText;
ZoteroNotesPlugin.itemEditPatch = itemEditPatch;

module.exports = ZoteroNotesPlugin;
