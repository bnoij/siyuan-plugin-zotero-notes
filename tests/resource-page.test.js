const test = require("node:test");
const assert = require("node:assert/strict");
const {
    makePlugin,
    remoteItem,
    setDialogFactory,
    openedDocuments
} = require("./helpers/load-plugin.js");

function makeNode(tag) {
    const handlers = {};
    const node = {
        tagName: String(tag || "div").toUpperCase(),
        className: "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        checked: false,
        value: "",
        type: "",
        title: "",
        placeholder: "",
        dataset: {},
        attributes: {},
        children: [],
        style: {},
        classList: {
            add(name) {
                const list = String(node.className || "").split(/\s+/).filter(Boolean);
                if (!list.includes(name)) list.push(name);
                node.className = list.join(" ");
            },
            contains(name) {
                return String(node.className || "").split(/\s+/).includes(name);
            }
        },
        setAttribute(name, value) { node.attributes[name] = String(value); },
        getAttribute(name) { return node.attributes[name]; },
        append(...children) { node.children.push(...children); },
        replaceChildren(...children) { node.children = children.slice(); },
        addEventListener(type, handler) { (handlers[type] ||= []).push(handler); },
        handlers,
        emit(type) {
            (handlers[type] || []).forEach((handler) => handler({ target: node, preventDefault() {}, stopPropagation() {}, button: 0 }));
        }
    };
    return node;
}

function findAll(node, predicate, out = []) {
    if (!node || typeof node !== "object") return out;
    if (predicate(node)) out.push(node);
    (node.children || []).forEach((child) => findAll(child, predicate, out));
    return out;
}

function findOne(node, predicate) {
    return findAll(node, predicate)[0] || null;
}

