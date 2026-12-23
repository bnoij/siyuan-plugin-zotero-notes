const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, PluginClass, setDialogFactory } = require("./helpers/load-plugin.js");

const {
    ATTR_RELATED,
    ATTR_RELATED_LINK,
    relationKeysFromUris,
    creatorTokens,
    tagTokens,
    collectionTokens,
    sharedTokens,
    buildSimilarityCandidates,
    mergeRelationCandidates,
    sortAndLimitCandidates,
    normalizeManualRelations
} = PluginClass;

function makeDialogNode() {
    const handlers = {};
    return {
        children: [],
        className: "",
        textContent: "",
        innerHTML: "",
        classList: { add() {} },
        setAttribute() {},
        append(...children) { this.children.push(...children); },
        addEventListener(type, handler) { handlers[type] = handler; },
        replaceChildren() { this.children = []; },
        handlers
    };
}

let lastDialogNodes = null;
setDialogFactory(() => {
    const nodes = {
        ".b3-dialog__container": makeDialogNode(),
        ".b3-dialog__content": makeDialogNode(),
        ".b3-dialog__action": makeDialogNode(),
        "[data-related-list]": makeDialogNode(),
        "[data-related-search]": makeDialogNode(),
        "[data-related-results]": makeDialogNode(),
        ".b3-button--cancel": makeDialogNode(),
        "[data-related-refresh]": makeDialogNode()
    };
    lastDialogNodes = nodes;
    return { querySelector: (selector) => nodes[selector] || makeDialogNode() };
});

function item(key, overrides = {}) {
    const row = remoteItem(key);
    row.data = { ...row.data, ...overrides };
    return row;
}

function makeRelatedPlugin(overrides = {}) {
    const saved = [];
    const requests = [];
    const plugin = makePlugin({
        relatedManual: {},
        recoveryRequired: new Set(),
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: false },
        saveData: async (name, data) => { saved.push({ name, data }); },
        request: async (path, payload) => { requests.push({ path, payload }); return []; }
    });
    Object.assign(plugin, overrides);
    plugin.saved = saved;
    plugin.requests = requests;
    return plugin;
}

test("relationKeysFromUris extracts item keys and dedupes them", () => {
    const keys = relationKeysFromUris([
        "http://zotero.org/users/15804236/items/AAAA1111",
        "http://zotero.org/users/15804236/items/BBBB2222/",
        "http://zotero.org/users/15804236/items/AAAA1111"
    ]);
    assert.deepEqual(keys, ["AAAA1111", "BBBB2222"]);
});

test("relationKeysFromUris ignores malformed values", () => {
    assert.deepEqual(relationKeysFromUris(["", null, "http://example.com/other/AAAA1111", 42]), []);
    assert.deepEqual(relationKeysFromUris(null), []);
});

test("creatorTokens normalizes both creator shapes", () => {
    const tokens = creatorTokens(item("A", { creators: [{ name: "Ella M. King" }, { firstName: "Mo", lastName: "Li" }] }));
    assert.deepEqual([...tokens].sort(), ["ella m. king", "li mo"]);
});

test("tagTokens accepts strings and objects", () => {
    const tokens = tagTokens(item("A", { tags: [{ tag: "World Model" }, "图神经网络", { tag: "  " }] }));
    assert.deepEqual([...tokens].sort(), ["world model", "图神经网络"]);
});

test("collectionTokens keeps collection keys", () => {
    assert.deepEqual([...collectionTokens(item("A", { collections: ["COL1", "", "COL2"] }))], ["COL1", "COL2"]);
});

test("sharedTokens returns the intersection", () => {
    assert.deepEqual(sharedTokens(new Set(["a", "b"]), new Set(["b", "c"])), ["b"]);
});

