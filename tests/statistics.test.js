const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, PluginClass } = require("./helpers/load-plugin.js");

const {
    ACTIVITY_TYPES,
    ACTIVITY_WINDOW_DAYS,
    normalizeActivityLog,
    pruneActivityLog,
    summarizeActivity,
    summarizeReadStatus,
    countCitationKeys,
    csvCell,
    buildStatisticsCsv,
    statisticsExportPath,
    isPdfAttachment,
    pdfParentsFromItemObjects,
    attachmentCountFromItemObjects,
    cacheToLibrary,
    totalResultsHeader
} = PluginClass;

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

function makeStatsPlugin(overrides = {}) {
    const saved = [];
    const plugin = makePlugin({
        readingState: {},
        activityLog: [],
        recoveryRequired: new Set(),
        settings: { notebook: "nb", rootName: "Zotero", authorLimit: 0 },
        saveData: async (name, data) => { saved.push({ name, data }); },
        request: async () => [],
        fetchAll: async () => [],
        zoteroPage: async () => ({ data: [], response: { headers: new Headers() } })
    });
    Object.assign(plugin, overrides);
    plugin.saved = saved;
    return plugin;
}

test("normalizeActivityLog keeps valid entries", () => {
    const log = normalizeActivityLog([{ type: "note-created", at: 10 }, { type: "translation", at: 20 }]);
    assert.deepEqual(log, [{ type: "note-created", at: 10 }, { type: "translation", at: 20 }]);
});

test("normalizeActivityLog drops invalid entries and non-arrays", () => {
    assert.deepEqual(normalizeActivityLog(null), []);
    assert.deepEqual(normalizeActivityLog("x"), []);
    assert.deepEqual(normalizeActivityLog([{ type: "nope", at: 1 }, { type: "note-created", at: "x" }, null, 5]), []);
});

test("pruneActivityLog drops entries older than the retention window and keeps the boundary", () => {
    const entries = [
        { type: "note-created", at: NOW - 91 * DAY },
        { type: "note-created", at: NOW - 90 * DAY },
        { type: "note-synced", at: NOW }
    ];
    const pruned = pruneActivityLog(entries, NOW);
    assert.deepEqual(pruned.map((entry) => entry.at), [NOW - 90 * DAY, NOW]);
});

test("summarizeActivity counts every type inside the window", () => {
    const entries = ACTIVITY_TYPES.map((type) => ({ type, at: NOW - DAY }));
    const summary = summarizeActivity(entries, NOW);
    assert.equal(summary.windowDays, ACTIVITY_WINDOW_DAYS);
    assert.equal(summary.total, ACTIVITY_TYPES.length);
    for (const type of ACTIVITY_TYPES) assert.equal(summary.counts[type], 1);
});

test("summarizeActivity excludes entries outside the window and in the future", () => {
    const entries = [
        { type: "note-created", at: NOW - (ACTIVITY_WINDOW_DAYS + 1) * DAY },
        { type: "note-created", at: NOW - ACTIVITY_WINDOW_DAYS * DAY },
        { type: "note-created", at: NOW + DAY }
    ];
    const summary = summarizeActivity(entries, NOW);
    assert.equal(summary.counts["note-created"], 1);
    assert.equal(summary.total, 1);
});

test("summarizeActivity ignores unknown types", () => {
    const summary = summarizeActivity([{ type: "unknown", at: NOW }, { type: "translation", at: NOW }], NOW);
    assert.equal(summary.total, 1);
    assert.equal(summary.counts.translation, 1);
});

test("summarizeReadStatus counts each bucket and the total", () => {
    const items = ["A", "B", "C", "D", "E"].map((key) => remoteItem(key));
    const states = { A: "unread", B: "reading", C: "read", D: "shelved" };
    const summary = summarizeReadStatus(items, (key) => states[key] || "");
    assert.deepEqual(summary, { unread: 1, reading: 1, read: 1, shelved: 1, unset: 1, total: 5 });
});

test("summarizeReadStatus treats unknown statuses as unset and handles empty input", () => {
    assert.deepEqual(summarizeReadStatus([], () => ""), { unread: 0, reading: 0, read: 0, shelved: 0, unset: 0, total: 0 });
    const summary = summarizeReadStatus([remoteItem("A")], () => "nonsense");
    assert.equal(summary.unset, 1);
});