function installTreeDom() {
    const previousDocument = globalThis.document;
    const records = [];
    globalThis.document = {
        createElement: (tag) => makeNode(tag),
        createElementNS: (namespace, tag) => makeNode(tag),
        querySelector: () => null,
        querySelectorAll: () => []
    };
    setDialogFactory((options) => {
        const host = makeNode("div");
        host.className = "b3-dialog__content";
        const container = makeNode("div");
        container.className = "b3-dialog__container";
        const map = new Map();
        const get = (selector) => {
            if (!map.has(selector)) map.set(selector, makeNode("div"));
            return map.get(selector);
        };
        const element = {
            className: "",
            dataset: {},
            classList: {
                add(name) {
                    const list = String(element.className || "").split(/\s+/).filter(Boolean);
                    if (!list.includes(name)) list.push(name);
                    element.className = list.join(" ");
                }
            },
            querySelector(selector) {
                if (selector === ".b3-dialog__content") return host;
                if (selector === ".b3-dialog__container") return container;
                if (selector === ".b3-dialog__action") return null;
                return get(selector);
            },
            querySelectorAll: () => []
        };
        const record = { host, container, options, get, element };
        records.push(record);
        return element;
    });
    return {
        last() { return records.at(-1); },
        records,
        restore() {
            setDialogFactory(null);
            globalThis.document = previousDocument;
        }
    };
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function makeAttachment(key, extra = {}) {
    return {
        key,
        data: {
            key,
            itemType: "attachment",
            title: key + ".pdf",
            filename: key + ".pdf",
            contentType: "application/pdf",
            linkMode: "imported_file",
            ...extra
        }
    };
}

function makeResourcePlugin() {
    const plugin = makePlugin({
        notify: (message, timeout) => { plugin.notifications.push({ message, timeout }); return "toast"; },
        reportFailure: (error) => { plugin.failures.push(error); },
        request: async () => null,
        zoteroRequest: async () => ({ data: [] }),
        saveData: async () => {}
    });
    plugin.settings = plugin.normalizeSettings({});
    plugin.notifications = [];
    plugin.failures = [];
    plugin.attachmentLedger = {
        entries: {
            "server:PAPER1:ATT1": {
                assetPath: "assets/papers/ATT1.pdf",
                filename: "ATT1.pdf",
                translation: true
            }
        }
    };
    const paper1 = remoteItem("PAPER1");
    paper1.data.title = "Alpha Paper";
    paper1.data.date = "2024";
    paper1.attachments = [
        makeAttachment("ATT1", { filename: "ATT1.pdf", title: "ATT1.pdf" }),
        makeAttachment("ATT2", { filename: "ATT2.pdf", title: "ATT2.pdf" }),
        { key: "LINK1", data: { key: "LINK1", itemType: "attachment", title: "Link Only", filename: "Link Only", linkMode: "linked_url" } }
    ];
    const paper2 = remoteItem("PAPER2");
    paper2.data.title = "Beta Paper";
    paper2.data.date = "2023";
    const paper3 = remoteItem("PAPER3");
    paper3.data.title = "Gamma Paper";
    paper3.data.date = "2022";
    paper3.attachments = [makeAttachment("ATT3")];
    plugin.library = { serverID: "server", collections: [], items: [paper1, paper2, paper3], importedAt: 1 };
    plugin.bindings = {
        "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "home1", noteDocId: "note1" },
        "server:PAPER2": { serverID: "server", itemKey: "PAPER2", parentDocId: "home2", noteDocId: "" },
        "server:MISSING": { serverID: "server", itemKey: "MISSING", parentDocId: "home3", noteDocId: "", path: "Missing Paper", zoteroDeleted: true }
    };
    plugin.readingState = {
        "server:PAPER1": { status: "reading", progress: 42 },
        "server:PAPER3": { status: "read", progress: 100 }
    };
    plugin.attachmentLoadCount = 0;
    const ledgerData = plugin.attachmentLedgerData.bind(plugin);
    plugin.attachmentLedgerData = async () => {
        plugin.attachmentLoadCount += 1;
        return ledgerData();
    };
    return plugin;
}

function uiHelpers(host) {
    return {
        tab: (id) => findOne(host, (node) => node.dataset?.resourceTab === id),
        panel: (id) => findOne(host, (node) => node.dataset?.resourcePanel === id),
        list: (id) => findOne(host, (node) => node.dataset?.resourceList === id),
        rows: (id) => findAll(host, (node) => String(node.className || "").includes("__resource-row") && node.dataset && (id !== "items" || node.dataset.itemKey))
            .filter((node) => {
                if (id === "items") return findOne(host, (p) => p === node);
                return true;
            }),
        checks: (id) => findAll(host, (node) => node.dataset?.resourceCheck === id),
        action: (id, action) => findOne(host, (node) => node.dataset?.resourceAction === action && findOne(uiHelpers(host).panel(id), (p) => p === node)),
        selected: (id) => findOne(host, (node) => node.dataset?.resourceSelected === id),
        selectAll: (id) => findOne(host, (node) => node.dataset?.resourceSelectAll === id),
        selectClear: (id) => findOne(host, (node) => node.dataset?.resourceSelectClear === id),
        progress: (id) => findOne(host, (node) => node.dataset?.resourceProgress === id),
        search: () => findOne(host, (node) => node.type === "search"),
        filter: () => findOne(host, (node) => node.tagName === "SELECT"),
        count: (id) => findAll(host, (node) => String(node.className || "").includes("__resource-count") && findOne(uiHelpers(host).tab(id), (p) => p === node))[0] || null
    };
}

function listRows(host, panelId) {
    const list = uiHelpers(host).list(panelId);
    return findAll(list, (node) => String(node.className || "").split(/\s+/).includes("siyuan-plugin-zotero-notes__resource-row"));
}

function panelAction(host, panelId, action) {
    const panel = uiHelpers(host).panel(panelId);
    return findOne(panel, (node) => node.dataset?.resourceAction === action);
}

test("resourceAttachmentRows lists Zotero attachments with imported, pending and link-only states", async () => {
    const plugin = makeResourcePlugin();
    const rows = await plugin.resourceAttachmentRows();
    assert.deepEqual(rows.map((row) => row.key), ["PAPER1:ATT1", "PAPER1:ATT2", "PAPER1:LINK1", "PAPER3:ATT3"]);
    const imported = rows[0];
    assert.equal(imported.imported, true);
    assert.equal(imported.assetPath, "assets/papers/ATT1.pdf");
    assert.equal(imported.isFile, true);
    assert.equal(imported.translated, true);
    assert.equal(imported.itemTitle, "Alpha Paper");
    assert.equal(rows[1].imported, false);
    assert.equal(rows[1].isFile, true);
    assert.equal(rows[2].isFile, false, "URL link attachments cannot be imported as files");
    assert.equal(rows[3].imported, false);
    assert.equal(rows[3].itemKey, "PAPER3");
});

test("resourceNoteRows lists homepage and note documents per binding with fallback titles and deletion marks", () => {
    const plugin = makeResourcePlugin();
    const rows = plugin.resourceNoteRows();
    assert.deepEqual(rows.map((row) => row.key), ["home:home1", "note:note1", "home:home2", "home:home3"]);
    assert.equal(rows[0].kind, "home");
    assert.equal(rows[0].title, "Alpha Paper");
    assert.equal(rows[1].kind, "note");
    assert.equal(rows[1].docId, "note1");
    assert.equal(rows[2].title, "Beta Paper");
    assert.equal(rows[3].title, "Missing Paper");
    assert.equal(rows[3].item, null);
    assert.equal(rows[3].deleted, true);
});

test("runResourceImportTasks reports success, skipped and failed while isolating failures", async () => {
    const plugin = makeResourcePlugin();
    const paper = plugin.library.items[0];
    const calls = [];
    plugin.importAttachmentToSiyuan = async (item, attachment) => {
        calls.push(attachment.key);
        if (attachment.key === "ATT2") throw new Error("boom");
        if (attachment.key === "ATT1") return { status: "unchanged" };
        return { status: "imported" };
    };
    const progress = [];
    const summary = await plugin.runResourceImportTasks([
        { item: paper, attachment: makeAttachment("ATT1"), label: "a" },
        { item: paper, attachment: makeAttachment("ATT2"), label: "b" },
        { item: paper, attachment: makeAttachment("ATT3"), label: "c" },
        { item: paper, attachment: null, label: "d", skip: true }
    ], (step) => progress.push(step));
    assert.deepEqual(calls, ["ATT1", "ATT2", "ATT3"], "a failure does not stop the remaining tasks");
    assert.deepEqual({ success: summary.success, skipped: summary.skipped, failed: summary.failed, total: summary.total }, { success: 1, skipped: 2, failed: 1, total: 4 });
    assert.deepEqual(progress.map((step) => step.current), [1, 2, 3, 4]);
    assert.equal(progress.at(-1).failed, 1);
});

test("runResourceImportTasks rethrows AbortError", async () => {
    const plugin = makeResourcePlugin();
    plugin.importAttachmentToSiyuan = async () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
    };
    await assert.rejects(plugin.runResourceImportTasks([{ item: plugin.library.items[0], attachment: makeAttachment("ATT1") }]), /aborted/);
});

