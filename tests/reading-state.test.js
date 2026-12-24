const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, PluginClass } = require("./helpers/load-plugin.js");

const {
    normalizeReadStatus,
    normalizeReadProgress,
    readStateFromAttrs,
    readStateAttrs,
    normalizeReadingStateCache,
    ATTR_READ_STATUS,
    ATTR_READ_PROGRESS,
    READ_STATUSES
} = PluginClass;

function makeStatePlugin(overrides = {}) {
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
    Object.assign(plugin, overrides);
    plugin.saved = saved;
    plugin.requests = requests;
    return plugin;
}

function bindPaper(plugin, itemKey = "PAPER1", docId = "doc1") {
    plugin.library.items = [remoteItem(itemKey)];
    plugin.bindings = { [`server:${itemKey}`]: { itemKey, serverID: "server", parentDocId: docId, noteDocId: "note1" } };
}

test("normalizeReadStatus accepts the four supported statuses", () => {
    assert.deepEqual(READ_STATUSES, ["unread", "reading", "read", "shelved"]);
    for (const status of READ_STATUSES) assert.equal(normalizeReadStatus(status), status);
});

test("normalizeReadStatus rejects unknown values and empty input", () => {
    for (const value of ["", "  ", "done", null, undefined, 42, {}]) assert.equal(normalizeReadStatus(value), "");
});

test("normalizeReadStatus ignores case and surrounding whitespace", () => {
    assert.equal(normalizeReadStatus("  Reading "), "reading");
    assert.equal(normalizeReadStatus("READ"), "read");
});

test("normalizeReadProgress clamps values outside 0-100", () => {
    assert.equal(normalizeReadProgress(-5), 0);
    assert.equal(normalizeReadProgress(150), 100);
    assert.equal(normalizeReadProgress(0), 0);
    assert.equal(normalizeReadProgress(100), 100);
});

test("normalizeReadProgress parses numeric strings and rounds", () => {
    assert.equal(normalizeReadProgress("42"), 42);
    assert.equal(normalizeReadProgress(42.6), 43);
    assert.equal(normalizeReadProgress(" 7 "), 7);
});

test("normalizeReadProgress returns null for empty or non-numeric input", () => {
    for (const value of [null, undefined, "", "   ", "abc", NaN, Infinity]) assert.equal(normalizeReadProgress(value), null);
});

test("readStateFromAttrs reads both attributes", () => {
    const state = readStateFromAttrs({ [ATTR_READ_STATUS]: "reading", [ATTR_READ_PROGRESS]: "45" });
    assert.deepEqual(state, { status: "reading", progress: 45 });
});

test("readStateFromAttrs treats missing or invalid attributes as unset", () => {
    assert.deepEqual(readStateFromAttrs({}), { status: "", progress: null });
    assert.deepEqual(readStateFromAttrs({ [ATTR_READ_STATUS]: "nope", [ATTR_READ_PROGRESS]: "x" }), { status: "", progress: null });
    assert.deepEqual(readStateFromAttrs(null), { status: "", progress: null });
});

test("readStateAttrs serializes the state and uses empty strings for unset values", () => {
    assert.deepEqual(readStateAttrs({ status: "read", progress: 100 }), { [ATTR_READ_STATUS]: "read", [ATTR_READ_PROGRESS]: "100" });
    assert.deepEqual(readStateAttrs({ status: "", progress: null }), { [ATTR_READ_STATUS]: "", [ATTR_READ_PROGRESS]: "" });
});

test("normalizeReadingStateCache keeps valid entries and normalizes them", () => {
    const cache = normalizeReadingStateCache({ "server:A": { status: "READ", progress: "30", updatedAt: 5 } });
    assert.deepEqual(cache, { "server:A": { status: "read", progress: 30, updatedAt: 5 } });
});

test("normalizeReadingStateCache drops malformed entries", () => {
    assert.deepEqual(normalizeReadingStateCache(null), {});
    assert.deepEqual(normalizeReadingStateCache({ "": { status: "read" }, "server:B": null, "server:C": "x" }), {});
});

test("readStateFor returns the normalized cached state", () => {
    const plugin = makeStatePlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 20, updatedAt: 1 } } });
    assert.deepEqual(plugin.readStateFor("PAPER1"), { status: "reading", progress: 20, updatedAt: 1 });
    assert.deepEqual(plugin.readStateFor("OTHER"), { status: "", progress: null, updatedAt: 0 });
});

