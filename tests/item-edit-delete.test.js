const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, setDialogFactory, messages, dialogInstances } = require("./helpers/load-plugin.js");
const PluginClass = require("../index.js");

const {
    itemEditFieldSpecs,
    creatorsToText,
    parseCreatorsText,
    tagsToText,
    parseTagsText,
    itemEditPatch,
    ATTR_READ_STATUS,
    ATTR_READ_PROGRESS,
    ATTR_CITES,
    ATTR_STYLE,
    ATTR_BIBSNAP
} = PluginClass;

function makeNode() {
    const handlers = {};
    const node = {
        className: "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        checked: false,
        value: "",
        type: "",
        title: "",
        dataset: {},
        children: [],
        style: {},
        classList: {
            add(name) { node.className = [node.className, name].filter(Boolean).join(" "); },
            contains(name) { return String(node.className || "").split(/\s+/).includes(name); }
        },
        setAttribute() {},
        getAttribute() { return ""; },
        append(...children) { node.children.push(...children); },
        replaceChildren() { node.children = []; },
        addEventListener(type, handler) { (handlers[type] ||= []).push(handler); },
        handlers,
        emit(type) {
            (handlers[type] || []).forEach((handler) => handler({ target: node, preventDefault() {}, stopPropagation() {}, button: 0 }));
        }
    };
    return node;
}

