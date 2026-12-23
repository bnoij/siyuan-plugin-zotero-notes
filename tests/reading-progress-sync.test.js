const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, messages, messageCalls } = require("./helpers/load-plugin.js");
const PluginClass = require("../index.js");

const {
    computeReadingProgress,
    deriveReadStatusFromProgress,
    parseLastPageIndexSettings,
    ATTR_READ_STATUS,
    ATTR_READ_PROGRESS
} = PluginClass;

function pdfAttachment(key, data = {}) {
    return { key, data: { key, itemType: "attachment", contentType: "application/pdf", filename: `${key}.pdf`, ...data } };
}

function paperItem(key, attachments = []) {
    const item = remoteItem(key);
    item.attachments = attachments;
    return item;
}

function makeSyncPlugin(overrides = {}) {
    const saved = [];
    const requests = [];
    const plugin = makePlugin({
        readingState: {},
        readFilter: "all",
        selectedItems: new Set(),
        recoveryRequired: new Set(),
        saveData: async (name, data) => { saved.push({ name, data }); },
        request: async (path, payload) => { requests.push({ path, payload }); return {}; }
    });
    plugin.settings = plugin.normalizeSettings({});
    plugin.library = { serverID: "server", collections: [], items: [], importedAt: 0 };
    plugin.bindings = {};
    plugin.saved = saved;
    plugin.requests = requests;
    Object.assign(plugin, overrides);
    return plugin;
}

function bind(plugin, itemKey, parentDocId = "doc1", noteDocId = "note1") {
    plugin.bindings[`server:${itemKey}`] = { itemKey, serverID: "server", parentDocId, noteDocId };
}

function stubProgress(plugin, settingsMap, totals) {
    plugin.zoteroRequest = async (url) => {
        if (url === "/users/0/settings") return { data: settingsMap };
        const match = /^\/users\/0\/items\/([^/]+)\/fulltext$/.exec(url);
        if (match) {
            const totalPages = totals[match[1]];
            return { data: totalPages === undefined ? {} : { totalPages, indexedPages: totalPages } };
        }
        return { data: "" };
    };
}

test("computeReadingProgress converts a 0-based page index to a clamped rounded percent", () => {
    assert.equal(computeReadingProgress(785, 797), 99);
    assert.equal(computeReadingProgress(32, 378), 9);
    assert.equal(computeReadingProgress(2, 15), 20);
    assert.equal(computeReadingProgress(0, 310), 0);
    assert.equal(computeReadingProgress(0, 1), 100);
    assert.equal(computeReadingProgress(999, 10), 100);
    for (const [index, total] of [[-1, 10], [0, 0], [0, -5], [1.5, 10], [1, 2.5], [null, 10], [undefined, 10], ["x", 10]]) {
        assert.equal(computeReadingProgress(index, total), null, `${index}/${total}`);
    }
});

test("deriveReadStatusFromProgress uses 0 unread, configurable reading and done thresholds", () => {
    const defaults = { readingStartPercent: 1, readingDonePercent: 95 };
    assert.equal(deriveReadStatusFromProgress(0, defaults), "unread");
    assert.equal(deriveReadStatusFromProgress(1, defaults), "reading");
    assert.equal(deriveReadStatusFromProgress(94, defaults), "reading");
    assert.equal(deriveReadStatusFromProgress(95, defaults), "read");
    assert.equal(deriveReadStatusFromProgress(100, defaults), "read");
    const custom = { readingStartPercent: 10, readingDonePercent: 90 };
    assert.equal(deriveReadStatusFromProgress(9, custom), "unread");
    assert.equal(deriveReadStatusFromProgress(10, custom), "reading");
    assert.equal(deriveReadStatusFromProgress(89, custom), "reading");
    assert.equal(deriveReadStatusFromProgress(90, custom), "read");
    assert.equal(deriveReadStatusFromProgress(null, defaults), "");
});