test("resource page shows three tabs with counts, search, read filter, selection and action enablement", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        plugin.openResourcePage();
        await tick();
        assert.equal(dom.last().container.classList.contains("siyuan-plugin-zotero-notes__resource-dialog"), true, "resource dialog carries the full-bleed narrow-screen class");
        const host = dom.last().host;
        const ui = uiHelpers(host);
        assert.equal(ui.tab("items").getAttribute("aria-selected"), "true");
        assert.equal(ui.panel("items").hidden, false);
        assert.equal(ui.panel("attachments").hidden, true);
        assert.equal(ui.panel("notes").hidden, true);
        const tabs = findAll(host, (node) => node.dataset?.resourceTab);
        const counts = tabs.map((tab) => findAll(tab, (node) => String(node.className || "").includes("__resource-count"))[0].textContent);
        assert.deepEqual(counts, ["3", "4", "4"]);
        assert.equal(listRows(host, "items").length, 3);
        assert.equal(ui.selected("items").textContent, plugin.t("resourceSelected") + " 0");
        assert.equal(panelAction(host, "items", "import").disabled, true);
        assert.equal(panelAction(host, "items", "delete").disabled, true);

        ui.tab("attachments").emit("click");
        assert.equal(ui.panel("items").hidden, true);
        assert.equal(ui.panel("attachments").hidden, false);
        assert.equal(listRows(host, "attachments").length, 4);
        ui.tab("notes").emit("click");
        assert.equal(listRows(host, "notes").length, 4);
        ui.tab("items").emit("click");

        ui.selectAll("items").emit("click");
        assert.equal(ui.selected("items").textContent, plugin.t("resourceSelected") + " 3");
        assert.equal(ui.checks("items").every((box) => box.checked), true);
        assert.equal(panelAction(host, "items", "delete").disabled, false);
        assert.equal(ui.selectClear("items").disabled, false);
        ui.selectClear("items").emit("click");
        assert.equal(ui.selected("items").textContent, plugin.t("resourceSelected") + " 0");
        assert.equal(panelAction(host, "items", "import").disabled, true);

        const firstBox = ui.checks("items")[0];
        firstBox.checked = true;
        firstBox.emit("change");
        assert.equal(ui.selected("items").textContent, plugin.t("resourceSelected") + " 1");
        assert.equal(panelAction(host, "items", "refresh").disabled, false);

        const search = ui.search();
        search.value = "Beta";
        search.emit("input");
        assert.deepEqual(listRows(host, "items").map((row) => row.dataset.itemKey), ["PAPER2"]);
        search.value = "";
        search.emit("input");
        assert.equal(listRows(host, "items").length, 3);

        const filter = ui.filter();
        filter.value = "reading";
        filter.emit("change");
        assert.deepEqual(listRows(host, "items").map((row) => row.dataset.itemKey), ["PAPER1"]);
        filter.value = "read";
        filter.emit("change");
        assert.deepEqual(listRows(host, "items").map((row) => row.dataset.itemKey), ["PAPER3"]);
        filter.value = "unset";
        filter.emit("change");
        assert.deepEqual(listRows(host, "items").map((row) => row.dataset.itemKey), ["PAPER2"]);
        filter.value = "all";
        filter.emit("change");
        assert.equal(listRows(host, "items").length, 3);
    } finally {
        dom.restore();
    }
});