function installFakeDialogDom() {
    const map = new Map();
    const get = (selector) => {
        if (!map.has(selector)) map.set(selector, makeNode());
        return map.get(selector);
    };
    const previousDocument = globalThis.document;
    globalThis.document = {
        createElement: () => makeNode(),
        createElementNS: () => makeNode(),
        querySelector: () => null,
        querySelectorAll: () => []
    };
    setDialogFactory(() => ({ querySelector: get, querySelectorAll: () => [], classList: { add() {} }, append() {} }));
    return {
        get,
        restore() {
            setDialogFactory(null);
            globalThis.document = previousDocument;
        }
    };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function baseItem(extra = {}) {
    const item = remoteItem("PAPER1");
    item.version = 7;
    item.data.title = "Old Title";
    item.data.date = "2024";
    item.data.creators = [
        { creatorType: "author", lastName: "Zhang", firstName: "San" },
        { creatorType: "author", name: "Solo Author" },
        { creatorType: "editor", lastName: "Ed", firstName: "Itor" }
    ];
    item.data.tags = [{ tag: "alpha" }, { tag: "beta", type: 1 }];
    item.data.abstractNote = "Old abstract";
    item.data.DOI = "10.1000/old";
    item.data.publicationTitle = "Old Journal";
    Object.assign(item.data, extra);
    return item;
}

function makeEditPlugin(overrides = {}) {
    const saved = [];
    const renders = [];
    const homepageRefreshes = [];
    const requests = [];
    const plugin = makePlugin({
        library: { serverID: "server", collections: [], items: [], itemObjects: {}, importedAt: 0 },
        bindings: {},
        saveData: async (name, data) => { saved.push({ name, data }); },
        request: async (path, payload) => { requests.push({ path, payload }); return null; },
        render: () => { renders.push(Date.now()); },
        refreshHomepage: async (item, options) => { homepageRefreshes.push({ item, options }); return { status: "refreshed" }; },
        withWriteKey: async (operation) => operation("api-key"),
        notify: function (message, timeout) { messages.push(message); return "toast"; }
    });
    plugin.settings = plugin.normalizeSettings({});
    plugin.saved = saved;
    plugin.renders = renders;
    plugin.homepageRefreshes = homepageRefreshes;
    plugin.requests = requests;
    Object.assign(plugin, overrides);
    return plugin;
}

function zoteroEditStub(calls, options = {}) {
    const state = { item: baseItem(), version: options.version ?? 7, patched: null };
    return async (path, requestOptions = {}) => {
        calls.push({ path, options: requestOptions });
        if (path.startsWith("/itemTypeFields")) {
            if (options.fieldsError) throw new Error("no endpoint");
            return { data: options.fields || ["title", "date", "publicationTitle", "DOI", "abstractNote", "volume", "issue", "pages", "ISSN", "url", "language"] };
        }
        if (path === "/users/0/items/PAPER1" && !requestOptions.method) {
            const data = state.patched ? { ...state.item, version: state.version + 1, data: { ...state.item.data, ...state.patched } } : { ...state.item, version: state.version };
            return { data };
        }
        if (path === "/users/0/items/PAPER1" && requestOptions.method === "PATCH") {
            if (options.conflict) {
                const error = new Error("Precondition failed");
                error.status = 412;
                throw error;
            }
            if (options.failPatch) throw new Error("HTTP 500 internal error");
            state.patched = requestOptions.body;
            calls.push({ patched: requestOptions.body });
            return { data: null };
        }
        return { data: null };
    };
}

test("itemEditFieldSpecs follows itemTypeFields and always keeps authors and tags", () => {
    const supported = itemEditFieldSpecs("journalArticle", { title: "T", DOI: "10" }, ["title", "abstractNote", "DOI", "volume"]);
    const keys = supported.map((spec) => spec.key);
    assert.deepEqual(keys, ["title", "creators", "volume", "DOI", "abstractNote", "tags"]);
    const unknown = itemEditFieldSpecs("journalArticle", { title: "T", customField: "x" }, null);
    assert.deepEqual(unknown.map((spec) => spec.key), ["title", "creators", "date", "publicationTitle", "volume", "issue", "pages", "DOI", "ISSN", "url", "language", "abstractNote", "tags"]);
    const keptValue = itemEditFieldSpecs("journalArticle", { title: "T", volume: "5" }, ["title"]);
    assert.ok(keptValue.some((spec) => spec.key === "volume"), "existing values stay visible even if the type schema omits them");
    const book = itemEditFieldSpecs("book", { title: "B" }, null);
    assert.ok(book.some((spec) => spec.key === "publisher"));
    assert.ok(book.some((spec) => spec.key === "ISBN"));
});

test("creator and tag text helpers round-trip common formats and preserve non-author creators", () => {
    const creators = baseItem().data.creators;
    assert.equal(creatorsToText(creators), "Zhang, San\nSolo Author");
    const parsed = parseCreatorsText("Zhang, San\nSolo Author\nZhang, San", creators);
    assert.deepEqual(parsed.slice(0, 2), [
        { creatorType: "author", lastName: "Zhang", firstName: "San" },
        { creatorType: "author", name: "Solo Author" }
    ]);
    assert.deepEqual(parsed[2], { creatorType: "author", lastName: "Zhang", firstName: "San" });
    assert.deepEqual(parsed[3], creators[2]);
    assert.equal(parseCreatorsText("Liu, Wei，Chen, Min", []).length, 1, "a full-width comma inside one line is normalized as the separator");
    assert.equal(tagsToText(baseItem().data.tags), "alpha, beta");
    assert.deepEqual(parseTagsText("alpha, beta, gamma, alpha", baseItem().data.tags), [
        { tag: "alpha" },
        { tag: "beta", type: 1 },
        { tag: "gamma" }
    ]);
});

test("itemEditPatch sends only the fields that actually changed", () => {
    const item = baseItem();
    const loaded = { data: item.data, fields: itemEditFieldSpecs("journalArticle", item.data, null) };
    assert.deepEqual(itemEditPatch(loaded, {
        title: "Old Title",
        creators: "Zhang, San\nSolo Author",
        date: "2024",
        publicationTitle: "Old Journal",
        DOI: "10.1000/old",
        abstractNote: "Old abstract",
        tags: "alpha, beta"
    }), {});
    const patch = itemEditPatch(loaded, {
        title: "New Title",
        creators: "Zhang, San\nSolo Author\nNew, Author",
        date: "2025",
        publicationTitle: "Old Journal",
        DOI: "10.1000/new",
        abstractNote: "New abstract",
        tags: "alpha, gamma"
    });
    assert.equal(patch.title, "New Title");
    assert.equal(patch.date, "2025");
    assert.equal(patch.DOI, "10.1000/new");
    assert.equal(patch.abstractNote, "New abstract");
    assert.equal(Object.hasOwn(patch, "publicationTitle"), false);
    assert.deepEqual(patch.tags, [{ tag: "alpha" }, { tag: "gamma" }]);
    assert.equal(patch.creators.length, 4);
    assert.deepEqual(patch.creators[2], { creatorType: "author", lastName: "New", firstName: "Author" });
    assert.deepEqual(patch.creators[3], { creatorType: "editor", lastName: "Ed", firstName: "Itor" });
});

test("edit dialog saves with PATCH, If-Unmodified-Since-Version, cache update, homepage and Dock refresh", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        plugin.library.itemObjects = { PAPER1: item };
        plugin.zoteroRequest = zoteroEditStub(calls);
        plugin.openItemEditDialog(item);
        await tick();
        const title = dom.get('[data-edit-field="title"]');
        const tags = dom.get('[data-edit-field="tags"]');
        const save = dom.get("[data-edit-save]");
        assert.equal(title.value, "Old Title");
        assert.equal(tags.value, "alpha, beta");
        assert.equal(save.disabled, false);
        title.value = "New Title From UI";
        tags.value = "alpha, gamma";
        save.emit("click");
        await tick();
        const patchCall = calls.find((call) => call.options && call.options.method === "PATCH");
        assert.ok(patchCall, "PATCH request sent");
        assert.equal(patchCall.path, "/users/0/items/PAPER1");
        assert.equal(patchCall.options.headers["If-Unmodified-Since-Version"], "7");
        assert.equal(patchCall.options.apiKey, "api-key");
        assert.deepEqual(patchCall.options.body, { title: "New Title From UI", tags: [{ tag: "alpha" }, { tag: "gamma" }] });
        assert.equal(plugin.library.items[0].data.title, "New Title From UI");
        assert.equal(plugin.library.items[0].version, 8);
        assert.ok(plugin.saved.some((entry) => entry.name === "library-cache.json"));
        assert.equal(plugin.homepageRefreshes.length, 1);
        assert.equal(plugin.homepageRefreshes[0].item.data.title, "New Title From UI");
        assert.equal(plugin.renders.length, 1);
        assert.ok(messages.some((message) => message.includes("已写回 Zotero")));
    } finally {
        dom.restore();
    }
});