test("parseLastPageIndexSettings keeps only numeric lastPageIndex PDF entries", () => {
    const map = parseLastPageIndexSettings({
        lastPageIndex_u_PDF001: { value: 12, version: 3 },
        lastPageIndex_u_PDF002: { value: "7", version: 1 },
        lastPageIndex_u_EPUB01: { value: "epubcfi(/6/4!/4/2)", version: 1 },
        lastPageIndex_g_GRP001: { value: 4, version: 1 },
        lastPageIndex_u_BAD001: { value: -2, version: 1 },
        unrelated: { value: 99 }
    });
    assert.deepEqual([...map.entries()], [["PDF001", 12], ["PDF002", 7], ["GRP001", 4]]);
    assert.equal(parseLastPageIndexSettings('{"lastPageIndex_u_A": {"value": 3}}').get("A"), 3);
    assert.equal(parseLastPageIndexSettings({ data: { lastPageIndex_u_B: { value: 5 } } }).get("B"), 5);
    assert.equal(parseLastPageIndexSettings("not json").size, 0);
    assert.equal(parseLastPageIndexSettings(null).size, 0);
});

test("settings defaults enable auto-sync with 1% / 95% thresholds and clamp invalid values", () => {
    const plugin = makePlugin();
    const defaults = plugin.normalizeSettings({});
    assert.equal(defaults.readingSyncEnabled, true);
    assert.equal(defaults.readingStartPercent, 1);
    assert.equal(defaults.readingDonePercent, 95);
    const custom = plugin.normalizeSettings({ readingSyncEnabled: false, readingStartPercent: 90, readingDonePercent: 50 });
    assert.equal(custom.readingSyncEnabled, false);
    assert.equal(custom.readingDonePercent, 50);
    assert.equal(custom.readingStartPercent, 50, "start threshold must not exceed done threshold");
    assert.equal(plugin.normalizeSettings({ readingStartPercent: "abc" }).readingStartPercent, 1);
});

test("syncReadingProgress updates status, percent, cache and paper document attributes", async () => {
    const plugin = makeSyncPlugin();
    const item = paperItem("PAPER1", [pdfAttachment("PDF1", { lastRead: 100 })]);
    plugin.library.items = [item];
    bind(plugin, "PAPER1");
    stubProgress(plugin, { lastPageIndex_u_PDF1: { value: 32 } }, { PDF1: 100 });

    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.status, "updated");
    assert.equal(result.progress, 33);
    assert.equal(result.attachmentKey, "PDF1");
    assert.equal(result.lastPageIndex, 32);
    assert.equal(result.totalPages, 100);

    const state = plugin.readStateFor("PAPER1");
    assert.equal(state.status, "reading");
    assert.equal(state.progress, 33);
    assert.equal(plugin.saved.length, 1);
    assert.equal(plugin.saved[0].name, "reading-state.json");
    assert.deepEqual(plugin.requests[0], {
        path: "/api/attr/setBlockAttrs",
        payload: { id: "doc1", attrs: { [ATTR_READ_STATUS]: "reading", [ATTR_READ_PROGRESS]: "33" } }
    });
    // 进度更新后还会同步重写受管首页区（阅读状态/进度两行与「更新于」时间戳）。
    assert.ok(plugin.requests.some((entry) => entry.path === "/api/block/updateBlock" && entry.payload?.id === "doc1"));
    assert.equal(plugin.requests.some((entry) => entry.payload?.id === "note1"), false, "note page must never be written");
});

test("syncReadingProgress marks 0% unread and >= done threshold read", async () => {
    const plugin = makeSyncPlugin();
    const unreadItem = paperItem("UNREAD", [pdfAttachment("PDFU")]);
    const readItem = paperItem("READ", [pdfAttachment("PDFR")]);
    plugin.library.items = [unreadItem, readItem];
    bind(plugin, "UNREAD", "docU");
    bind(plugin, "READ", "docR");
    stubProgress(plugin, { lastPageIndex_u_PDFU: { value: 0 }, lastPageIndex_u_PDFR: { value: 94 } }, { PDFU: 500, PDFR: 100 });

    await plugin.syncReadingProgress("UNREAD");
    assert.equal(plugin.readStateFor("UNREAD").status, "unread");
    assert.equal(plugin.readStateFor("UNREAD").progress, 0);
    await plugin.syncReadingProgress("READ");
    assert.equal(plugin.readStateFor("READ").status, "read");
    assert.equal(plugin.readStateFor("READ").progress, 95);
});