test("resource page batch import from items shows progress and a success/skipped/failed summary", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const calls = [];
        plugin.importAttachmentToSiyuan = async (item, attachment) => {
            calls.push(attachment.key);
            if (attachment.key === "ATT2") throw new Error("boom");
            if (attachment.key === "ATT3") return { status: "unchanged" };
            return { status: "imported" };
        };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.selectAll("items").emit("click");
        panelAction(host, "items", "import").emit("click");
        assert.equal(ui.search().disabled, true, "busy state disables search");
        await tick(50);
        assert.deepEqual(calls, ["ATT1", "ATT2", "ATT3"]);
        const progress = ui.progress("items");
        assert.equal(progress.hidden, false);
        const text = findOne(progress, (node) => String(node.className || "").includes("__resource-progress-text"));
        const summary = findOne(progress, (node) => String(node.className || "").includes("__resource-summary"));
        const fill = findOne(progress, (node) => String(node.className || "").includes("__resource-progress-fill"));
        assert.equal(text.textContent, plugin.t("resourceImportDone"));
        assert.equal(summary.textContent, `${plugin.t("resourceImportSuccess")} 1 · ${plugin.t("resourceImportSkipped")} 2 · ${plugin.t("resourceImportFailed")} 1`);
        assert.equal(fill.style.width, "100%");
        assert.match(plugin.notifications.at(-1).message, /成功 1/);
        assert.match(plugin.notifications.at(-1).message, /跳过 2/);
        assert.match(plugin.notifications.at(-1).message, /失败 1/);
        assert.equal(ui.search().disabled, false);
    } finally {
        dom.restore();
    }
});

test("starting another batch operation clears the previous import summary", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        plugin.importAttachmentToSiyuan = async () => ({ status: "imported" });
        plugin.refreshMetadata = async () => ({ status: "refreshed" });
        const deleteCalls = [];
        plugin.openDeleteItemDialog = (targets, options) => { deleteCalls.push({ targets, options }); return {}; };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.selectAll("items").emit("click");
        panelAction(host, "items", "import").emit("click");
        await tick(50);
        const progress = ui.progress("items");
        const text = findOne(progress, (node) => String(node.className || "").includes("__resource-progress-text"));
        const summary = findOne(progress, (node) => String(node.className || "").includes("__resource-summary"));
        assert.equal(progress.hidden, false);
        assert.equal(text.textContent, plugin.t("resourceImportDone"));
        assert.notEqual(summary.textContent, "");

        panelAction(host, "items", "refresh").emit("click");
        assert.equal(progress.hidden, true, "a new operation hides the old import summary immediately");
        assert.equal(text.textContent, "");
        assert.equal(summary.textContent, "");
        await tick(50);
        assert.match(plugin.notifications.at(-1).message, /刷新元数据/);
        assert.equal(progress.hidden, true);

        panelAction(host, "items", "import").emit("click");
        await tick(50);
        assert.equal(progress.hidden, false);
        panelAction(host, "items", "delete").emit("click");
        assert.equal(progress.hidden, true, "opening the delete dialog also clears the stale import summary");
        assert.equal(deleteCalls.length, 1);
        assert.equal(deleteCalls[0].targets.length, 3);
    } finally {
        dom.restore();
    }
});