test("buildSimilarityCandidates honours the threshold", () => {
    const base = item("A", { creators: [{ name: "Ann Lee" }], tags: [{ tag: "x" }], collections: ["C1"] });
    const close = item("B", { creators: [{ name: "Ann Lee" }], tags: [{ tag: "x" }], collections: ["C1"] });
    const far = item("C", { creators: [{ name: "Bob Ray" }], tags: [{ tag: "y" }], collections: ["C2"] });
    const rows = buildSimilarityCandidates(base, [base, close, far], 2);
    assert.deepEqual(rows.map((row) => row.key), ["B"]);
    assert.equal(rows[0].score, 3);
});

test("buildSimilarityCandidates labels every matching relation type", () => {
    const base = item("A", { creators: [{ name: "Ann Lee" }], tags: [{ tag: "x" }], collections: ["C1"] });
    const other = item("B", { creators: [{ name: "Ann Lee" }], tags: [{ tag: "x" }], collections: [] });
    const [row] = buildSimilarityCandidates(base, [other], 2);
    assert.deepEqual(row.types, ["shared-authors", "shared-tags"]);
    assert.deepEqual(row.shared.authors, ["ann lee"]);
    assert.deepEqual(row.shared.collections, []);
});

test("buildSimilarityCandidates never returns the item itself", () => {
    const base = item("A", { tags: [{ tag: "x" }, { tag: "y" }] });
    assert.deepEqual(buildSimilarityCandidates(base, [base], 1), []);
});

test("mergeRelationCandidates merges types and adds up scores", () => {
    const merged = mergeRelationCandidates([
        { candidates: [{ key: "B", types: ["zotero-related"], score: 100 }] },
        { candidates: [{ key: "B", types: ["shared-tags"], score: 2, shared: { tags: ["x"] } }] }
    ]);
    assert.deepEqual(merged, [{ key: "B", types: ["zotero-related", "shared-tags"], score: 102, shared: { authors: [], tags: ["x"], collections: [] } }]);
});

test("mergeRelationCandidates dedupes shared tokens and skips empty keys", () => {
    const merged = mergeRelationCandidates([
        { candidates: [{ key: "B", types: ["shared-tags"], score: 1, shared: { tags: ["x"] } }, { key: "", types: ["manual"], score: 5 }] },
        { candidates: [{ key: "B", types: ["shared-tags"], score: 1, shared: { tags: ["x", "y"] } }] }
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].shared.tags, ["x", "y"]);
});

test("sortAndLimitCandidates sorts by score then key and applies the limit", () => {
    const rows = sortAndLimitCandidates([
        { key: "C", score: 1 },
        { key: "B", score: 5 },
        { key: "A", score: 5 }
    ], 2);
    assert.deepEqual(rows.map((row) => row.key), ["A", "B"]);
});

test("sortAndLimitCandidates falls back to five for invalid limits", () => {
    const rows = sortAndLimitCandidates(Array.from({ length: 9 }, (_, index) => ({ key: `K${index}`, score: index })), "x");
    assert.equal(rows.length, 5);
});

test("normalizeManualRelations makes every pair symmetric in binding-key space", () => {
    assert.deepEqual(normalizeManualRelations({ "server:A": ["B"] }), { "server:A": ["B"], "server:B": ["A"] });
});

test("normalizeManualRelations drops self pairs and malformed values", () => {
    assert.deepEqual(normalizeManualRelations({ "server:A": ["A", null], "server:B": "nope" }), {});
    assert.deepEqual(normalizeManualRelations(null), {});
});

test("addManualRelation and removeManualRelation persist symmetric pairs", async () => {
    const plugin = makeRelatedPlugin();
    await plugin.addManualRelation("A", "B");
    assert.deepEqual(plugin.manualRelationKeys("A"), ["B"]);
    assert.deepEqual(plugin.manualRelationKeys("B"), ["A"]);
    assert.equal(plugin.saved[0].name, "related-manual.json");
    await plugin.removeManualRelation("A", "B");
    assert.deepEqual(plugin.manualRelationKeys("A"), []);
    assert.deepEqual(plugin.relatedManual, {});
});

test("addManualRelation refuses self relations", async () => {
    const plugin = makeRelatedPlugin();
    assert.deepEqual(await plugin.addManualRelation("A", "A"), { status: "aborted" });
    assert.equal(plugin.saved.length, 0);
});