test("syncReadingProgress respects custom thresholds", async () => {
    const plugin = makeSyncPlugin();
    plugin.settings = plugin.normalizeSettings({ readingStartPercent: 20, readingDonePercent: 80 });
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1")])];
    bind(plugin, "PAPER1");
    stubProgress(plugin, { lastPageIndex_u_PDF1: { value: 9 } }, { PDF1: 100 }); // 10%
    await plugin.syncReadingProgress("PAPER1");
    assert.equal(plugin.readStateFor("PAPER1").status, "unread");
    assert.equal(plugin.readStateFor("PAPER1").progress, 10);
});

test("syncReadingProgress picks the PDF attachment with the newest lastRead", async () => {
    const plugin = makeSyncPlugin();
    const item = paperItem("PAPER1", [
        pdfAttachment("PDFOLD", { lastRead: 100 }),
        pdfAttachment("PDFNEW", { lastRead: 250 })
    ]);
    plugin.library.items = [item];
    bind(plugin, "PAPER1");
    stubProgress(plugin, { lastPageIndex_u_PDFOLD: { value: 10 }, lastPageIndex_u_PDFNEW: { value: 94 } }, { PDFOLD: 100, PDFNEW: 100 });

    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.attachmentKey, "PDFNEW");
    assert.equal(result.progress, 95);
    assert.equal(plugin.readStateFor("PAPER1").status, "read");
});

test("syncReadingProgress ignores non-PDF attachments even when a numeric setting exists", async () => {
    const plugin = makeSyncPlugin();
    const epub = { key: "EPUB1", data: { key: "EPUB1", itemType: "attachment", contentType: "application/epub+zip", filename: "book.epub" } };
    plugin.library.items = [paperItem("PAPER1", [epub])];
    bind(plugin, "PAPER1");
    stubProgress(plugin, { lastPageIndex_u_EPUB1: { value: 40 } }, { EPUB1: 100 });
    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.status, "unavailable");
    assert.equal(plugin.readStateFor("PAPER1").status, "");
});

test("syncReadingProgress keeps existing state when Zotero has no reliable progress", async () => {
    const plugin = makeSyncPlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 50, updatedAt: 5 } } });
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1")])];
    bind(plugin, "PAPER1");

    // settings 空：无可信页码
    stubProgress(plugin, {}, { PDF1: 100 });
    let result = await plugin.syncReadingProgress("PAPER1", { force: true });
    assert.equal(result.status, "unavailable");
    assert.deepEqual(plugin.readStateFor("PAPER1"), { status: "reading", progress: 50, updatedAt: 5 });

    // 有页码但没有 totalPages：无可靠进度
    plugin.lastPageIndexCache = null;
    stubProgress(plugin, { lastPageIndex_u_PDF1: { value: 12 } }, {});
    result = await plugin.syncReadingProgress("PAPER1", { force: true });
    assert.equal(result.status, "unavailable");
    assert.equal(plugin.readStateFor("PAPER1").progress, 50);

    // Zotero 不可达：保持原值，不报错不刷提示
    plugin.lastPageIndexCache = null;
    plugin.zoteroRequest = async () => { throw new Error("Failed to fetch"); };
    messages.length = 0;
    messageCalls.length = 0;
    result = await plugin.syncReadingProgress("PAPER1", { force: true });
    assert.equal(result.status, "unavailable");
    assert.equal(plugin.readStateFor("PAPER1").progress, 50);
    assert.equal(plugin.saved.length, 0);
    assert.equal(plugin.requests.length, 0);
    assert.equal(messageCalls.length, 0);
});