test("resource page batch import from attachments skips link-only rows", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const calls = [];
        plugin.importAttachmentToSiyuan = async (item, attachment) => {
            calls.push(attachment.key);
            return { status: "imported" };
        };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.tab("attachments").emit("click");
        ui.selectAll("attachments").emit("click");
        panelAction(host, "attachments", "import").emit("click");
        await tick(50);
        assert.deepEqual(calls, ["ATT1", "ATT2", "ATT3"]);
        const progress = ui.progress("attachments");
        const summary = findOne(progress, (node) => String(node.className || "").includes("__resource-summary"));
        assert.equal(summary.textContent, `${plugin.t("resourceImportSuccess")} 3 · ${plugin.t("resourceImportSkipped")} 1 · ${plugin.t("resourceImportFailed")} 0`);
    } finally {
        dom.restore();
    }
});

test("resource page batch opens papers homepages and reports failures", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const opened = [];
        plugin.createOrOpen = async (item, options) => {
            opened.push({ key: item.key, openTarget: options?.openTarget });
            if (item.key === "PAPER2") throw new Error("open failed");
            return { status: "opened" };
        };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        const boxes = ui.checks("items");
        boxes[0].checked = true;
        boxes[0].emit("change");
        boxes[1].checked = true;
        boxes[1].emit("change");
        panelAction(host, "items", "openHome").emit("click");
        await tick(50);
        assert.deepEqual(opened, [
            { key: "PAPER1", openTarget: "home" },
            { key: "PAPER2", openTarget: "home" }
        ]);
        assert.match(plugin.notifications.at(-1).message, /1/);
        assert.equal(plugin.notifications.at(-1).message, plugin.t("resourceOpenFailed").replace("{count}", "1"));
    } finally {
        dom.restore();
    }
});

test("resource page opens note documents per binding and falls back to openTab when the item is gone", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const opened = [];
        plugin.createOrOpen = async (item, options) => {
            opened.push({ key: item.key, openTarget: options?.openTarget });
            return { status: "opened" };
        };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.tab("notes").emit("click");
        ui.selectAll("notes").emit("click");
        const before = openedDocuments.length;
        panelAction(host, "notes", "openHome").emit("click");
        await tick(50);
        assert.deepEqual(opened, [
            { key: "PAPER1", openTarget: "home" },
            { key: "PAPER2", openTarget: "home" }
        ], "home and note documents of one binding are opened once per paper");
        assert.equal(openedDocuments.length, before + 1);
        assert.deepEqual(openedDocuments.at(-1).doc, { id: "home3" });
    } finally {
        dom.restore();
    }
});

test("resource page refresh refreshes selected items quietly and summarizes the result", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const refreshed = [];
        plugin.refreshMetadata = async (item, options) => {
            refreshed.push({ key: item.key, notify: options?.notify });
            if (item.key === "PAPER1") return { status: "refreshed" };
            if (item.key === "PAPER2") return { status: "skipped" };
            return { status: "failed" };
        };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.selectAll("items").emit("click");
        panelAction(host, "items", "refresh").emit("click");
        await tick(50);
        assert.deepEqual(refreshed, [
            { key: "PAPER1", notify: false },
            { key: "PAPER2", notify: false },
            { key: "PAPER3", notify: false }
        ]);
        assert.equal(plugin.notifications.at(-1).message, plugin.t("resourceRefreshSummary").replace("{success}", "1").replace("{skipped}", "1").replace("{failed}", "1"));
    } finally {
        dom.restore();
    }
});