test("countCitationKeys counts citation links per item key", () => {
    const counts = countCitationKeys([
        "[1](zotero://select/library/items/AAAA1111?f=numeric&zkeys=AAAA1111)",
        "[2](zotero://select/library/items/BBBB2222) and [3](zotero://select/library/items/AAAA1111)"
    ]);
    assert.deepEqual(counts, { AAAA1111: 2, BBBB2222: 1 });
});

test("countCitationKeys ignores other zotero links and plain text", () => {
    const counts = countCitationKeys([
        "[pdf](zotero://open-pdf/library/items/CCCC3333?page=2)",
        "no links here",
        null
    ]);
    assert.deepEqual(counts, {});
});

test("csvCell escapes quotes, commas and newlines", () => {
    assert.equal(csvCell("plain"), "plain");
    assert.equal(csvCell(42), "42");
    assert.equal(csvCell(null), "");
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell("a,b"), '"a,b"');
    assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
});

test("buildStatisticsCsv emits a header and one line per row", () => {
    const csv = buildStatisticsCsv([["总量", "文库条目", 375], ["引用热度", "Paper, A (KEY1)", 2]]);
    assert.equal(csv, "分类,指标,数值\n总量,文库条目,375\n引用热度,\"Paper, A (KEY1)\",2\n");
    assert.equal(buildStatisticsCsv(null), "分类,指标,数值\n");
});

test("statisticsExportPath points into the plugin exports folder with a timestamp", () => {
    const path = statisticsExportPath(Date.UTC(2026, 11, 7, 12, 30, 15));
    assert.match(path, /^\/data\/storage\/petal\/siyuan-plugin-zotero-notes\/exports\/reading-stats-2026-12-07T12-30-15-\d{3}Z\.csv$/);
});

test("recordActivity appends, prunes and persists", async () => {
    const plugin = makeStatsPlugin();
    assert.equal(await plugin.recordActivity("note-created", NOW), true);
    assert.equal(await plugin.recordActivity("translation", NOW), true);
    assert.deepEqual(plugin.activityLog.map((entry) => entry.type), ["note-created", "translation"]);
    assert.equal(plugin.saved.length, 2);
    assert.equal(plugin.saved[0].name, "activity-log.json");
    assert.equal(plugin.saved[0].data.length, 1);
    assert.equal(plugin.saved[1].data.length, 2);
});

test("recordActivity ignores unknown types and never throws when saving fails", async () => {
    const plugin = makeStatsPlugin({ saveData: async () => { throw new Error("disk full"); } });
    assert.equal(await plugin.recordActivity("nope", NOW), false);
    assert.equal(plugin.activityLog.length, 0);
    assert.equal(await plugin.recordActivity("note-synced", NOW), true);
    assert.equal(plugin.activityLog.length, 1);
});

test("collectStatistics aggregates totals, status, activity and citation heat", async () => {
    const plugin = makeStatsPlugin({
        library: { serverID: "server", collections: [], items: [remoteItem("AAAA1111"), remoteItem("BBBB2222")], importedAt: 1 },
        bindings: { "server:AAAA1111": { itemKey: "AAAA1111", serverID: "server", parentDocId: "doc1", noteDocId: "note1" } },
        readingState: { "server:AAAA1111": { status: "reading", progress: 40, updatedAt: 1 } },
        activityLog: [{ type: "note-created", at: Date.now() }],
        request: async (path, payload) => {
            if (path !== "/api/query/sql") return [];
            if (payload.stmt.includes("hpath")) return [{ hpath: "/Zotero/Paper A" }, { hpath: "/Zotero/Paper A/Note" }, { hpath: "/Zotero/Paper B" }];
            return [{ markdown: "[1](zotero://select/library/items/AAAA1111)" }, { markdown: "[2](zotero://select/library/items/AAAA1111)" }];
        },
        fetchAllParallel: async (path) => {
            if (path.includes("itemType=attachment")) {
                return [
                    { key: "ATT1", data: { contentType: "application/pdf", linkMode: "imported_file", parentItem: "AAAA1111" } },
                    { key: "ATT2", data: { contentType: "application/pdf", linkMode: "imported_url", parentItem: "BBBB2222" } },
                    { key: "ATT3", data: { contentType: "text/html", linkMode: "imported_file", parentItem: "BBBB2222" } }
                ];
            }
            return [];
        },
        zoteroPage: async () => ({ data: [{ key: "ANN1" }], response: { headers: new Headers({ "Total-Results": "2" }) } })
    });
    const stats = await plugin.collectStatistics();
    assert.equal(stats.totals.items, 2);
    assert.equal(stats.totals.boundPapers, 1);
    assert.equal(stats.totals.paperDocs, 2);
    assert.equal(stats.totals.pdfItems, 1);
    assert.equal(stats.totals.annotations, 2);
    assert.equal(stats.totals.citedItems, 1);
    assert.equal(stats.totals.citationLinks, 2);
    assert.deepEqual(stats.status, { unread: 0, reading: 1, read: 0, shelved: 0, unset: 1, total: 2 });
    assert.equal(stats.activity.counts["note-created"], 1);
    assert.deepEqual(stats.citations, [{ key: "AAAA1111", count: 2, title: "Paper" }]);
});