test("edit dialog shows a version conflict on 412, keeps edits, and reloads the latest data only on request", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        plugin.zoteroRequest = zoteroEditStub(calls, { conflict: true });
        plugin.openItemEditDialog(item);
        await tick();
        const title = dom.get('[data-edit-field="title"]');
        const save = dom.get("[data-edit-save]");
        title.value = "My local edit";
        save.emit("click");
        await tick();
        assert.equal(plugin.library.items[0].data.title, "Old Title", "conflict must not mutate the local cache");
        assert.equal(plugin.homepageRefreshes.length, 0);
        const banner = dom.get("[data-edit-banner]");
        assert.equal(banner.hidden, false);
        assert.match(banner.innerHTML, /已被修改/);
        assert.equal(save.disabled, false);
        assert.equal(title.value, "My local edit", "user input is preserved after a conflict");
        assert.equal(plugin.saved.length, 0);
    } finally {
        dom.restore();
    }
});

test("edit dialog reload after conflict fetches fresh fields and version", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        let getCount = 0;
        const baseStub = zoteroEditStub(calls, { conflict: true });
        plugin.zoteroRequest = async (path, options = {}) => {
            if (path === "/users/0/items/PAPER1" && !options.method) {
                getCount += 1;
                if (getCount >= 2) {
                    const fresh = baseItem({ title: "Server Title" });
                    fresh.version = 11;
                    calls.push({ freshGet: true });
                    return { data: fresh };
                }
            }
            return baseStub(path, options);
        };
        plugin.openItemEditDialog(item);
        await tick();
        dom.get('[data-edit-field="title"]').value = "My local edit";
        dom.get("[data-edit-save]").emit("click");
        await tick();
        assert.match(dom.get("[data-edit-banner]").innerHTML, /已被修改/);
        dom.get("[data-edit-reload]").emit("click");
        await tick();
        assert.equal(dom.get('[data-edit-field="title"]').value, "Server Title");
        assert.equal(dom.get("[data-edit-banner]").hidden, true);
        // 再次保存会带上服务器最新版本 11
        dom.get('[data-edit-field="title"]').value = "Server Title v2";
        dom.get("[data-edit-save]").emit("click");
        await tick();
        const patches = calls.filter((call) => call.options && call.options.method === "PATCH");
        assert.equal(patches.length, 2);
        assert.equal(patches[1].options.headers["If-Unmodified-Since-Version"], "11");
    } finally {
        dom.restore();
    }
});