test("setReadingState writes the document attributes and persists the cache when bound", async () => {
    const plugin = makeStatePlugin();
    bindPaper(plugin);
    const result = await plugin.setReadingState("PAPER1", { status: "reading", progress: 30 });
    assert.equal(result.status, "saved");
    assert.equal(result.attrsWritten, true);
    assert.equal(result.docId, "doc1");
    assert.deepEqual(plugin.requests, [{ path: "/api/attr/setBlockAttrs", payload: { id: "doc1", attrs: { [ATTR_READ_STATUS]: "reading", [ATTR_READ_PROGRESS]: "30" } } }]);
    assert.equal(plugin.saved[0].name, "reading-state.json");
    assert.equal(plugin.saved[0].data["server:PAPER1"].status, "reading");
});

test("setReadingState keeps the cache only when the item has no paper page", async () => {
    const plugin = makeStatePlugin();
    plugin.library.items = [remoteItem("PAPER1")];
    const result = await plugin.setReadingState("PAPER1", { status: "unread", progress: 0 });
    assert.equal(result.attrsWritten, false);
    assert.equal(result.docId, "");
    assert.equal(plugin.requests.length, 0);
    assert.equal(plugin.readStateFor("PAPER1").status, "unread");
});

test("setReadingState fills progress 100 for read and 0 for unread when progress is omitted", async () => {
    const plugin = makeStatePlugin();
    bindPaper(plugin);
    await plugin.setReadingState("PAPER1", { status: "read" });
    assert.equal(plugin.readStateFor("PAPER1").progress, 100);
    await plugin.setReadingState("PAPER1", { status: "unread" });
    assert.equal(plugin.readStateFor("PAPER1").progress, 0);
});

test("setReadingState keeps an explicit progress even when the status implies another value", async () => {
    const plugin = makeStatePlugin();
    bindPaper(plugin);
    await plugin.setReadingState("PAPER1", { status: "read", progress: 30 });
    assert.deepEqual(plugin.readStateFor("PAPER1"), { status: "read", progress: 30, updatedAt: plugin.readStateFor("PAPER1").updatedAt });
});

test("setReadingState clears an invalid status but keeps the previous progress", async () => {
    const plugin = makeStatePlugin();
    bindPaper(plugin);
    await plugin.setReadingState("PAPER1", { status: "reading", progress: 55 });
    await plugin.setReadingState("PAPER1", { status: "nonsense" });
    const state = plugin.readStateFor("PAPER1");
    assert.equal(state.status, "");
    assert.equal(state.progress, 55);
});

test("setReadingStateBatch applies to every key and skips empty keys", async () => {
    const plugin = makeStatePlugin();
    plugin.library.items = [remoteItem("PAPER1"), remoteItem("PAPER2")];
    plugin.bindings = {
        "server:PAPER1": { itemKey: "PAPER1", serverID: "server", parentDocId: "doc1" },
        "server:PAPER2": { itemKey: "PAPER2", serverID: "server", parentDocId: "doc2" }
    };
    const results = await plugin.setReadingStateBatch(["PAPER1", "", "PAPER2"], { status: "reading", progress: 10 });
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((result) => result.docId), ["doc1", "doc2"]);
    assert.equal(plugin.readStateFor("PAPER2").status, "reading");
});

test("refreshReadingState reads the attributes and updates the cache", async () => {
    const plugin = makeStatePlugin({
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            return { [ATTR_READ_STATUS]: "read", [ATTR_READ_PROGRESS]: "100" };
        }
    });
    plugin.requests = [];
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "read");
    assert.equal(state.progress, 100);
    assert.equal(plugin.readStateFor("PAPER1").status, "read");
    assert.equal(plugin.saved[0].name, "reading-state.json");
});

test("refreshReadingState with persist=false returns attribute state without writing cache or storage", async () => {
    const plugin = makeStatePlugin({
        readingState: { "server:PAPER1": { status: "", progress: null, updatedAt: 5 } },
        request: async () => ({ [ATTR_READ_STATUS]: "read", [ATTR_READ_PROGRESS]: "100" })
    });
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1", { persist: false });
    assert.equal(state.status, "read");
    assert.equal(state.progress, 100);
    assert.deepEqual(plugin.readingState, { "server:PAPER1": { status: "", progress: null, updatedAt: 5 } });
    assert.equal(plugin.saved.length, 0);
});