test("auto-sync overwrites a manual state when Zotero reports valid progress", async () => {
    const plugin = makeSyncPlugin({ readingState: { "server:PAPER1": { status: "shelved", progress: 80, updatedAt: 9 } } });
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1")])];
    bind(plugin, "PAPER1");
    stubProgress(plugin, { lastPageIndex_u_PDF1: { value: 4 } }, { PDF1: 100 });
    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.status, "updated");
    assert.equal(plugin.readStateFor("PAPER1").status, "reading");
    assert.equal(plugin.readStateFor("PAPER1").progress, 5);
});

test("syncReadingProgress is silent and makes no requests when auto-sync is disabled", async () => {
    const plugin = makeSyncPlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 20, updatedAt: 1 } } });
    plugin.settings = plugin.normalizeSettings({ readingSyncEnabled: false });
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1")])];
    bind(plugin, "PAPER1");
    let called = 0;
    plugin.zoteroRequest = async () => { called += 1; return { data: {} }; };
    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.status, "disabled");
    assert.equal(called, 0);
    assert.equal(plugin.readStateFor("PAPER1").progress, 20);
});

test("syncReadingProgress throttles repeated syncs and caches fulltext page counts", async () => {
    const plugin = makeSyncPlugin();
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1")])];
    bind(plugin, "PAPER1");
    const calls = [];
    plugin.zoteroRequest = async (url) => {
        calls.push(url);
        if (url === "/users/0/settings") return { data: { lastPageIndex_u_PDF1: { value: 20 } } };
        if (url.endsWith("/fulltext")) return { data: { totalPages: 100 } };
        return { data: "" };
    };
    await plugin.syncReadingProgress("PAPER1");
    const throttled = await plugin.syncReadingProgress("PAPER1");
    assert.equal(throttled.status, "throttled");
    assert.equal(calls.filter((url) => url.endsWith("/fulltext")).length, 1);
    plugin.lastPageIndexCache = null;
    plugin.zoteroRequest = async (url) => {
        calls.push(url);
        if (url === "/users/0/settings") return { data: { lastPageIndex_u_PDF1: { value: 90 } } };
        if (url.endsWith("/fulltext")) return { data: { totalPages: 100 } };
        return { data: "" };
    };
    const forced = await plugin.syncReadingProgress("PAPER1", { force: true });
    assert.equal(forced.status, "updated");
    assert.equal(forced.progress, 91);
    assert.equal(calls.filter((url) => url.endsWith("/fulltext")).length, 1, "page count remains cached across syncs");
});

test("syncReadingProgressForLibrary updates only items with reliable progress and is throttled", async () => {
    const plugin = makeSyncPlugin();
    plugin.library.items = [
        paperItem("PAPER1", [pdfAttachment("PDF1")]),
        paperItem("PAPER2", [pdfAttachment("PDF2")]),
        paperItem("PAPER3", [pdfAttachment("PDF3")])
    ];
    bind(plugin, "PAPER1", "doc1");
    bind(plugin, "PAPER2", "doc2");
    bind(plugin, "PAPER3", "doc3");
    stubProgress(plugin, {
        lastPageIndex_u_PDF1: { value: 49 },
        lastPageIndex_u_PDF2: { value: 2 }
    }, { PDF1: 100, PDF2: 100 });
    const result = await plugin.syncReadingProgressForLibrary({ force: true });
    assert.equal(result.status, "updated");
    assert.equal(result.updated, 2);
    assert.equal(plugin.readStateFor("PAPER1").status, "reading");
    assert.equal(plugin.readStateFor("PAPER1").progress, 50);
    assert.equal(plugin.readStateFor("PAPER2").status, "reading");
    assert.equal(plugin.readStateFor("PAPER2").progress, 3);
    assert.equal(plugin.readStateFor("PAPER3").progress, null);
    const again = await plugin.syncReadingProgressForLibrary();
    assert.equal(again.status, "throttled");
});