test("edit dialog shows a clear error on write failure without losing form input or cached data", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        plugin.zoteroRequest = zoteroEditStub(calls, { failPatch: true });
        plugin.openItemEditDialog(item);
        await tick();
        const title = dom.get('[data-edit-field="title"]');
        title.value = "Keep me on failure";
        dom.get("[data-edit-save]").emit("click");
        await tick();
        const banner = dom.get("[data-edit-banner]");
        assert.equal(banner.hidden, false);
        assert.match(banner.className, /banner--error/);
        assert.match(banner.innerHTML, /写回 Zotero 失败/);
        assert.match(banner.innerHTML, /HTTP 500/);
        assert.equal(title.value, "Keep me on failure");
        assert.equal(plugin.library.items[0].data.title, "Old Title");
        assert.equal(plugin.saved.length, 0);
        assert.equal(dom.get("[data-edit-save]").disabled, false);
    } finally {
        dom.restore();
    }
});

test("delete dialog requires the checkbox and the exact title; unconfirmed clicks and cancel change nothing", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        plugin.library.itemObjects = { PAPER1: item };
        plugin.bindings["server:PAPER1"] = { serverID: "server", itemKey: "PAPER1", parentDocId: "homeDoc", noteDocId: "noteDoc" };
        plugin.zoteroRequest = async (path, options = {}) => { calls.push({ path, options }); return { data: { ...item, version: 7 } }; };
        plugin.openDeleteItemDialog(item);
        await tick();
        const check = dom.get("[data-delete-confirm-check]");
        const titleInput = dom.get("[data-delete-confirm-title]");
        const confirm = dom.get("[data-delete-confirm-button]");
        assert.equal(confirm.disabled, true);
        confirm.emit("click");
        await tick();
        assert.equal(calls.length, 0, "no DELETE before confirmation");
        check.checked = true;
        check.emit("change");
        assert.equal(confirm.disabled, true, "still needs the exact title");
        titleInput.value = "Wrong";
        titleInput.emit("input");
        assert.equal(confirm.disabled, true);
        confirm.emit("click");
        await tick();
        assert.equal(calls.length, 0, "unconfirmed click is ignored even if emitted directly");
        titleInput.value = "  Old Title  ";
        titleInput.emit("input");
        assert.equal(confirm.disabled, false);
        titleInput.value = "Old Title!";
        titleInput.emit("input");
        assert.equal(confirm.disabled, true);
        dom.get("[data-delete-cancel]").emit("click");
        await tick();
        assert.equal(calls.length, 0);
        assert.equal(plugin.library.items.length, 1);
        assert.equal(plugin.bindings["server:PAPER1"].stale, undefined);
        assert.equal(plugin.saved.length, 0);
        assert.equal(plugin.requests.length, 0);
    } finally {
        dom.restore();
    }
});