test("refreshReadingState with persist=false returns empty for blank attributes without clearing cache", async () => {
    const plugin = makeStatePlugin({
        readingState: { "server:PAPER1": { status: "reading", progress: 20, updatedAt: 5 } },
        request: async () => ({})
    });
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1", { persist: false });
    assert.equal(state.status, "");
    assert.equal(state.progress, null);
    assert.equal(plugin.readingState["server:PAPER1"].status, "reading");
    assert.equal(plugin.saved.length, 0);
});

test("refreshReadingState returns the cached state when there is no paper page", async () => {
    const plugin = makeStatePlugin({ readingState: { "server:PAPER1": { status: "shelved", progress: 12, updatedAt: 3 } } });
    plugin.library.items = [remoteItem("PAPER1")];
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "shelved");
    assert.equal(plugin.requests.length, 0);
});

test("refreshReadingState does not persist an empty entry when the paper page has no read state", async () => {
    const plugin = makeStatePlugin();
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "");
    assert.equal(state.progress, null);
    assert.deepEqual(plugin.readingState, {});
    // 只是打开对话框回读一次，不该往私有存储写任何东西。
    assert.equal(plugin.saved.length, 0);
});

test("refreshReadingState drops a stale empty entry instead of rewriting it", async () => {
    const plugin = makeStatePlugin({ readingState: { "server:PAPER1": { status: "", progress: null, updatedAt: 5 } } });
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "");
    assert.deepEqual(plugin.readingState, {});
    assert.equal(plugin.saved.length, 1);
    assert.deepEqual(plugin.saved[0].data, {});
});

test("refreshReadingState keeps a status-only attribute", async () => {
    const plugin = makeStatePlugin({ request: async () => ({ [ATTR_READ_STATUS]: "reading" }) });
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "reading");
    assert.equal(state.progress, null);
    assert.equal(plugin.readingState["server:PAPER1"].status, "reading");
    assert.equal(plugin.saved.length, 1);
});

test("refreshReadingState keeps a progress-only attribute", async () => {
    const plugin = makeStatePlugin({ request: async () => ({ [ATTR_READ_PROGRESS]: "0" }) });
    bindPaper(plugin);
    const state = await plugin.refreshReadingState("PAPER1");
    assert.equal(state.status, "");
    assert.equal(state.progress, 0);
    assert.equal(plugin.readingState["server:PAPER1"].progress, 0);
});

test("matchesReadFilter passes every item for the all bucket", () => {
    const plugin = makeStatePlugin({ readFilter: "all" });
    plugin.library.items = [remoteItem("PAPER1")];
    assert.equal(plugin.matchesReadFilter(plugin.library.items[0]), true);
});

test("matchesReadFilter matches each status and the unset bucket", () => {
    const plugin = makeStatePlugin({
        readingState: {
            "server:A": { status: "unread", progress: 0 },
            "server:B": { status: "reading", progress: 40 },
            "server:C": { status: "read", progress: 100 },
            "server:D": { status: "shelved", progress: 60 }
        }
    });
    plugin.library.items = ["A", "B", "C", "D", "E"].map((key) => remoteItem(key));
    const byKey = (key) => plugin.library.items.find((item) => item.key === key);
    plugin.readFilter = "unread";
    assert.deepEqual(plugin.library.items.filter((item) => plugin.matchesReadFilter(item)).map((item) => item.key), ["A"]);
    plugin.readFilter = "reading";
    assert.deepEqual(plugin.library.items.filter((item) => plugin.matchesReadFilter(item)).map((item) => item.key), ["B"]);
    plugin.readFilter = "read";
    assert.deepEqual(plugin.library.items.filter((item) => plugin.matchesReadFilter(item)).map((item) => item.key), ["C"]);
    plugin.readFilter = "shelved";
    assert.deepEqual(plugin.library.items.filter((item) => plugin.matchesReadFilter(item)).map((item) => item.key), ["D"]);
    plugin.readFilter = "unset";
    assert.deepEqual(plugin.library.items.filter((item) => plugin.matchesReadFilter(item)).map((item) => item.key), ["E"]);
    assert.ok(byKey("E"));
});

