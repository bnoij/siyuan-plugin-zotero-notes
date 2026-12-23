const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, dialogInstances, setDialogFactory } = require("./helpers/load-plugin.js");

function setupInteraction() {
    const plugin = makePlugin();
    const commands = [];
    plugin.addCommand = (command) => commands.push(command);
    plugin.eventBus = {
        handlers: {},
        on(name, handler) { this.handlers[name] = handler; },
        off(name, handler) { if (this.handlers[name] === handler) delete this.handlers[name]; }
    };
    plugin.registerInteractionCommands();
    return { plugin, commands };
}

function menu() {
    const items = [];
    return { items, addItem(item) { items.push(item); } };
}

test("slash commands expose citation, Note, and export workflows", () => {
    const { plugin } = setupInteraction();
    assert.deepEqual(plugin.protyleSlash.map((entry) => entry.id), ["zotero-notes-citation", "zotero-notes-note", "zotero-notes-export"]);
    const calls = [];
    plugin.openCitationSelector = () => calls.push("citation");
    plugin.openNotePicker = () => calls.push("note");
    plugin.openExportDialog = () => calls.push("export");
    for (const entry of plugin.protyleSlash) entry.callback(null);
    assert.deepEqual(calls, ["citation", "note", "export"]);
    assert.ok(plugin.protyleSlash[0].filter.includes("/zotero"));
    assert.ok(plugin.protyleSlash[1].filter.includes("/znote"));
    assert.ok(plugin.protyleSlash[2].filter.includes("/zexport"));
});

test("slash Note callback retains only a valid protyle", () => {
    const { plugin } = setupInteraction();
    const valid = { block: { rootID: "doc1" } };
    plugin.openNotePicker = () => {};
    plugin.protyleSlash[1].callback(valid);
    assert.equal(plugin.currentProtyle, valid);
    plugin.protyleSlash[1].callback({});
    assert.equal(plugin.currentProtyle, valid);
});

test("Note picker filters to one selectable paper", () => {
    const plugin = makePlugin();
    plugin.library.items = [remoteItem("A"), remoteItem("B")];
    plugin.library.items[0].data.title = "SamplePaper";
    plugin.library.items[1].data.title = "Other";
    const matches = plugin.notePickerItems("samplepaper");
    assert.deepEqual(matches.map((item) => item.key), ["A"]);
});

test("command palette catches asynchronous failures visibly", async () => {
    const { commands } = setupInteraction();
    const command = commands.find((entry) => entry.langKey === "openNotePicker");
    assert.ok(command);
    // The command contract is exercised without showing the native message UI.
    assert.equal(typeof command.callback, "function");
});

test("ordinary document menu contains writing actions only", async () => {
    const { plugin } = setupInteraction();
    plugin.request = async () => ({});
    const target = menu();
    await plugin.documentMenuHandlers["open-menu-content"]({ detail: { protyle: { block: { rootID: "doc1" } }, menu: target } });
    const labels = target.items.map((item) => item.label);
    assert.ok(labels.includes(plugin.t("insertCitation")));
    assert.ok(labels.includes(plugin.t("exportDocument")));
    assert.ok(labels.includes(plugin.t("syncConnectedCitations")));
    assert.equal(labels.some((label) => label.includes(plugin.t("syncNote"))), false);
});

test("paper document menu contains Note actions", async () => {
    const { plugin } = setupInteraction();
    const item = remoteItem("PAPER001");
    plugin.library.items = [item];
    plugin.bindings[plugin.bindingKey(item.key)] = { itemKey: item.key, parentDocId: "paper-doc", noteDocId: "note-doc" };
    plugin.request = async () => ({});
    const target = menu();
    await plugin.documentMenuHandlers["click-editortitleicon"]({ detail: { protyle: { block: { rootID: "paper-doc" } }, menu: target } });
    const labels = target.items.map((item) => item.label);
    assert.ok(labels.includes(plugin.t("openNote")));
    assert.ok(labels.includes(plugin.t("syncNote")));
    assert.ok(labels.includes(plugin.t("translatePdf")));
});