test("confirmed delete sends DELETE with the version header and never deletes SiYuan documents", async () => {
    const dom = installFakeDialogDom();
    try {
        const calls = [];
        const plugin = makeEditPlugin();
        const item = baseItem();
        item.attachments = [];
        plugin.library.items = [item];
        plugin.library.itemObjects = {
            PAPER1: item,
            ATTACH1: { key: "ATTACH1", data: { key: "ATTACH1", itemType: "attachment", parentItem: "PAPER1" } },
            NOTE1: { key: "NOTE1", data: { key: "NOTE1", itemType: "note", parentItem: "PAPER1" } },
            OTHER1: { key: "OTHER1", data: { key: "OTHER1", itemType: "journalArticle" } }
        };
        plugin.bindings["server:PAPER1"] = { serverID: "server", itemKey: "PAPER1", parentDocId: "homeDoc", noteDocId: "noteDoc" };
        plugin.attachmentLedger = { version: 1, entries: {} };
        plugin.request = async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") {
                if (String(payload.stmt).includes("custom-zotero-home")) return [{ block_id: "homeBlock1" }];
                return [];
            }
            return null;
        };
        plugin.zoteroRequest = async (path, options = {}) => {
            calls.push({ path, options });
            if (path === "/users/0/items/PAPER1" && !options.method) return { data: { ...item, version: 12 } };
            if (path === "/users/0/items/PAPER1" && options.method === "DELETE") return { data: null };
            return { data: "" };
        };
        plugin.openDeleteItemDialog(item);
        await tick();
        dom.get("[data-delete-confirm-check]").checked = true;
        dom.get("[data-delete-confirm-title]").value = "Old Title";
        dom.get("[data-delete-confirm-button]").emit("click");
        await tick();
        const del = calls.find((call) => call.options && call.options.method === "DELETE");
        assert.ok(del, "DELETE request sent");
        assert.equal(del.path, "/users/0/items/PAPER1");
        assert.equal(del.options.headers["If-Unmodified-Since-Version"], "12");
        assert.equal(del.options.apiKey, "api-key");
        assert.equal(plugin.library.items.length, 0);
        assert.equal(Object.hasOwn(plugin.library.itemObjects, "PAPER1"), false);
        assert.equal(Object.hasOwn(plugin.library.itemObjects, "ATTACH1"), false);
        assert.equal(Object.hasOwn(plugin.library.itemObjects, "NOTE1"), false);
        assert.ok(plugin.library.itemObjects.OTHER1, "other items stay cached");
        assert.equal(plugin.bindings["server:PAPER1"].parentDocId, "homeDoc");
        assert.equal(plugin.bindings["server:PAPER1"].noteDocId, "noteDoc");
        assert.equal(plugin.bindings["server:PAPER1"].stale, true);
        assert.equal(plugin.bindings["server:PAPER1"].zoteroDeleted, true);
        const cacheSave = plugin.saved.find((entry) => entry.name === "library-cache.json");
        assert.ok(cacheSave);
        const bindingSave = plugin.saved.find((entry) => entry.name === "bindings.json");
        assert.ok(bindingSave);
        const updates = plugin.requests.filter((entry) => entry.path === "/api/block/updateBlock");
        assert.equal(updates.length, 1);
        assert.equal(updates[0].payload.id, "homeBlock1");
        assert.match(updates[0].payload.data, /Zotero 条目已删除/);
        assert.match(updates[0].payload.data, /Old Title/);
        for (const entry of plugin.requests) {
            assert.notEqual(entry.payload?.id, "noteDoc", "note page untouched");
            assert.notEqual(entry.path, "/api/block/deleteBlock");
            assert.notEqual(entry.path, "/api/filetree/deleteDoc");
            assert.notEqual(entry.path, "/api/filetree/removeDoc");
        }
        assert.equal(plugin.renders.length, 1);
        assert.ok(messages.some((message) => message.includes("已永久删除 Zotero 条目")));
    } finally {
        dom.restore();
    }
});

test("delete conflict on 412 keeps the dialog open, item cache and bindings intact", async () => {
    const dom = installFakeDialogDom();
    try {
        const plugin = makeEditPlugin();
        const item = baseItem();
        plugin.library.items = [item];
        plugin.bindings["server:PAPER1"] = { serverID: "server", itemKey: "PAPER1", parentDocId: "homeDoc", noteDocId: "noteDoc" };
        let deleteCalls = 0;
        plugin.zoteroRequest = async (path, options = {}) => {
            if (!options.method) return { data: { ...item, version: 9 } };
            deleteCalls += 1;
            const error = new Error("Precondition failed");
            error.status = 412;
            throw error;
        };
        plugin.openDeleteItemDialog(item);
        await tick();
        dom.get("[data-delete-confirm-check]").checked = true;
        dom.get("[data-delete-confirm-title]").value = "Old Title";
        dom.get("[data-delete-confirm-button]").emit("click");
        await tick();
        assert.equal(plugin.library.items.length, 1);
        assert.equal(plugin.bindings["server:PAPER1"].stale, undefined);
        const banner = dom.get("[data-delete-banner]");
        assert.equal(banner.hidden, false);
        assert.match(banner.innerHTML, /已被修改/);
        const confirm = dom.get("[data-delete-confirm-button]");
        assert.equal(confirm.disabled, true, "412 blocks the confirm button until the dialog is reopened");
        confirm.emit("click");
        await tick();
        assert.equal(deleteCalls, 1, "blocked button sends no further DELETE requests");
        assert.equal(plugin.saved.length, 0);
    } finally {
        dom.restore();
    }
});