test("the status filter stacks with the keyword search", () => {
    const plugin = makeStatePlugin({ readingState: { "server:A": { status: "reading", progress: 10 } } });
    const reading = remoteItem("A");
    reading.data.title = "Diffusion survey";
    const other = remoteItem("B");
    other.data.title = "Diffusion survey";
    plugin.library.items = [reading, other];
    plugin.readFilter = "reading";
    const visible = plugin.library.items.filter((item) => plugin.matchesReadFilter(item) && plugin.matches(item, "diffusion"));
    assert.deepEqual(visible.map((item) => item.key), ["A"]);
});

test("selection helpers keep only the current single item", () => {
    const plugin = makeStatePlugin();
    assert.equal(plugin.toggleItemSelection("PAPER1"), true);
    assert.deepEqual(plugin.selectedItemKeys(), ["PAPER1"]);
    assert.equal(plugin.toggleItemSelection("PAPER2", true), true);
    assert.deepEqual(plugin.selectedItemKeys(), ["PAPER2"]);
    assert.equal(plugin.toggleItemSelection("PAPER2", false), false);
    assert.deepEqual(plugin.selectedItemKeys(), []);
    plugin.selectItem("PAPER1");
    plugin.clearItemSelection();
    assert.deepEqual(plugin.selectedItemKeys(), []);
});

test("autoAdvanceReadingProgress is reserved and never changes the state", () => {
    const plugin = makeStatePlugin();
    plugin.library.items = [remoteItem("PAPER1")];
    const result = plugin.autoAdvanceReadingProgress("PAPER1", 25);
    assert.deepEqual(result, { status: "skipped", reason: "manual-only", itemKey: "PAPER1", delta: 25 });
    assert.equal(plugin.readStateFor("PAPER1").progress, null);
    assert.equal(plugin.saved.length, 0);
});

test("migrateReadingStateToDoc writes the cached state when the document has none", async () => {
    const plugin = makeStatePlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 40, updatedAt: 1 } } });
    plugin.request = async (path, payload) => {
        plugin.requests.push({ path, payload });
        return {};
    };
    const result = await plugin.migrateReadingStateToDoc({ itemKey: "PAPER1", serverID: "server", parentDocId: "doc1" });
    assert.equal(result.status, "migrated");
    assert.deepEqual(plugin.requests.map((entry) => entry.path), ["/api/attr/getBlockAttrs", "/api/attr/setBlockAttrs"]);
    assert.deepEqual(plugin.requests[1].payload.attrs, { [ATTR_READ_STATUS]: "reading", [ATTR_READ_PROGRESS]: "40" });
});

test("migrateReadingStateToDoc never overwrites a state already stored on the document", async () => {
    const plugin = makeStatePlugin({ readingState: { "server:PAPER1": { status: "reading", progress: 40, updatedAt: 1 } } });
    plugin.request = async (path, payload) => {
        plugin.requests.push({ path, payload });
        return { [ATTR_READ_STATUS]: "read", [ATTR_READ_PROGRESS]: "100" };
    };
    const result = await plugin.migrateReadingStateToDoc({ itemKey: "PAPER1", serverID: "server", parentDocId: "doc1" });
    assert.equal(result.status, "attrs-win");
    assert.deepEqual(plugin.requests.map((entry) => entry.path), ["/api/attr/getBlockAttrs"]);
});

test("migrateReadingStateToDoc skips items without a cached state or a paper page", async () => {
    const plugin = makeStatePlugin();
    assert.deepEqual(await plugin.migrateReadingStateToDoc({ itemKey: "PAPER1", serverID: "server", parentDocId: "doc1" }), { status: "skipped" });
    plugin.readingState = { "server:PAPER1": { status: "read", progress: 100, updatedAt: 1 } };
    assert.deepEqual(await plugin.migrateReadingStateToDoc({ itemKey: "PAPER1", serverID: "server", parentDocId: "" }), { status: "skipped" });
    assert.equal(plugin.requests.length, 0);
});

test("documentMenuEntries exposes the reading status entry only for bound documents", () => {
    const plugin = makeStatePlugin();
    const unbound = plugin.documentMenuEntries("doc1").entries.map((entry) => entry.label);
    assert.ok(!unbound.includes(plugin.t("setReadState")));
    bindPaper(plugin);
    const bound = plugin.documentMenuEntries("doc1").entries.map((entry) => entry.label);
    assert.ok(bound.includes(plugin.t("setReadState")));
});