test("resource page read status and delete actions delegate to the existing dialogs with selected keys", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        let readCall = null;
        let deleteCall = null;
        plugin.openReadingStateDialog = (targets, options) => { readCall = { targets, options }; return {}; };
        plugin.openDeleteItemDialog = (targets, options) => { deleteCall = { targets, options }; return {}; };
        plugin.openResourcePage();
        await tick();
        const host = dom.last().host;
        const ui = uiHelpers(host);
        ui.selectAll("items").emit("click");
        panelAction(host, "items", "setRead").emit("click");
        assert.deepEqual(readCall.targets, ["PAPER1", "PAPER2", "PAPER3"]);
        assert.equal(typeof readCall.options.onSaved, "function");
        const loadsBefore = plugin.attachmentLoadCount;
        readCall.options.onSaved();
        await tick();
        assert.ok(plugin.attachmentLoadCount > loadsBefore, "saved reading state reloads the resource rows");

        panelAction(host, "items", "delete").emit("click");
        assert.deepEqual(deleteCall.targets.map((item) => item.key), ["PAPER1", "PAPER2", "PAPER3"]);
        assert.equal(typeof deleteCall.options.onDeleted, "function");
        const loadsBeforeDelete = plugin.attachmentLoadCount;
        deleteCall.options.onDeleted();
        await tick();
        assert.ok(plugin.attachmentLoadCount > loadsBeforeDelete, "deleting reloads the resource rows");
    } finally {
        dom.restore();
    }
});

test("batch delete requires the checkbox and the exact phrase before sending any DELETE", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const deletedCalls = [];
        plugin.deleteItemFromZotero = async (entry) => {
            deletedCalls.push(entry.key);
            return { status: "deleted" };
        };
        const item1 = plugin.library.items[0];
        const item2 = plugin.library.items[1];
        const onDeleted = [];
        const dialog = plugin.openDeleteItemDialog([item1, item2], { onDeleted: (payload) => onDeleted.push(payload) });
        await tick();
        const record = dom.last();
        assert.match(record.options.content, /data-delete-target-list/);
        assert.match(record.options.content, /Alpha Paper/);
        assert.match(record.options.content, /Beta Paper/);
        assert.match(record.options.content, /永久删除 2 个条目/);
        const check = record.get("[data-delete-confirm-check]");
        const titleInput = record.get("[data-delete-confirm-title]");
        const confirm = record.get("[data-delete-confirm-button]");
        assert.equal(confirm.disabled, true);
        confirm.emit("click");
        await tick();
        assert.equal(deletedCalls.length, 0);
        check.checked = true;
        check.emit("change");
        assert.equal(confirm.disabled, true, "checkbox alone is not enough");
        titleInput.value = "永久删除 2 个";
        titleInput.emit("input");
        assert.equal(confirm.disabled, true, "partial phrase is rejected");
        titleInput.value = "永久删除 2 个条目";
        titleInput.emit("input");
        assert.equal(confirm.disabled, false);
        confirm.emit("click");
        await tick(50);
        assert.deepEqual(deletedCalls, ["PAPER1", "PAPER2"]);
        assert.equal(onDeleted.length, 1);
        assert.deepEqual(onDeleted[0].keys, ["PAPER1", "PAPER2"]);
        assert.equal(plugin.notifications.at(-1).message, plugin.t("deleteBatchDeleted").replace("{count}", "2"));
        assert.equal(dialog.options.title, plugin.t("deleteItemTitle"));
    } finally {
        dom.restore();
    }
});