test("citationCooccurrence counts co-cited keys per document", async () => {
    const plugin = makeRelatedPlugin({
        request: async () => [
            { root_id: "doc1", markdown: "[1](zotero://select/library/items/AAAA1111) [2](zotero://select/library/items/BBBB2222)" },
            { root_id: "doc1", markdown: "[3](zotero://select/library/items/BBBB2222)" },
            { root_id: "doc2", markdown: "[1](zotero://select/library/items/CCCC3333)" }
        ]
    });
    const counts = await plugin.citationCooccurrence("AAAA1111");
    assert.deepEqual([...counts.entries()], [["BBBB2222", 1]]);
});

test("relatedCandidates merges every source and drops keys outside the library", async () => {
    const base = item("A", { relations: { "dc:relation": ["http://zotero.org/users/1/items/B", "http://zotero.org/users/1/items/GONE0"] }, tags: [{ tag: "x" }] });
    const b = item("B", { tags: [{ tag: "x" }] });
    const c = item("C", { tags: [{ tag: "x" }] });
    const plugin = makeRelatedPlugin({
        library: { serverID: "server", collections: [], items: [base, b, c], importedAt: 1 },
        relatedManual: { "server:A": ["C"] },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 1, relatedWriteBack: false },
        request: async () => [{ root_id: "doc1", markdown: "[1](zotero://select/library/items/A) [2](zotero://select/library/items/B)" }]
    });
    const rows = await plugin.relatedCandidates(base);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    assert.deepEqual([...byKey.keys()].sort(), ["B", "C"]);
    assert.ok(byKey.get("B").types.includes("zotero-related"));
    assert.ok(byKey.get("B").types.includes("citation"));
    assert.ok(byKey.get("B").types.includes("shared-tags"));
    assert.ok(byKey.get("C").types.includes("manual"));
    assert.ok(rows.every((row) => row.item && row.item.key === row.key));
});

test("relatedCandidates honours the configured limit", async () => {
    const base = item("A", { tags: [{ tag: "x" }] });
    const others = ["B", "C", "D"].map((key) => item(key, { tags: [{ tag: "x" }] }));
    const plugin = makeRelatedPlugin({
        library: { serverID: "server", collections: [], items: [base, ...others], importedAt: 1 },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 2, relatedSimilarityThreshold: 1, relatedWriteBack: false },
        request: async () => []
    });
    const rows = await plugin.relatedCandidates(base);
    assert.equal(rows.length, 2);
});

test("ensureRelatedSection rebuilds the existing managed block and tags it", async () => {
    const plugin = makeRelatedPlugin({
        relatedCandidates: async () => [{ key: "B", types: ["manual"], score: 100, shared: { authors: [], tags: [], collections: [] }, item: item("B") }],
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [{ block_id: "block1" }];
            return {};
        }
    });
    plugin.requests = [];
    const result = await plugin.ensureRelatedSection("doc1", item("A"));
    assert.deepEqual(result, { status: "written", blockId: "block1", count: 1 });
    const update = plugin.requests.find((entry) => entry.path === "/api/block/updateBlock");
    assert.equal(update.payload.id, "block1");
    assert.match(update.payload.data, /## 相关文献/);
    assert.match(update.payload.data, /zotero:\/\/select\/library\/items\/B/);
    const attrs = plugin.requests.find((entry) => entry.path === "/api/attr/setBlockAttrs");
    assert.deepEqual(attrs.payload.attrs, { [ATTR_RELATED]: "true" });
});

test("ensureRelatedSection appends a new managed block when none exists", async () => {
    const plugin = makeRelatedPlugin({
        relatedCandidates: async () => [],
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: "newblock" }] }];
            return {};
        }
    });
    plugin.requests = [];
    const result = await plugin.ensureRelatedSection("doc1", item("A"));
    assert.equal(result.blockId, "newblock");
    const append = plugin.requests.find((entry) => entry.path === "/api/block/appendBlock");
    assert.equal(append.payload.parentID, "doc1");
    assert.match(append.payload.data, /暂无相关文献/);
    assert.ok(!plugin.requests.some((entry) => entry.path === "/api/block/updateBlock"));
});