test("homepage metadata and template placeholders show reading status and percent", async () => {
    const plugin = makeSyncPlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 33, updatedAt: 1 } } });
    plugin.library.items = [paperItem("PAPER1", [])];
    plugin.zoteroRequest = async () => ({ data: "" });
    const markdown = await plugin.homepageMarkdown(paperItem("PAPER1", []), "note1");
    assert.match(markdown, /> - \*\*阅读状态：\*\*  在读/);
    assert.match(markdown, /> - \*\*阅读进度：\*\*  33%/);

    plugin.settings.homeTemplate = "{{readStatus}}|{{readStatusText}}|{{readProgress}}|{{readProgressText}}|{{readSummary}}";
    const custom = await plugin.homepageMarkdown(paperItem("PAPER1", []), "note1");
    assert.equal(custom.trim(), "reading|在读|33|33%|在读 · 33%");
});

test("homepage shows unset reading state without fabricating a percent", async () => {
    const plugin = makeSyncPlugin();
    plugin.library.items = [paperItem("PAPER1", [])];
    plugin.zoteroRequest = async () => ({ data: "" });
    const markdown = await plugin.homepageMarkdown(paperItem("PAPER1", []), "note1");
    assert.match(markdown, /> - \*\*阅读状态：\*\*  未设置/);
    assert.match(markdown, /> - \*\*阅读进度：\*\*  未设置/);
});

test("refreshHomepage syncs progress before rewriting the managed homepage block", async () => {
    const plugin = makeSyncPlugin();
    const item = paperItem("PAPER1", [pdfAttachment("PDF1", { lastRead: 10 })]);
    plugin.library.items = [item];
    bind(plugin, "PAPER1", "homeDoc", "noteDoc");
    const updates = [];
    plugin.zoteroRequest = async (url) => {
        if (url === "/users/0/items/PAPER1") return { data: remoteItem("PAPER1") };
        if (url === "/users/0/items/PAPER1/children") return { data: [pdfAttachment("PDF1")] };
        if (url === "/users/0/settings") return { data: { lastPageIndex_u_PDF1: { value: 49 } } };
        if (url.endsWith("/fulltext")) return { data: { totalPages: 100 } };
        return { data: "" };
    };
    plugin.request = async (url, data) => {
        if (url === "/api/query/sql") return [{ block_id: "homeBlock1" }];
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        return null;
    };
    const result = await plugin.refreshHomepage(item, { fresh: true, notify: false });
    assert.equal(result.status, "refreshed");
    assert.equal(plugin.readStateFor("PAPER1").progress, 50);
    assert.equal(updates.length, 1);
    assert.match(updates[0].data, /> - \*\*阅读状态：\*\*  在读/);
    assert.match(updates[0].data, /> - \*\*阅读进度：\*\*  50%/);
});

test("opening a note document syncs progress onto the paper page only", async () => {
    const plugin = makeSyncPlugin();
    plugin.library.items = [paperItem("PAPER1", [pdfAttachment("PDF1", { lastRead: 5 })])];
    bind(plugin, "PAPER1", "homeDoc", "noteDoc");
    stubProgress(plugin, { lastPageIndex_u_PDF1: { value: 19 } }, { PDF1: 100 });
    const result = await plugin.handleHomepageOpened("noteDoc");
    assert.equal(result.status, "updated");
    assert.equal(plugin.readStateFor("PAPER1").progress, 20);
    const touchedIds = plugin.requests
        .filter((entry) => ["/api/attr/setBlockAttrs", "/api/block/updateBlock"].includes(entry.path))
        .map((entry) => entry.payload?.id);
    assert.ok(touchedIds.length > 0);
    assert.ok(touchedIds.every((id) => id === "homeDoc"), "only the paper page/homepage is touched");
    assert.equal(touchedIds.includes("noteDoc"), false);
    assert.ok(plugin.requests.some((entry) => entry.path === "/api/block/updateBlock" && entry.payload?.id === "homeDoc"), "homepage managed block is refreshed");
});
