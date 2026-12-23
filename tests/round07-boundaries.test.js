const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, PluginClass } = require("./helpers/load-plugin.js");

const {
    normalizeReadingStateCache,
    readStateAttrs,
    normalizeReadProgress,
    summarizeActivity,
    buildStatisticsCsv,
    statisticsExportPath,
    sortAndLimitCandidates,
    normalizeManualRelations,
    buildSimilarityCandidates
} = PluginClass;

function makeBoundaryPlugin(overrides = {}) {
    const saved = [];
    const requests = [];
    const plugin = makePlugin({
        readingState: {},
        relatedManual: {},
        recoveryRequired: new Set(),
        settings: { notebook: "nb", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: false },
        saveData: async (name, data) => { saved.push({ name, data }); },
        request: async (path, payload) => { requests.push({ path, payload }); return {}; }
    });
    Object.assign(plugin, overrides);
    plugin.saved = saved;
    plugin.requests = requests;
    return plugin;
}

test("normalizeReadingStateCache rejects arrays instead of creating index keys", () => {
    assert.deepEqual(normalizeReadingStateCache([{ status: "read", progress: 100 }]), {});
    assert.deepEqual(normalizeReadingStateCache("nope"), {});
});

test("readStateAttrs keeps an explicit zero progress and clears unset values", () => {
    assert.deepEqual(readStateAttrs({ status: "reading", progress: 0 }), { "custom-zotero-read-status": "reading", "custom-zotero-read-progress": "0" });
    assert.deepEqual(readStateAttrs({ status: "", progress: null }), { "custom-zotero-read-status": "", "custom-zotero-read-progress": "" });
});

test("normalizeReadProgress handles signed zero and decimals at the edges", () => {
    assert.equal(normalizeReadProgress("-0"), 0);
    assert.equal(normalizeReadProgress(100.4), 100);
    assert.equal(normalizeReadProgress(0.4), 0);
    assert.equal(normalizeReadProgress("  55  "), 55);
});

test("setReadingState keeps an explicit zero progress instead of falling back to null", async () => {
    const plugin = makeBoundaryPlugin();
    plugin.library.items = [remoteItem("A")];
    await plugin.setReadingState("A", { status: "reading", progress: 0 });
    assert.equal(plugin.readStateFor("A").progress, 0);
    await plugin.setReadingState("A", { progress: 100 });
    assert.equal(plugin.readStateFor("A").progress, 100);
});

test("setReadingStateBatch applies duplicate keys once per occurrence", async () => {
    const plugin = makeBoundaryPlugin();
    plugin.library.items = [remoteItem("A")];
    const results = await plugin.setReadingStateBatch(["A", "A"], { status: "read" });
    assert.equal(results.length, 2);
    assert.equal(plugin.readStateFor("A").status, "read");
});

test("readStateFor normalizes a corrupted cache entry", () => {
    const plugin = makeBoundaryPlugin({ readingState: { "server:A": { status: 42, progress: "abc", updatedAt: "x" } } });
    assert.deepEqual(plugin.readStateFor("A"), { status: "", progress: null, updatedAt: 0 });
});

test("migrateReadingStateToDoc writes a progress-only cached state", async () => {
    const plugin = makeBoundaryPlugin({ readingState: { "server:A": { status: "", progress: 30, updatedAt: 1 } } });
    plugin.request = async (path, payload) => {
        plugin.requests.push({ path, payload });
        return {};
    };
    const result = await plugin.migrateReadingStateToDoc({ itemKey: "A", serverID: "server", parentDocId: "doc1" });
    assert.equal(result.status, "migrated");
    const write = plugin.requests.find((entry) => entry.path === "/api/attr/setBlockAttrs");
    assert.deepEqual(write.payload.attrs, { "custom-zotero-read-status": "", "custom-zotero-read-progress": "30" });
});

test("summarizeActivity counts an entry that lands exactly on now", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const summary = summarizeActivity([{ type: "translation", at: now }], now);
    assert.equal(summary.counts.translation, 1);
});

test("buildStatisticsCsv quotes cells with CRLF and keeps the header for empty rows", () => {
    assert.equal(buildStatisticsCsv([["分类", "a\r\nb", 1]]), "分类,指标,数值\n分类,\"a\r\nb\",1\n");
    assert.equal(buildStatisticsCsv([]), "分类,指标,数值\n");
});

test("statisticsExportPath differs for timestamps one second apart", () => {
    const first = statisticsExportPath(Date.UTC(2026, 11, 7, 12, 0, 0));
    const second = statisticsExportPath(Date.UTC(2026, 11, 7, 12, 0, 1));
    assert.notEqual(first, second);
});

test("sortAndLimitCandidates breaks score ties by key and honours a limit of one", () => {
    const rows = sortAndLimitCandidates([{ key: "B", score: 3 }, { key: "A", score: 3 }], 1);
    assert.deepEqual(rows.map((row) => row.key), ["A"]);
});

test("normalizeManualRelations handles keys without a server prefix", () => {
    assert.deepEqual(normalizeManualRelations({ A: ["B"] }), { A: ["B"], B: ["A"] });
});

test("relatedCandidates returns nothing for an empty library", async () => {
    const plugin = makeBoundaryPlugin({ library: { serverID: "server", collections: [], items: [], importedAt: 1 } });
    assert.deepEqual(await plugin.relatedCandidates(remoteItem("A")), []);
});

test("upsertRelationLink reports unbound when the target has no paper page", async () => {
    const plugin = makeBoundaryPlugin({ bindings: { "server:B": { itemKey: "B", serverID: "server", parentDocId: "" } } });
    assert.deepEqual(await plugin.upsertRelationLink("docA", remoteItem("B")), { status: "unbound", target: "B" });
});

test("buildSimilarityCandidates with threshold zero keeps unrelated items", () => {
    const base = remoteItem("A");
    const other = remoteItem("B");
    const rows = buildSimilarityCandidates(base, [other], 0);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].types, []);
    assert.equal(rows[0].score, 0);
});