test("homepage default template and zotero-notes link expose the edit entry", async () => {
    const plugin = makeEditPlugin();
    const item = baseItem();
    plugin.library.items = [item];
    plugin.zoteroRequest = async () => ({ data: "" });
    const markdown = await plugin.homepageMarkdown(item, "noteDoc");
    assert.match(markdown, /\[编辑条目\]\(zotero-notes:\/\/edit\?item=PAPER1\)/);
    const opened = [];
    plugin.openItemEditDialog = (target) => { opened.push(target.key); return null; };
    plugin.runDetached = (operation) => Promise.resolve().then(operation);
    assert.equal(plugin.handlePluginLink("zotero-notes://edit?item=PAPER1"), true);
    await tick();
    assert.deepEqual(opened, ["PAPER1"]);
    messages.length = 0;
    assert.equal(plugin.handlePluginLink("zotero-notes://edit?item=MISSING"), false);
    assert.ok(messages.some((message) => message.includes("没有找到对应的 Zotero 文献")));
});

test("related dialog lists a remove button for manual relations and removes them", async () => {
    const dom = installFakeDialogDom();
    try {
        const saved = [];
        let removed = null;
        const refreshed = [];
        const candidates = [
            { key: "B", types: ["manual"], score: 100, shared: { authors: [], tags: [], collections: [] }, item: baseItem({ title: "Paper B" }) }
        ];
        const itemA = baseItem();
        const itemB = baseItem({ title: "Paper B" });
        itemB.key = "B";
        itemB.data.key = "B";
        const plugin = makePlugin({
            library: { serverID: "server", collections: [], items: [itemA, itemB], importedAt: 1 },
            relatedManual: { "server:PAPER1": ["B"], "server:B": ["PAPER1"] },
            recoveryRequired: new Set(),
            relatedCandidates: async () => candidates,
            refreshRelated: async (target) => { refreshed.push(target.key); return { status: "refreshed" }; },
            saveData: async (name, data) => { saved.push({ name, data }); },
            reportFailure: (error) => { throw error; }
        });
        plugin.settings = plugin.normalizeSettings({});
        const originalRemove = plugin.removeManualRelation.bind(plugin);
        plugin.removeManualRelation = async (itemKey, targetKey) => { removed = [itemKey, targetKey]; return originalRemove(itemKey, targetKey); };
        plugin.openRelatedDialog(plugin.library.items[0]);
        await tick();
        const list = dom.get("[data-related-list]");
        assert.equal(list.children.length, 1);
        const row = list.children[0];
        const button = row.children.find((child) => String(child.className).includes("relation-remove"));
        assert.ok(button, "remove relation button rendered");
        assert.equal(button.textContent, plugin.t("relatedRemove"));
        button.emit("click");
        await tick();
        assert.deepEqual(removed, ["PAPER1", "B"]);
        assert.deepEqual(plugin.relatedManual, {});
        assert.deepEqual(refreshed.sort(), ["B", "PAPER1"]);
        assert.ok(messages.some((message) => message.includes("已移除关联")));
    } finally {
        dom.restore();
    }
});