test("ensureRelatedSection only touches the managed block, never other blocks", async () => {
    const touched = [];
    const plugin = makeRelatedPlugin({
        relatedCandidates: async () => [],
        request: async (path, payload) => {
            if (path === "/api/block/updateBlock" || path === "/api/block/deleteBlock") touched.push(payload.id);
            if (path === "/api/query/sql") return [{ block_id: "managed" }];
            return {};
        }
    });
    await plugin.ensureRelatedSection("doc1", item("A"));
    assert.deepEqual(touched, ["managed"]);
});

test("upsertRelationLink creates the link block and records its hash", async () => {
    const plugin = makeRelatedPlugin({
        bindings: { "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" }, "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" } },
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: "link1" }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "link-kramdown" };
            return {};
        }
    });
    plugin.requests = [];
    const result = await plugin.upsertRelationLink("docA", item("B"));
    assert.deepEqual(result, { status: "created", blockId: "link1", target: "B" });
    const append = plugin.requests.find((entry) => entry.path === "/api/block/appendBlock");
    assert.match(append.payload.data, /siyuan:\/\/blocks\/docB/);
    const attrs = plugin.requests.find((entry) => entry.path === "/api/attr/setBlockAttrs");
    const stored = JSON.parse(attrs.payload.attrs[ATTR_RELATED_LINK]);
    assert.equal(stored.target, "B");
    assert.ok(stored.hash.length > 0);
});

test("upsertRelationLink updates when the stored hash still matches", async () => {
    const plugin = makeRelatedPlugin({
        bindings: { "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" } },
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: "link1" }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "link-kramdown" };
            return {};
        }
    });
    plugin.requests = [];
    await plugin.upsertRelationLink("docA", item("B"));
    const stored = JSON.parse(plugin.requests.find((entry) => entry.path === "/api/attr/setBlockAttrs").payload.attrs[ATTR_RELATED_LINK]);
    plugin.requests = [];
    plugin.request = async (path, payload) => {
        plugin.requests.push({ path, payload });
        if (path === "/api/query/sql") return [{ block_id: "link1", value: JSON.stringify(stored) }];
        if (path === "/api/block/getBlockKramdown") return { kramdown: "link-kramdown" };
        return {};
    };
    const result = await plugin.upsertRelationLink("docA", item("B"));
    assert.equal(result.status, "updated");
    assert.ok(plugin.requests.some((entry) => entry.path === "/api/block/updateBlock"));
});

test("upsertRelationLink reports a conflict instead of overwriting a hand-edited block", async () => {
    const plugin = makeRelatedPlugin({
        bindings: { "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" } },
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [{ block_id: "link1", value: JSON.stringify({ target: "B", hash: "stale-hash" }) }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "edited by hand" };
            return {};
        }
    });
    plugin.requests = [];
    const result = await plugin.upsertRelationLink("docA", item("B"));
    assert.deepEqual(result, { status: "conflict", blockId: "link1", target: "B" });
    assert.ok(!plugin.requests.some((entry) => entry.path === "/api/block/updateBlock"));
});

test("upsertRelationLink reports unbound targets", async () => {
    const plugin = makeRelatedPlugin({ bindings: {} });
    assert.deepEqual(await plugin.upsertRelationLink("docA", item("B")), { status: "unbound", target: "B" });
});

test("linkDocuments stores the relation and writes both sides", async () => {
    const plugin = makeRelatedPlugin({
        bindings: { "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" }, "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" } },
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: `link-${payload.parentID}` }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "kramdown" };
            return {};
        }
    });
    plugin.requests = [];
    const result = await plugin.linkDocuments(item("A"), item("B"));
    assert.equal(result.status, "linked");
    assert.deepEqual(result.results.map((entry) => entry.blockId), ["link-docA", "link-docB"]);
    assert.deepEqual(plugin.manualRelationKeys("A"), ["B"]);
    assert.deepEqual(plugin.manualRelationKeys("B"), ["A"]);
});