test("collectStatistics ignores select links that do not point at a library item", async () => {
    const plugin = makeStatsPlugin({
        library: { serverID: "server", collections: [], items: [remoteItem("AAAA1111")], importedAt: 1 },
        request: async (path, payload) => {
            if (path !== "/api/query/sql") return [];
            if (payload.stmt.includes("hpath")) return [];
            return [
                { markdown: "[1](zotero://select/library/items/AAAA1111)" },
                { markdown: "[选中](zotero://select/library/items/ATTACH01)" },
                { markdown: "[2](zotero://select/library/items/ZZZZ9999)" }
            ];
        }
    });
    const stats = await plugin.collectStatistics();
    assert.deepEqual(stats.citations, [{ key: "AAAA1111", count: 1, title: "Paper" }]);
    assert.equal(stats.totals.citedItems, 1);
    assert.equal(stats.totals.citationLinks, 1);
});

test("zoteroCount reads the total from the response header", async () => {
    const plugin = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }], response: { headers: new Headers({ "Total-Results": "49" }) } }) });
    assert.equal(await plugin.zoteroCount("/users/0/items?itemType=annotation"), 49);
});

test("zoteroCount falls back to the page length when the header is missing", async () => {
    const plugin = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }, { key: "B" }], response: { headers: new Headers() } }) });
    assert.equal(await plugin.zoteroCount("/users/0/items"), 2);
});

test("fetchAllParallel fetches the remaining pages in one parallel batch", async () => {
    const calls = [];
    const plugin = makeStatsPlugin({
        zoteroPage: async (path) => {
            calls.push(path);
            const start = Number(/start=(\d+)/.exec(path)[1]);
            const rows = start === 0 ? [{ key: "A" }, { key: "B" }] : [{ key: `P${start}` }];
            return { data: rows, response: { headers: new Headers({ "Total-Results": "6" }) } };
        }
    });
    const rows = await plugin.fetchAllParallel("/users/0/items", { pageSize: 2 });
    assert.deepEqual(rows.map((row) => row.key), ["A", "B", "P2", "P4"]);
    assert.equal(calls.length, 3);
});

test("fetchAllParallel returns the first page when everything fits", async () => {
    const plugin = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }], response: { headers: new Headers({ "Total-Results": "1" }) } }) });
    assert.deepEqual(await plugin.fetchAllParallel("/users/0/items", { pageSize: 2 }), [{ key: "A" }]);
});

test("pdfAttachmentParents caches within the TTL and refetches after it", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        fetchAllParallel: async () => {
            calls += 1;
            return [
                { key: "ATT1", data: { contentType: "application/pdf", linkMode: "imported_file", parentItem: "AAAA1111" } },
                { key: "ATT2", data: { contentType: "application/pdf", linkMode: "imported_url", parentItem: "BBBB2222" } }
            ];
        }
    });
    const first = await plugin.pdfAttachmentParents();
    assert.deepEqual([...first], ["AAAA1111"]);
    await plugin.pdfAttachmentParents();
    assert.equal(calls, 1);
    await plugin.pdfAttachmentParents({ force: true });
    assert.equal(calls, 2);
    await plugin.pdfAttachmentParents({ ttl: -1 });
    assert.equal(calls, 3);
});

test("statisticsRows covers totals, status, activity and citation rows", () => {
    const plugin = makeStatsPlugin();
    const rows = plugin.statisticsRows({
        totals: { items: 5, boundPapers: 2, paperDocs: 2, pdfItems: 3, annotations: 4, citedItems: 1, citationLinks: 6 },
        status: { unread: 1, reading: 2, read: 1, shelved: 0, unset: 1, total: 5 },
        activity: { windowDays: 30, counts: { "note-created": 2, "note-synced": 1, "annotations-imported": 0, translation: 3 } },
        citations: [{ key: "AAAA1111", count: 6, title: "Paper", known: true }]
    });
    const flat = rows.map((row) => row.join("|"));
    assert.ok(flat.some((row) => row.endsWith("|5")));
    assert.ok(flat.some((row) => row.includes("AAAA1111") && row.endsWith("|6")));
    assert.equal(rows.filter((row) => row[0] === "状态分布").length, 5);
    assert.equal(rows.filter((row) => row[0].startsWith("近期行为")).length, 4);
});