test("undo restores the edited citation block, the bibliography block and document citation attributes", async () => {
    const plugin = makePlugin({
        library: { serverID: "server", collections: [], items: [baseItem()], importedAt: 1 },
        bindings: {},
        relatedManual: {},
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/block/getBlockKramdown") {
                if (payload.id === "block1") return { kramdown: "old [1](zotero://select/library/items/PAPER1)" };
                if (payload.id === "bib1") return { kramdown: "old bibliography block" };
                return { kramdown: "" };
            }
            if (path === "/api/query/sql") {
                if (String(payload.stmt).includes("custom-zotero-bib")) return [{ block_id: "bib1" }];
                return [];
            }
            if (path === "/api/attr/getBlockAttrs") {
                return { [ATTR_CITES]: '[{"key":"PAPER1"}]', [ATTR_STYLE]: "ieee", [ATTR_BIBSNAP]: '{"1":"old"}' };
            }
            return {};
        }
    });
    plugin.requests = [];
    plugin.citationUndo = new Map();
    const changed = await plugin.patchCitationAt({ docId: "doc1", blockId: "block1", keys: ["PAPER1"] }, () => ({ remove: true }));
    assert.equal(changed, true);
    const entry = plugin.citationUndo.get("doc1")[0];
    assert.deepEqual(entry.attrs, {
        [ATTR_CITES]: '[{"key":"PAPER1"}]',
        [ATTR_STYLE]: "ieee",
        [ATTR_BIBSNAP]: '{"1":"old"}'
    });
    assert.deepEqual(entry.bibBlock, { id: "bib1", kramdown: "old bibliography block" });
    plugin.requests.length = 0;
    messages.length = 0;
    await plugin.undoLastCitation();
    const updates = plugin.requests.filter((item) => item.path === "/api/block/updateBlock");
    assert.equal(updates.length, 2, "both edited block and bibliography block are rolled back");
    assert.equal(updates[0].payload.id, "block1");
    assert.equal(updates[0].payload.data, "old [1](zotero://select/library/items/PAPER1)");
    assert.equal(updates[1].payload.id, "bib1");
    assert.equal(updates[1].payload.data, "old bibliography block");
    const attrsWrite = plugin.requests.find((item) => item.path === "/api/attr/setBlockAttrs");
    assert.ok(attrsWrite);
    assert.equal(attrsWrite.payload.id, "doc1");
    assert.equal(attrsWrite.payload.attrs[ATTR_CITES], '[{"key":"PAPER1"}]');
    assert.ok(messages.some((message) => message.includes("回滚 2 个块")));
});

test("progress auto-sync rewrites the managed homepage block so 更新于 and read rows refresh", async () => {
    const plugin = makePlugin({
        library: { serverID: "server", collections: [], items: [], importedAt: 0 },
        bindings: {},
        readingState: {},
        readFilter: "all",
        selectedItems: new Set(),
        recoveryRequired: new Set(),
        attachmentLedger: { version: 1, entries: {} },
        saveData: async () => {},
        request: async (path, payload) => {
            plugin.requests.push({ path, payload });
            if (path === "/api/query/sql") {
                if (String(payload.stmt).includes("custom-zotero-home")) return [{ block_id: "homeBlock1" }];
                return [];
            }
            return {};
        }
    });
    plugin.settings = plugin.normalizeSettings({});
    plugin.requests = [];
    const item = baseItem();
    item.attachments = [{ key: "PDF1", data: { key: "PDF1", itemType: "attachment", contentType: "application/pdf", filename: "PDF1.pdf", lastRead: 10 } }];
    plugin.library.items = [item];
    plugin.bindings["server:PAPER1"] = { serverID: "server", itemKey: "PAPER1", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.zoteroRequest = async (url) => {
        if (url === "/users/0/settings") return { data: { lastPageIndex_u_PDF1: { value: 49 } } };
        if (url.endsWith("/fulltext")) return { data: { totalPages: 100 } };
        return { data: "" };
    };
    const result = await plugin.syncReadingProgress("PAPER1");
    assert.equal(result.status, "updated");
    const update = plugin.requests.find((entry) => entry.path === "/api/block/updateBlock");
    assert.ok(update, "homepage managed block is rewritten after progress changes");
    assert.equal(update.payload.id, "homeBlock1");
    assert.match(update.payload.data, /更新于/);
    assert.match(update.payload.data, /阅读状态：\*\*  在读/);
    assert.match(update.payload.data, /阅读进度：\*\*  50%/);
    assert.equal(plugin.requests.some((entry) => entry.payload?.id === "noteDoc"), false);
});

test("loading an item falls back to the built-in field list when itemTypeFields is unavailable", async () => {
    const calls = [];
    const plugin = makeEditPlugin();
    plugin.zoteroRequest = zoteroEditStub(calls, { fieldsError: true });
    const loaded = await plugin.loadItemForEdit({ key: "PAPER1", version: 7 });
    assert.equal(loaded.version, 7);
    assert.ok(loaded.fields.some((spec) => spec.key === "title"));
    assert.ok(loaded.fields.some((spec) => spec.key === "publicationTitle"));
    assert.ok(loaded.fields.some((spec) => spec.key === "creators"));
    assert.ok(loaded.fields.some((spec) => spec.key === "tags"));
});