test("linkDocuments reports a conflict when one side was edited by hand", async () => {
    const plugin = makeRelatedPlugin({
        bindings: { "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" }, "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" } },
        request: async (path, payload) => {
            if (path === "/api/query/sql") return payload.stmt.includes("'docA'") ? [{ block_id: "link1", value: JSON.stringify({ target: "B", hash: "stale" }) }] : [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: "link2" }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "edited" };
            return {};
        }
    });
    const result = await plugin.linkDocuments(item("A"), item("B"));
    assert.equal(result.status, "conflict");
});

test("openRelatedDialog adds a manual relation and refreshes the candidates without failing", async () => {
    const previousDocument = globalThis.document;
    globalThis.document = { createElement: () => makeDialogNode() };
    const calls = [];
    try {
        const plugin = makeRelatedPlugin({
            library: { serverID: "server", collections: [], items: [item("A"), item("B")], importedAt: 1 },
            relatedCandidates: async () => { calls.push("candidates"); return []; },
            linkDocuments: async () => { calls.push("link"); return { status: "linked", results: [] }; }
        });
        plugin.openRelatedDialog(item("A"));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(calls.filter((entry) => entry === "candidates").length, 1);
        const results = lastDialogNodes["[data-related-results]"];
        assert.equal(results.children.length, 1);
        const row = results.children[0];
        const button = row.children[row.children.length - 1];
        button.handlers.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(calls.includes("link"));
        assert.equal(calls.filter((entry) => entry === "candidates").length, 2);
    } finally {
        globalThis.document = previousDocument;
    }
});

test("writeBackRelated is disabled by default", async () => {
    const plugin = makeRelatedPlugin({ relatedManual: { "server:A": ["B"] } });
    assert.deepEqual(await plugin.writeBackRelated(item("A")), { status: "disabled" });
});

test("writeBackRelated sends the version precondition and merged URIs when enabled", async () => {
    const calls = [];
    const plugin = makeRelatedPlugin({
        relatedManual: { "server:A": ["B"] },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true },
        zoteroRequest: async (path, options = {}) => {
            calls.push({ path, options });
            if (!options.method) {
                return { data: { data: { version: 42, relations: { "dc:relation": ["http://zotero.org/users/7/items/C"] } }, library: { id: 7 } } };
            }
            return { data: {} };
        },
        withWriteKey: async (operation) => operation("api-key")
    });
    const result = await plugin.writeBackRelated(item("A"));
    assert.equal(result.status, "written");
    const patch = calls.find((call) => call.options.method === "PATCH");
    assert.equal(patch.options.headers["If-Unmodified-Since-Version"], "42");
    assert.deepEqual(patch.options.body.relations["dc:relation"], [
        "http://zotero.org/users/7/items/C",
        "http://zotero.org/users/7/items/B"
    ]);
});

test("writeBackRelated reports a conflict on a version mismatch", async () => {
    const plugin = makeRelatedPlugin({
        relatedManual: { "server:A": ["B"] },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true },
        zoteroRequest: async (path, options = {}) => {
            if (!options.method) return { data: { data: { version: 42, relations: {} }, library: { id: 7 } } };
            const error = new Error("Precondition failed");
            error.status = 412;
            throw error;
        },
        withWriteKey: async (operation) => operation("api-key")
    });
    assert.deepEqual(await plugin.writeBackRelated(item("A")), { status: "conflict", keys: ["B"] });
});