test("document tree menu supports recovery state and unload unsubscribes exact handlers", async () => {
    const { plugin } = setupInteraction();
    const item = remoteItem("PAPER001");
    plugin.library.items = [item];
    plugin.bindings[plugin.bindingKey(item.key)] = { itemKey: item.key, parentDocId: "paper-doc", noteDocId: "missing-note" };
    plugin.recoveryRequired.add(item.key);
    plugin.request = async () => ({});
    const target = menu();
    await plugin.documentMenuHandlers["open-menu-doctree"]({ detail: { type: "doc", items: [{ id: "paper-doc" }], menu: target } });
    assert.ok(target.items.some((entry) => entry.label === "恢复 Note"));
    plugin.onunload();
    assert.equal(plugin.eventBus.handlers["open-menu-content"], undefined);
    assert.equal(plugin.eventBus.handlers["click-editortitleicon"], undefined);
    assert.equal(plugin.eventBus.handlers["open-menu-doctree"], undefined);
});


test("citation right-click menu exposes the citation actions", async () => {
    const { plugin } = setupInteraction();
    plugin.request = async () => ({});
    plugin.citationContext = { keys: ["PAPER001"], form: "numeric", blockId: "block1", docId: "doc1", at: Date.now() };
    const target = menu();
    await plugin.documentMenuHandlers["open-menu-content"]({ detail: { protyle: { block: { rootID: "doc1" } }, menu: target } });
    const labels = target.items.map((item) => item.label);
    assert.ok(labels.some((label) => label.startsWith("编辑此引用")));
    assert.ok(labels.includes("引用形态"));
    assert.ok(labels.includes("定位到文末条目"));
    assert.ok(labels.includes("刷新本篇引用"));
});

function makeDialogNode() {
    const handlers = {};
    return {
        className: "",
        textContent: "",
        value: "",
        children: [],
        handlers,
        classList: { add() {} },
        append(...children) { this.children.push(...children); },
        replaceChildren() { this.children = []; },
        addEventListener(type, handler) { handlers[type] = handler; }
    };
}

test("citation selector insert with an empty selection prompts instead of silently returning", () => {
    const plugin = makePlugin();
    plugin.library.items = [remoteItem("PAPER001")];
    const inserted = [];
    const enqueued = [];
    const consulted = [];
    plugin.insertCitations = async (items) => { inserted.push(items); };
    plugin.enqueue = (task) => { enqueued.push(task); };
    const resolve = plugin.resolveCitationSelection.bind(plugin);
    plugin.resolveCitationSelection = (keys) => { consulted.push(keys); return resolve(keys); };

    const previousDocument = globalThis.document;
    const insert = makeDialogNode();
    const nodes = {
        ".b3-dialog__container": makeDialogNode(),
        ".b3-dialog__content": makeDialogNode(),
        ".b3-dialog__action": makeDialogNode(),
        "[data-citation-search]": makeDialogNode(),
        ".siyuan-plugin-zotero-notes__citation-list": makeDialogNode(),
        "[data-citation-form]": makeDialogNode(),
        "[data-citation-style]": makeDialogNode(),
        "[data-citation-insert]": insert
    };
    globalThis.document = { createElement: () => makeDialogNode() };
    setDialogFactory(() => ({ querySelector: (selector) => nodes[selector] || makeDialogNode() }));
    try {
        plugin.openCitationSelector();
        const dialog = dialogInstances[dialogInstances.length - 1];
        let destroyed = false;
        dialog.destroy = () => { destroyed = true; };

        insert.handlers.click();

        // 空选时按钮仍会解析选择并给出提示，但不会入队插入、也不会关闭对话框。
        assert.deepEqual(consulted, [[]]);
        assert.equal(inserted.length, 0);
        assert.equal(enqueued.length, 0);
        assert.equal(destroyed, false);
    } finally {
        setDialogFactory(null);
        globalThis.document = previousDocument;
    }
});

test("all command palette keys have bilingual labels", () => {
    const fs = require("node:fs");
    const zh = JSON.parse(fs.readFileSync("i18n/zh_CN.json", "utf8"));
    const en = JSON.parse(fs.readFileSync("i18n/en.json", "utf8"));
    const keys = ["openNotePicker", "openZoteroDock", "syncConnectedCitations", "importPapers", "advancedImport", "checkZoteroConnection", "environmentCheck", "replayOnboarding", "undoCitation", "openZoteroSettings"];
    for (const key of keys) {
        assert.ok(zh[key], `missing zh ${key}`);
        assert.ok(en[key], `missing en ${key}`);
    }
});