function attachment(key, data = {}) {
    return { key, version: 1, data: { key, itemType: "attachment", ...data } };
}

test("isPdfAttachment only accepts local PDF attachments", () => {
    assert.equal(isPdfAttachment({ contentType: "application/pdf", linkMode: "imported_file" }), true);
    assert.equal(isPdfAttachment({ contentType: "application/pdf", linkMode: "linked_file" }), true);
    assert.equal(isPdfAttachment({ contentType: "application/pdf", linkMode: "imported_url" }), false);
    assert.equal(isPdfAttachment({ contentType: "text/html", linkMode: "imported_file" }), false);
    assert.equal(isPdfAttachment({ contentType: "application/pdf" }), false);
    assert.equal(isPdfAttachment(null), false);
    assert.equal(isPdfAttachment("pdf"), false);
});

test("pdfParentsFromItemObjects collects parents of local PDF attachments", () => {
    const parents = pdfParentsFromItemObjects({
        ITEM1: remoteItem("ITEM1"),
        ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" }),
        ATT2: attachment("ATT2", { contentType: "application/pdf", linkMode: "linked_file", parentItem: "ITEM1" }),
        ATT3: attachment("ATT3", { contentType: "application/pdf", linkMode: "imported_url", parentItem: "ITEM2" }),
        ATT4: attachment("ATT4", { contentType: "text/html", linkMode: "imported_file", parentItem: "ITEM2" }),
        ATT5: attachment("ATT5", { contentType: "application/pdf", linkMode: "imported_file" }),
        ANN1: { key: "ANN1", data: { key: "ANN1", itemType: "annotation", parentItem: "ATT1" } }
    });
    assert.deepEqual([...parents].sort(), ["ITEM1"]);
});

test("pdfParentsFromItemObjects returns null when the cache cannot answer", () => {
    assert.equal(pdfParentsFromItemObjects(null), null);
    assert.equal(pdfParentsFromItemObjects("x"), null);
    assert.equal(pdfParentsFromItemObjects([attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" })]), null);
    assert.equal(pdfParentsFromItemObjects({}), null);
    assert.equal(pdfParentsFromItemObjects({ ITEM1: remoteItem("ITEM1") }), null);
});

test("legacy cache shape yields the same PDF parents as the object cache", () => {
    const itemObjects = {
        AAAA1111: remoteItem("AAAA1111"),
        ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "AAAA1111" }),
        ATT2: attachment("ATT2", { contentType: "application/pdf", linkMode: "imported_url", parentItem: "AAAA1111" })
    };
    const modern = cacheToLibrary({ serverID: "server", itemObjects, collectionObjects: {}, importedAt: 1 });
    assert.deepEqual([...pdfParentsFromItemObjects(modern.itemObjects)], ["AAAA1111"]);
    const legacy = cacheToLibrary({
        serverID: "server",
        collections: [],
        items: [{ ...remoteItem("AAAA1111"), attachments: [itemObjects.ATT1, itemObjects.ATT2] }]
    });
    assert.deepEqual([...pdfParentsFromItemObjects(legacy.itemObjects)], ["AAAA1111"]);
    // 旧缓存里一个附件都没带时必须回落，不能把「缓存不全」当成「零附件」。
    const empty = cacheToLibrary({ serverID: "server", collections: [], items: [remoteItem("AAAA1111")] });
    assert.equal(pdfParentsFromItemObjects(empty.itemObjects), null);
});

test("pdfAttachmentParents answers from the library cache without paging attachments", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 1,
            itemObjects: {
                ITEM1: remoteItem("ITEM1"),
                ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" })
            }
        },
        // 只做一次「附件总数」对账（1 条），不拉任何附件页。
        zoteroPage: async () => ({ data: [], response: { headers: new Headers({ "Total-Results": "1" }) } }),
        fetchAllParallel: async () => { calls += 1; return []; }
    });
    assert.deepEqual([...(await plugin.pdfAttachmentParents())], ["ITEM1"]);
    assert.deepEqual([...(await plugin.pdfAttachmentParents({ force: true }))], ["ITEM1"]);
    assert.equal(calls, 0);
});