test("batch delete stops on a 412, reports partial progress, and keeps the confirm button disabled", async () => {
    const dom = installTreeDom();
    try {
        const plugin = makeResourcePlugin();
        const deletedCalls = [];
        plugin.deleteItemFromZotero = async (entry) => {
            deletedCalls.push(entry.key);
            if (entry.key === "PAPER2") {
                const error = new Error("Precondition failed");
                error.status = 412;
                throw error;
            }
            return { status: "deleted" };
        };
        const item1 = plugin.library.items[0];
        const item2 = plugin.library.items[1];
        const onDeleted = [];
        plugin.openDeleteItemDialog([item1, item2], { onDeleted: (payload) => onDeleted.push(payload) });
        await tick();
        const record = dom.last();
        const check = record.get("[data-delete-confirm-check]");
        const titleInput = record.get("[data-delete-confirm-title]");
        const confirm = record.get("[data-delete-confirm-button]");
        const targetCount = record.get("[data-delete-target-count]");
        const targetList = record.get("[data-delete-target-list]");
        const checkLabel = record.get("[data-delete-confirm-check-label]");
        const titleLabel = record.get("[data-delete-confirm-title-label]");
        const row1 = makeNode("li");
        row1.dataset.deleteTargetKey = "PAPER1";
        row1.textContent = "Alpha Paper PAPER1";
        const row2 = makeNode("li");
        row2.dataset.deleteTargetKey = "PAPER2";
        row2.textContent = "Beta Paper PAPER2";
        targetList.children = [row1, row2];
        check.checked = true;
        check.emit("change");
        titleInput.value = "永久删除 2 个条目";
        titleInput.emit("input");
        confirm.emit("click");
        await tick(50);
        assert.deepEqual(deletedCalls, ["PAPER1", "PAPER2"]);
        assert.equal(onDeleted.length, 1);
        assert.deepEqual(onDeleted[0].keys, ["PAPER1"]);
        const banner = record.get("[data-delete-banner]");
        assert.equal(banner.hidden, false);
        assert.match(banner.innerHTML, /部分删除未完成/);
        assert.match(banner.innerHTML, /已删除 1 个条目/);
        assert.match(banner.innerHTML, /Beta Paper/);
        assert.match(banner.innerHTML, /PAPER2/);
        assert.match(banner.innerHTML, /已被修改/);
        assert.equal(targetList.children.length, 1, "deleted items are removed from the dialog list");
        assert.equal(targetList.children[0].dataset.deleteTargetKey, "PAPER2");
        assert.equal(targetCount.textContent, plugin.t("deleteBatchTarget").replace("{count}", "1"));
        assert.equal(checkLabel.textContent, plugin.t("deleteBatchConfirmCheck").replace("{count}", "1"));
        assert.equal(titleLabel.textContent, plugin.t("deleteBatchConfirmTitleLabel").replace("{phrase}", "永久删除 1 个条目"));
        assert.equal(titleInput.value, "");
        assert.equal(titleInput.getAttribute("placeholder"), "永久删除 1 个条目");
        assert.equal(check.checked, false);
        assert.equal(confirm.disabled, true);
        assert.equal(confirm.textContent, plugin.t("deleteConfirmButton"));
        assert.equal(plugin.failures.length, 0, "partial failure reports one combined message instead of a conflicting operation-failed toast");
        assert.match(plugin.notifications.at(-1).message, /已删除 1 个条目/);
        assert.match(plugin.notifications.at(-1).message, /Beta Paper/);
        assert.match(plugin.notifications.at(-1).message, /PAPER2/);
        assert.match(plugin.notifications.at(-1).message, /已被修改/);
        confirm.emit("click");
        await tick();
        assert.deepEqual(deletedCalls, ["PAPER1", "PAPER2"], "a blocked batch confirm sends no further requests");
    } finally {
        dom.restore();
    }
});

test("resource page is reachable from the Dock more menu and the command palette", async () => {
    const plugin = makeResourcePlugin();
    const opened = [];
    plugin.openResourcePage = () => { opened.push("resource"); return null; };
    const model = plugin.dockActionModel(plugin.library.items[0], { parentDocId: "home1", noteDocId: "note1" });
    const entry = model.secondary[0];
    assert.equal(entry.label, plugin.t("resourcePage"));
    assert.equal(entry.icon, "iconFiles");
    assert.equal(entry.disabled, false);
    entry.onClick();
    await tick();
    assert.deepEqual(opened, ["resource"]);
    const commands = [];
    plugin.addCommand = (command) => commands.push(command);
    plugin.registerDocumentMenus = () => {};
    plugin.registerInteractionCommands();
    const command = commands.find((candidate) => candidate.langKey === "resourcePage");
    assert.ok(command, "resourcePage command is registered");
    command.callback();
    await tick();
    assert.deepEqual(opened, ["resource", "resource"]);
});