test("linkDocuments writes both sides back to Zotero when write-back is enabled", async () => {
    const calls = [];
    const plugin = makeRelatedPlugin({
        bindings: {
            "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" },
            "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" }
        },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true },
        request: async (path, payload) => {
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: `link-${payload.parentID}` }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "kramdown" };
            return {};
        },
        zoteroRequest: async (path, options = {}) => {
            calls.push({ path, options });
            if (!options.method) return { data: { data: { version: 42, relations: {} }, library: { id: 7 } } };
            return { data: {} };
        },
        withWriteKey: async (operation) => operation("api-key")
    });
    const result = await plugin.linkDocuments(item("A"), item("B"));
    assert.equal(result.status, "linked");
    assert.deepEqual(result.writeBack.map((entry) => [entry.itemKey, entry.status]), [["A", "written"], ["B", "written"]]);
    const patches = calls.filter((call) => call.options.method === "PATCH");
    assert.equal(patches.length, 2);
    assert.equal(patches[0].options.headers["If-Unmodified-Since-Version"], "42");
    assert.deepEqual(patches[0].options.body.relations["dc:relation"], ["http://zotero.org/users/7/items/B"]);
    assert.deepEqual(patches[1].options.body.relations["dc:relation"], ["http://zotero.org/users/7/items/A"]);
});

test("linkDocuments keeps the local relation when write-back reports a conflict", async () => {
    const plugin = makeRelatedPlugin({
        bindings: {
            "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" },
            "server:B": { itemKey: "B", serverID: "server", parentDocId: "docB" }
        },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true },
        request: async (path, payload) => {
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: `link-${payload.parentID}` }] }];
            if (path === "/api/block/getBlockKramdown") return { kramdown: "kramdown" };
            return {};
        },
        zoteroRequest: async (path, options = {}) => {
            if (!options.method) return { data: { data: { version: 42, relations: {} }, library: { id: 7 } } };
            const error = new Error("Precondition failed");
            error.status = 412;
            throw error;
        },
        withWriteKey: async (operation) => operation("api-key")
    });
    const result = await plugin.linkDocuments(item("A"), item("B"));
    assert.equal(result.status, "linked");
    assert.deepEqual(result.writeBack.map((entry) => entry.status), ["conflict", "conflict"]);
    assert.deepEqual(plugin.manualRelationKeys("A"), ["B"]);
    assert.deepEqual(plugin.manualRelationKeys("B"), ["A"]);
});

test("refreshRelated runs the optional write-back only when enabled", async () => {
    const base = {
        bindings: { "server:A": { itemKey: "A", serverID: "server", parentDocId: "docA" } },
        relatedManual: { "server:A": ["B"] },
        relatedCandidates: async () => [],
        request: async (path, payload) => {
            if (path === "/api/query/sql") return [];
            if (path === "/api/block/appendBlock") return [{ doOperations: [{ action: "insert", id: `link-${payload.parentID}` }] }];
            return {};
        },
        zoteroRequest: async (path, options = {}) => {
            if (!options.method) return { data: { data: { version: 5, relations: {} }, library: { id: 7 } } };
            return { data: {} };
        },
        withWriteKey: async (operation) => operation("api-key")
    };
    const disabled = makeRelatedPlugin(base);
    const withoutWriteBack = await disabled.refreshRelated(item("A"));
    assert.equal(withoutWriteBack.status, "refreshed");
    assert.equal("writeBack" in withoutWriteBack, false);
    const enabled = makeRelatedPlugin({ ...base, settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true } });
    const withWriteBack = await enabled.refreshRelated(item("A"));
    assert.deepEqual(withWriteBack.writeBack.map((entry) => [entry.itemKey, entry.status]), [["A", "written"]]);
});

test("writeBackRelatedItems turns a thrown write failure into a failed outcome", async () => {
    const plugin = makeRelatedPlugin({
        relatedManual: { "server:A": ["B"] },
        settings: { notebook: "notebook", rootName: "Zotero", authorLimit: 0, relatedMaxCandidates: 5, relatedSimilarityThreshold: 2, relatedWriteBack: true },
        zoteroRequest: async () => { throw new Error("boom"); }
    });
    const outcomes = await plugin.writeBackRelatedItems([item("A")]);
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].itemKey, "A");
    assert.equal(outcomes[0].status, "failed");
    assert.match(outcomes[0].reason, /boom/);
});