test("attachmentCountFromItemObjects counts attachment records only", () => {
    assert.equal(attachmentCountFromItemObjects({
        ITEM1: remoteItem("ITEM1"),
        ATT1: attachment("ATT1"),
        ATT2: attachment("ATT2"),
        ANN1: { key: "ANN1", data: { key: "ANN1", itemType: "annotation" } }
    }), 2);
    assert.equal(attachmentCountFromItemObjects({}), 0);
    assert.equal(attachmentCountFromItemObjects(null), null);
    assert.equal(attachmentCountFromItemObjects([attachment("ATT1")]), null);
});

test("totalResultsHeader never throws and reports unknown when headers are missing", () => {
    assert.equal(totalResultsHeader({ headers: new Headers({ "Total-Results": "49" }) }), "49");
    assert.equal(totalResultsHeader({ headers: new Headers() }), null);
    assert.equal(totalResultsHeader({}), null);
    assert.equal(totalResultsHeader(undefined), null);
    assert.equal(totalResultsHeader(null), null);
    assert.equal(totalResultsHeader({ headers: {} }), null);
    assert.equal(totalResultsHeader({ headers: { get: () => 49 } }), null);
});

test("zoteroTotal treats a response without headers as unknown instead of throwing", async () => {
    const plugin = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }, { key: "B" }] }) });
    const result = await plugin.zoteroTotal("/users/0/items");
    assert.equal(result.known, false);
    assert.equal(result.pageLength, 2);
    assert.equal(await plugin.zoteroCount("/users/0/items"), 2);
});

test("fetchAll stops on a short page when the response has no headers", async () => {
    const calls = [];
    const plugin = makeStatsPlugin({
        zoteroPage: async (path) => { calls.push(path); return { data: [{ key: "A" }], response: {} }; }
    });
    // 去掉测试脚手架给 fetchAll 打的桩，测真实实现。
    delete plugin.fetchAll;
    assert.deepEqual((await plugin.fetchAll("/users/0/items")).map((row) => row.key), ["A"]);
    assert.equal(calls.length, 1);
});

test("fetchAllParallel falls back to serial paging when the first response has no headers", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        zoteroPage: async () => { calls += 1; return { data: [{ key: "A" }], response: {} }; },
        fetchAll: async () => [{ key: "A" }]
    });
    assert.deepEqual((await plugin.fetchAllParallel("/users/0/items", { pageSize: 1 })).map((row) => row.key), ["A"]);
    assert.equal(calls, 1);
});

test("zoteroTotal reports whether the total header can be trusted", async () => {
    const withHeader = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }], response: { headers: new Headers({ "Total-Results": "49" }) } }) });
    assert.deepEqual(await withHeader.zoteroTotal("/users/0/items"), { total: 49, known: true, pageLength: 1 });
    const without = makeStatsPlugin({ zoteroPage: async () => ({ data: [{ key: "A" }, { key: "B" }], response: { headers: new Headers() } }) });
    const result = await without.zoteroTotal("/users/0/items");
    assert.equal(result.known, false);
    assert.equal(Number.isFinite(result.total), false);
});

test("pdfAttachmentParents falls back to Zotero when the cache only holds part of the attachments", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 1,
            itemObjects: {
                ITEM1: remoteItem("ITEM1"),
                ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" })
            }
        },
        // Zotero 说文库里有 3 个附件，缓存只记了 1 个：离线结果不可信，必须回落。
        zoteroPage: async () => ({ data: [], response: { headers: new Headers({ "Total-Results": "3" }) } }),
        fetchAllParallel: async () => {
            calls += 1;
            return [
                attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" }),
                attachment("ATT2", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM2" }),
                attachment("ATT3", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM3" })
            ];
        }
    });
    assert.deepEqual([...(await plugin.pdfAttachmentParents())].sort(), ["ITEM1", "ITEM2", "ITEM3"]);
    assert.equal(calls, 1);
});

test("pdfAttachmentParents falls back when the attachment total header is missing", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 1,
            itemObjects: {
                ITEM1: remoteItem("ITEM1"),
                ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" })
            }
        },
        zoteroPage: async () => ({ data: [], response: { headers: new Headers() } }),
        fetchAllParallel: async () => { calls += 1; return []; }
    });
    await plugin.pdfAttachmentParents();
    assert.equal(calls, 1);
});

test("pdfAttachmentParents falls back when Zotero cannot be reached for the count check", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 1,
            itemObjects: {
                ITEM1: remoteItem("ITEM1"),
                ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM1" })
            }
        },
        zoteroPage: async () => { throw new Error("Zotero unreachable"); },
        fetchAllParallel: async () => { calls += 1; return []; }
    });
    await plugin.pdfAttachmentParents();
    assert.equal(calls, 1);
});

test("refreshLibrary drops the attachment index after adopting the new library", async () => {
    const plugin = makeStatsPlugin({
        settings: { notebook: "nb", rootName: "Zotero", syncMode: "full" },
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 1,
            itemObjects: { ITEM1: remoteItem("ITEM1") }
        },
        zoteroPage: async () => ({ serverID: "server", data: [], response: { headers: new Headers() } }),
        fullLibrary: async () => ({
            serverID: "server",
            collections: [],
            items: [remoteItem("ITEM1")],
            importedAt: 2,
            collectionObjects: {},
            itemObjects: {
                ITEM1: remoteItem("ITEM1"),
                ATT2: attachment("ATT2", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM2" })
            }
        }),
        withBindingsLock: async (operation) => operation(),
        loadData: async () => ({}),
        flashStatus: () => {}
    });
    // 模拟「刷新进行中打开过统计面板」：缓存里留着按旧库算出的结果。
    plugin.attachmentIndex = { at: Date.now(), pdfParents: new Set(["STALE"]) };
    await plugin.refreshLibrary(false);
    assert.equal(plugin.attachmentIndex, null);
    const parents = await plugin.pdfAttachmentParents({ verify: false });
    assert.deepEqual([...parents], ["ITEM2"]);
});

test("pdfAttachmentParents falls back to Zotero when the cache holds no attachments", async () => {
    let calls = 0;
    const plugin = makeStatsPlugin({
        library: { serverID: "server", collections: [], items: [remoteItem("ITEM1")], importedAt: 1, itemObjects: { ITEM1: remoteItem("ITEM1") } },
        fetchAllParallel: async () => {
            calls += 1;
            return [attachment("ATT9", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "ITEM9" })];
        }
    });
    assert.deepEqual([...(await plugin.pdfAttachmentParents())], ["ITEM9"]);
    assert.equal(calls, 1);
});

test("collectStatistics reads PDF parents from the cache instead of paging attachments", async () => {
    const plugin = makeStatsPlugin({
        library: {
            serverID: "server",
            collections: [],
            items: [remoteItem("AAAA1111")],
            importedAt: 1,
            itemObjects: {
                AAAA1111: remoteItem("AAAA1111"),
                ATT1: attachment("ATT1", { contentType: "application/pdf", linkMode: "imported_file", parentItem: "AAAA1111" }),
                ATT2: attachment("ATT2", { contentType: "application/pdf", linkMode: "imported_url", parentItem: "AAAA1111" })
            }
        },
        request: async () => [],
        fetchAllParallel: async () => { throw new Error("Zotero must not be paged for attachments"); },
        zoteroPage: async (path) => ({
            data: [{ key: "ANN1" }],
            response: { headers: new Headers({ "Total-Results": path.includes("itemType=attachment") ? "2" : "7" }) }
        })
    });
    const stats = await plugin.collectStatistics();
    assert.equal(stats.totals.pdfItems, 1);
    assert.equal(stats.totals.annotations, 7);
});

test("exportStatisticsCsv writes the CSV through the file API and reports the path", async () => {
    const plugin = makeStatsPlugin();
    const calls = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        return { ok: true, json: async () => ({ code: 0 }) };
    };
    try {
        const result = await plugin.exportStatisticsCsv({
            totals: { items: 1 },
            status: { unread: 0, reading: 0, read: 0, shelved: 0, unset: 1, total: 1 },
            activity: { windowDays: 30, counts: {} },
            citations: []
        });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, "/api/file/putFile");
        assert.equal(calls[0].options.method, "POST");
        assert.equal(calls[0].options.body.get("path"), result.path);
        assert.match(result.path, /reading-stats-.*\.csv$/);
        assert.ok(result.rows > 0);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("exportStatisticsCsv surfaces file API failures", async () => {
    const plugin = makeStatsPlugin();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ code: -1, msg: "no permission" }) });
    try {
        await assert.rejects(() => plugin.exportStatisticsCsv({ totals: {}, status: {}, activity: { counts: {} }, citations: [] }), /no permission/);
    } finally {
        globalThis.fetch = previousFetch;
    }
});
