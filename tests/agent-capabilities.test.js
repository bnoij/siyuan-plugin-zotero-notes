const test = require("node:test");
const assert = require("node:assert/strict");
const {
    makePlugin,
    remoteItem,
    remoteCollection,
    PluginClass,
    setActiveEditor,
    setDialogFactory
} = require("./helpers/load-plugin.js");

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
        dataset: {},
        style: {},
        children: [],
        classList: { add() {}, contains() { return false; } },
        setAttribute() {},
        getAttribute() { return ""; },
        append(...children) { this.children.push(...children); },
        replaceChildren() { this.children = []; },
        addEventListener(type, handler) { (handlers[type] ||= []).push(handler); },
        removeEventListener() {},
        querySelector() { return makeNode(); },
        querySelectorAll() { return []; },
        emit(type) { (handlers[type] || []).forEach((handler) => handler({ target: node, preventDefault() {}, stopPropagation() {}, button: 0 })); }
    };
    return node;
}

function installDialogDom() {
    const map = new Map();
    const get = (selector) => {
        if (!map.has(selector)) map.set(selector, makeNode());
        return map.get(selector);
    };
    const element = {
        querySelector: get,
        querySelectorAll: () => [],
        classList: { add() {}, contains: () => false },
        append() {}
    };
    const previousDocument = globalThis.document;
    globalThis.document = {
        createElement: makeNode,
        createElementNS: makeNode,
        querySelector: () => null,
        querySelectorAll: () => [],
        body: { append() {} }
    };
    setDialogFactory(() => element);
    return {
        get,
        restore() {
            setDialogFactory(null);
            globalThis.document = previousDocument;
        }
    };
}

function makeClickableButton() {
    const handlers = {};
    return {
        textContent: "",
        disabled: false,
        handlers,
        addEventListener(type, handler) { (handlers[type] ||= []).push(handler); },
        async click() { for (const handler of handlers.click || []) await handler(); }
    };
}

function installSyncDialogDom() {
    const dialogs = [];
    const factory = () => {
        const buttons = [makeClickableButton(), makeClickableButton()];
        const nodes = new Map();
        const get = (selector) => {
            if (!nodes.has(selector)) nodes.set(selector, makeNode());
            return nodes.get(selector);
        };
        const element = makeNode();
        element.querySelector = get;
        element.querySelectorAll = (selector) => selector === "button" ? buttons : [];
        dialogs.push({ element, buttons, nodes });
        return element;
    };
    const previousDocument = globalThis.document;
    globalThis.document = {
        createElement: () => makeNode(),
        createElementNS: () => makeNode(),
        querySelector: () => null,
        querySelectorAll: () => [],
        body: { append() {} }
    };
    setDialogFactory(factory);
    return {
        dialogs,
        get latest() { return dialogs.at(-1); },
        restore() {
            setDialogFactory(null);
            globalThis.document = previousDocument;
        }
    };
}

function setup(overrides = {}) {
    const clean = { ...overrides };
    delete clean.settings;
    delete clean.library;
    const plugin = makePlugin(clean);
    plugin.settings = { ...PluginClass.DEFAULT_SETTINGS, notebook: "notebook", ...(overrides.settings || {}) };
    plugin.library = overrides.library || { serverID: "server", collections: [], items: [], importedAt: 1 };
    plugin.saveData = async () => {};
    plugin.notify = () => "toast";
    plugin.recordActivity = async () => {};
    plugin.agentActions = {};
    plugin.addAgentCapability = (action) => {
        plugin.agentActions[action.name] = action;
        return `plugin/frontend/siyuan-plugin-zotero-notes/${action.name}`;
    };
    plugin.eventBus = {
        handlers: {},
        on(name, handler) { this.handlers[name] = handler; },
        off(name, handler) { if (this.handlers[name] === handler) delete this.handlers[name]; }
    };
    plugin.registerAgentActions();
    return plugin;
}

async function call(plugin, name, args = {}) {
    const result = await plugin.agentActions[name].handler(args);
    const envelope = result.structuredContent || JSON.parse(result.result || "{}");
    return { result, envelope };
}

function titled(key, title, extra = {}) {
    const item = remoteItem(key);
    item.data.title = title;
    Object.assign(item.data, extra);
    return item;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("all 18 capabilities register with schemas and handlers", () => {
    const plugin = setup();
    const names = Object.keys(plugin.agentActions).sort();
    assert.equal(names.length, 18);
    assert.deepEqual(names, [
        "ensure_papers", "refresh_library", "translate_paper", "write_documents",
        "zotero_attachments", "zotero_citations", "zotero_export", "zotero_import",
        "zotero_item", "zotero_libraries", "zotero_library", "zotero_paper",
        "zotero_reading", "zotero_related", "zotero_settings", "zotero_translation",
        "zotero_ui", "zotero_workflow"
    ]);
    for (const action of Object.values(plugin.agentActions)) {
        assert.equal(typeof action.handler, "function");
        assert.ok(action.title && action.description);
        assert.equal(action.inputSchema.type, "object");
        assert.equal(action.outputSchema.type, "object");
        assert.equal(action.effects.localRead, true);
        assert.equal(!!action.effects.dataEgress, false);
        assert.equal(!!action.effects.externalCost, false);
    }
    assert.equal(plugin.agentCapabilityIds.length, 18);
    assert.ok(plugin.agentActions.zotero_citations.inputSchema.properties.action.enum.includes("insert"));
    assert.ok(plugin.agentActions.zotero_settings.inputSchema.properties.patch);
});

test("actionEffects declare writes per action; read-only actions stay confirmation-free", () => {
    const plugin = setup();
    const expectedWrites = {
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
    let actionTotal = 4;
    for (const [name, writes] of Object.entries(expectedWrites)) {
        const capability = plugin.agentActions[name];
        const actions = capability.inputSchema.properties.action.enum;
        actionTotal += actions.length;
        const writeSet = new Set(writes);
        assert.deepEqual(Object.keys(capability.actionEffects).sort(), [...actions].sort(), `${name} actionEffects must cover every action`);
        assert.equal(capability.effects.localRead, true);
        assert.equal(capability.effects.localWrite, writes.length > 0, `${name} capability default write flag`);
        for (const action of actions) {
            const effect = capability.actionEffects[action];
            assert.equal(effect.localRead, true, `${name}.${action} localRead`);
            assert.equal(effect.localWrite === true, writeSet.has(action), `${name}.${action} localWrite must match actual write behavior`);
            assert.equal(!!effect.dataEgress, false);
            assert.equal(!!effect.externalCost, false);
        }
    }
    assert.equal(actionTotal, 111, "4 core capabilities + 107 domain actions");
    for (const name of ["ensure_papers", "write_documents", "refresh_library", "translate_paper"]) {
        assert.deepEqual(plugin.agentActions[name].effects, { localRead: true, localWrite: true });
        assert.equal(plugin.agentActions[name].actionEffects, undefined);
    }
    assert.deepEqual(plugin.agentActions.zotero_library.actionEffects.list_items, { localRead: true });
    assert.deepEqual(plugin.agentActions.zotero_library.actionEffects.statistics, { localRead: true });
    assert.deepEqual(plugin.agentActions.zotero_library.actionEffects.export_statistics_csv, { localRead: true, localWrite: true });
    assert.deepEqual(plugin.agentActions.zotero_item.actionEffects.delete, { localRead: true, localWrite: true });
    assert.deepEqual(plugin.agentActions.zotero_item.actionEffects.open_in_zotero, { localRead: true });
    assert.deepEqual(plugin.agentActions.zotero_ui.actionEffects.open_zotero_link, { localRead: true });
    assert.deepEqual(plugin.agentActions.zotero_settings.actionEffects.complete_onboarding, { localRead: true, localWrite: true });
});


test("item locator resolves by key, DOI, title, docId and returns candidates on ambiguity", async () => {
    const a = titled("A", "Attention Is All You Need", { DOI: "10.1000/abc" });
    const d1 = titled("D1", "Duplicate Paper");
    const d2 = titled("D2", "Duplicate Paper");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, d1, d2], importedAt: 1 }, bindings: { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA" } } });
    assert.equal((await call(plugin, "zotero_library", { action: "get_item", doi: "https://doi.org/10.1000/ABC" })).envelope.data.item.itemKey, "A");
    assert.equal((await call(plugin, "zotero_library", { action: "get_item", title: "Attention Is All" })).envelope.data.item.itemKey, "A");
    assert.equal((await call(plugin, "zotero_library", { action: "get_item", docId: "docA" })).envelope.data.item.itemKey, "A");
    const ambiguous = await call(plugin, "zotero_library", { action: "get_item", title: "Duplicate Paper" });
    assert.equal(ambiguous.envelope.ok, false);
    assert.equal(ambiguous.envelope.code, "ambiguous");
    assert.equal(ambiguous.envelope.candidates.length, 2);
    const missing = await call(plugin, "zotero_library", { action: "get_item", itemKey: "NOPE" });
    assert.equal(missing.envelope.code, "not_found");
    const missingLocator = await call(plugin, "zotero_library", { action: "get_item" });
    assert.equal(missingLocator.envelope.code, "invalid_args");
});

test("zotero_library lists, filters, paginates, and reports diagnostics", async () => {
    const item1 = titled("A", "Alpha Paper", { tags: [{ tag: "ml" }], collections: ["COL1"], publicationTitle: "J" });
    const item2 = titled("B", "Beta Paper", { tags: [{ tag: "bio" }] });
    const plugin = setup({ library: { serverID: "server", collections: [remoteCollection("COL1")], items: [item1, item2], importedAt: 1 } });
    plugin.collectStatistics = async () => ({ totals: { items: 2, boundPapers: 0 } });
    plugin.exportStatisticsCsv = async () => ({ path: "data/storage/petal/stat.csv", rows: 2 });
    plugin.zoteroPage = async () => ({ serverID: "server" });
    plugin.agentEnvironmentReport = async () => ({ rows: [{ key: "zotero", ok: true, detail: "ok" }], checks: {} });
    plugin.inspectBindingIssues = async () => [];
    const list = await call(plugin, "zotero_library", { action: "list_items", query: "Alpha", limit: 1 });
    assert.equal(list.envelope.ok, true);
    assert.equal(list.envelope.data.total, 1);
    assert.equal(list.envelope.data.items[0].itemKey, "A");
    const collections = await call(plugin, "zotero_library", { action: "list_collections" });
    assert.equal(collections.envelope.data.collections[0].itemCount, 1);
    assert.equal((await call(plugin, "zotero_library", { action: "statistics" })).envelope.data.totals.items, 2);
    assert.equal((await call(plugin, "zotero_library", { action: "export_statistics_csv" })).envelope.data.rows, 2);
    assert.equal((await call(plugin, "zotero_library", { action: "check_connection" })).envelope.data.connected, true);
    assert.equal((await call(plugin, "zotero_library", { action: "environment_check" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_library", { action: "binding_check" })).envelope.data.count, 0);
    assert.equal((await call(plugin, "zotero_library", { action: "list_items", limit: 0 })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_library", { action: "list_items", status: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_library", {})).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_library", { action: "nope" })).envelope.code, "invalid_args");
});

test("zotero_ui opens all plugin surfaces, opens arbitrary zotero links, and validates failures", async () => {
    const item = titled("A", "Paper A");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [item], importedAt: 1 } });
    const calls = [];
    let dockOptions = null;
    plugin.focusDock = (options) => { dockOptions = options; calls.push("dock"); };
    plugin.openResourcePage = () => calls.push("resource");
    plugin.openSetting = async () => calls.push("settings");
    plugin.openEnvironmentCheck = () => Promise.resolve();
    plugin.openOnboarding = () => calls.push("onboarding");
    plugin.openSecretsVariables = () => calls.push("secrets");
    plugin.openBindingIssueDialog = async () => calls.push("binding-issues");
    plugin.openNotePicker = () => calls.push("note-picker");
    plugin.openCitationSelector = () => calls.push("citation-selector");
    plugin.openCitationStyleDialog = () => calls.push("citation-style");
    plugin.openExportDialog = () => calls.push("export-dialog");
    plugin.openImportDialog = () => calls.push("import-dialog");
    plugin.openAdvancedImportDialog = () => calls.push("advanced-import");
    plugin.openItemEditDialog = (target) => calls.push(`edit:${target.key}`);
    plugin.openRelatedDialog = (target) => calls.push(`related:${target.key}`);
    let readDialogOptions = null;
    plugin.openReadingStateDialog = (keys, options) => { readDialogOptions = options; calls.push(`read:${keys.join(",")}`); };
    plugin.openTranslationDialog = (target) => calls.push(`trans:${target.key}`);
    plugin.openMoveLibraryDialog = (target) => calls.push(`move:${target.key}`);
    plugin.openLibraryManager = () => calls.push("library-manager");
    plugin.openStatisticsDialog = () => calls.push("statistics-dialog");
    plugin.openPaperDatabase = async (name) => calls.push(`db:${name}`);
    plugin.openAnnotationPicker = () => Promise.resolve();
    plugin.intakeNewPapers = async () => ({ candidates: 0 });
    plugin.fetchAnnotations = async () => [{ key: "ANN1" }];
    plugin.openZoteroUri = (href) => { calls.push(`uri:${href}`); return true; };
    plugin.bindings = { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA" } };
    const expectOpened = async (args, label) => {
        const result = await call(plugin, "zotero_ui", args);
        assert.equal(result.envelope.ok, true, `${label || args.action} should succeed`);
        return result;
    };
    const dock = await expectOpened({ action: "open_dock" });
    assert.equal(dock.envelope.status, "awaiting_user_action");
    assert.equal(dock.envelope.data.opened, true);
    assert.deepEqual(dockOptions, { skipSyncProgress: true });
    const surfaceActions = [
        "open_resource_page", "open_settings", "open_environment_check", "open_onboarding", "open_secrets",
        "open_binding_issues", "open_note_picker", "open_citation_selector", "open_citation_style_dialog",
        "open_export_dialog", "open_import_dialog", "open_advanced_import_dialog", "open_item_edit_dialog",
        "open_related_dialog", "open_reading_state_dialog", "open_translation_dialog", "open_move_library_dialog",
        "open_library_manager", "open_statistics_dialog", "open_paper_database", "open_annotation_picker",
        "open_intake_dialog"
    ];
    for (const action of surfaceActions) {
        await expectOpened({ action, itemKey: "A", name: "库" }, action);
    }
    const link = await expectOpened({ action: "open_zotero_link", href: "zotero://select/library/items/A" }, "open_zotero_link");
    assert.equal(link.envelope.status, "awaiting_user_action");
    assert.equal(link.envelope.data.href, "zotero://select/library/items/A");
    plugin.intakeNewPapers = async () => ({ candidates: 2 });
    assert.match((await call(plugin, "zotero_ui", { action: "open_intake_dialog" })).envelope.summary, /2 条候选/);
    const read = await call(plugin, "zotero_ui", { action: "open_reading_state_dialog", itemKey: "A" });
    assert.deepEqual(read.envelope.data.itemKeys, ["A"]);
    assert.deepEqual(readDialogOptions, { persist: false });
    const picker = await call(plugin, "zotero_ui", { action: "open_annotation_picker", itemKey: "A" });
    assert.equal(picker.envelope.data.count, 1);
    for (const expected of ["dock", "resource", "onboarding", "secrets", "binding-issues", "note-picker", "citation-selector", "citation-style", "export-dialog", "import-dialog", "advanced-import", "edit:A", "related:A", "read:A", "trans:A", "move:A", "library-manager", "statistics-dialog", "db:库", "uri:zotero://select/library/items/A"]) {
        assert.ok(calls.includes(expected), `${expected} should be called`);
    }
    plugin.fetchAnnotations = async () => [];
    assert.equal((await call(plugin, "zotero_ui", { action: "open_annotation_picker", itemKey: "A" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_ui", { action: "open_item_edit_dialog", itemKey: "MISSING" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_ui", { action: "open_related_dialog", itemKey: "MISSING" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_ui", { action: "open_zotero_link" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_ui", { action: "open_zotero_link", href: "https://example.com" })).envelope.code, "invalid_args");
    plugin.openZoteroUri = () => false;
    assert.equal((await call(plugin, "zotero_ui", { action: "open_zotero_link", href: "zotero://select/library/items/A" })).envelope.code, "failed");
    plugin.openZoteroUri = () => { throw new Error("blocked"); };
    assert.equal((await call(plugin, "zotero_ui", { action: "open_zotero_link", href: "zotero://select/library/items/A" })).envelope.code, "failed");
    plugin.bindings = {};
    assert.equal((await call(plugin, "zotero_ui", { action: "open_move_library_dialog", itemKey: "A" })).envelope.code, "not_found");
    plugin.openBindingIssueDialog = async () => { throw new Error("dialog failed"); };
    assert.equal((await call(plugin, "zotero_ui", { action: "open_binding_issues" })).envelope.code, "failed");
    plugin.openSetting = undefined;
    assert.equal((await call(plugin, "zotero_ui", { action: "open_settings" })).envelope.code, "unavailable");
    const env = await call(plugin, "zotero_ui", { action: "open_environment_check" });
    assert.equal(env.envelope.ok, true);
    assert.equal((await call(plugin, "zotero_ui", { action: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_ui", {})).envelope.code, "invalid_args");
});

test("zotero_paper handles homepage, note, metadata, binding, sync, and tags", async () => {
    const item = titled("A", "Paper A");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [item], importedAt: 1 } });
    const calls = [];
    plugin.createOrOpen = async (target, options) => { calls.push(`open:${options.openTarget}`); return { status: "opened", parentDocId: "docA", noteDocId: "noteA" }; };
    plugin.refreshMetadata = async () => ({ status: "refreshed", parentDocId: "docA" });
    plugin.refreshHomepage = async () => ({ status: "refreshed" });
    plugin.inspectBindingDocuments = async () => ({ boundParentExists: true, boundNoteExists: true, recoveryMode: "note" });
    plugin.recoverBindingDocument = async (target, binding, action) => ({ parentDocId: "docA2", noteDocId: "noteA2", action });
    plugin.prepareNoteSyncPreview = async () => ({ rawMarkdown: "# T", markdown: "# T", convertedHTML: "<h1>T</h1>", sanitized: { warnings: [], html: "<h1>T</h1>" } });
    plugin.syncNote = async (target) => { calls.push(`sync:${target.key}`); };
    plugin.saveBinding = async () => {};
    plugin.autoSyncNotes = async () => ({ uploaded: 2, failed: 1 });
    plugin.applyDefaultPaperTags = async () => true;
    plugin.applyDefaultPaperTagsToAll = async () => ({ applied: 3, errors: [] });
    assert.equal((await call(plugin, "zotero_paper", { action: "open_home", itemKey: "A" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "open_note", itemKey: "A" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "refresh_metadata", itemKey: "A" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "refresh_homepage", itemKey: "A" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "inspect_binding", itemKey: "A" })).envelope.code, "not_found");
    plugin.bindings = { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA", noteDocId: "noteA", path: "/Zotero/Paper" } };
    assert.equal((await call(plugin, "zotero_paper", { action: "inspect_binding", itemKey: "A" })).envelope.data.binding.parentDocId, "docA");
    assert.equal((await call(plugin, "zotero_paper", { action: "recover_binding", itemKey: "A", recoveryAction: "rebuild-note" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "recover_binding", itemKey: "A", recoveryAction: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_paper", { action: "preview_note_sync", itemKey: "A" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "apply_default_tags", itemKey: "A" })).envelope.data.applied, true);
    assert.equal((await call(plugin, "zotero_paper", { action: "apply_default_tags_all" })).envelope.data.applied, 3);
    assert.equal((await call(plugin, "zotero_paper", { action: "open_home", itemKey: "MISSING" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_paper", { action: "open_home" })).envelope.code, "invalid_args");
});
test("zotero_paper batches open_home, open_note, and refresh_metadata", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b], importedAt: 1 } });
    const calls = [];
    plugin.createOrOpen = async (item, options) => { calls.push(`open:${item.key}:${options.openTarget}`); return { status: "opened", parentDocId: `doc-${item.key}`, noteDocId: `note-${item.key}` }; };
    plugin.refreshMetadata = async (item) => { calls.push(`refresh:${item.key}`); return item.key === "B" ? { status: "skipped" } : { status: "refreshed", parentDocId: `doc-${item.key}` }; };
    const home = await call(plugin, "zotero_paper", { action: "open_home", itemKeys: ["A", "B"] });
    assert.equal(home.envelope.data.count, 2);
    assert.equal(home.envelope.data.failed, 0);
    assert.equal(home.envelope.data.results.every((row) => row.ok && row.status === "opened"), true);
    const note = await call(plugin, "zotero_paper", { action: "open_note", items: [{ itemKey: "A" }] });
    assert.equal(note.envelope.data.results[0].noteDocId, "note-A");
    const refreshed = await call(plugin, "zotero_paper", { action: "refresh_metadata", itemKeys: ["A", "B"] });
    assert.equal(refreshed.envelope.data.count, 2);
    assert.equal(refreshed.envelope.data.failed, 1);
    assert.equal(refreshed.envelope.data.results[1].ok, false);
    assert.equal(refreshed.envelope.data.results[1].code, "not_found");
    assert.ok(calls.includes("open:A:home") && calls.includes("open:B:home") && calls.includes("open:A:note") && calls.includes("refresh:B"));
    assert.equal((await call(plugin, "zotero_paper", { action: "open_home", itemKeys: [] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_paper", { action: "open_home", itemKeys: ["MISSING"] })).envelope.code, "not_found");
});

test("zotero_paper sync_note reuses the preview/confirm dialog and never writes before confirmation", async () => {
    const item = titled("A", "Paper A");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [item], importedAt: 1 } });
    plugin.bindings = { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA", noteDocId: "noteA", noteHash: "old" } };
    let syncCalls = 0;
    plugin.syncNote = async () => { syncCalls += 1; };
    plugin.saveBinding = async () => {};
    plugin.prepareNoteSyncPreview = async () => ({ rawMarkdown: "# T", markdown: "# T", convertedHTML: "<h1>T</h1>", sanitized: { html: "<h1>T</h1>", warnings: [] } });
    plugin.reportFailure = () => {};
    const dom = installSyncDialogDom();
    try {
        const waiting = await call(plugin, "zotero_paper", { action: "sync_note", itemKey: "A" });
        assert.equal(waiting.envelope.ok, true);
        assert.equal(waiting.envelope.status, "awaiting_confirmation");
        assert.equal(waiting.envelope.data.requiresConfirmation, true);
        assert.equal(waiting.envelope.data.confirmationMode, "note-sync-preview");
        assert.equal(syncCalls, 0);
        assert.equal(dom.dialogs.length, 1);
        await dom.latest.buttons[0].click();
        await tick();
        assert.equal(syncCalls, 0, "cancel must not write");
        const second = await call(plugin, "zotero_paper", { action: "sync_note", itemKey: "A" });
        assert.equal(second.envelope.status, "awaiting_confirmation");
        assert.equal(dom.dialogs.length, 2);
        await dom.latest.buttons[1].click();
        await tick();
        assert.equal(syncCalls, 1, "confirm must write");
        assert.ok(plugin.bindings["server:A"].noteHash);
        plugin.prepareNoteSyncPreview = async () => { throw new Error("export failed"); };
        const failed = await call(plugin, "zotero_paper", { action: "sync_note", itemKey: "A" });
        assert.equal(failed.envelope.ok, false);
        assert.equal(failed.envelope.code, "failed");
        assert.equal(syncCalls, 1);
    } finally {
        dom.restore();
    }
});

test("zotero_paper auto_sync_notes previews and confirms each changed Note sequentially", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b], importedAt: 1 } });
    plugin.bindings = {
        "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA", noteDocId: "noteA", noteHash: "oldA" },
        "server:B": { serverID: "server", itemKey: "B", parentDocId: "docB", noteDocId: "noteB", noteHash: "oldB" }
    };
    plugin.zoteroPage = async () => ({ serverID: "server" });
    plugin.request = async (url, body) => url === "/api/lute/copyStdMarkdown" ? `# Note ${body.id}` : "";
    let syncCalls = 0;
    plugin.syncNote = async () => { syncCalls += 1; };
    plugin.saveBinding = async () => {};
    plugin.prepareNoteSyncPreview = async (binding) => ({ rawMarkdown: `# ${binding.noteDocId}`, markdown: `# ${binding.noteDocId}`, convertedHTML: "<h1>T</h1>", sanitized: { html: "<h1>T</h1>", warnings: [] } });
    plugin.reportFailure = () => {};
    const dom = installSyncDialogDom();
    try {
        const waiting = await call(plugin, "zotero_paper", { action: "auto_sync_notes" });
        assert.equal(waiting.envelope.ok, true);
        assert.equal(waiting.envelope.status, "awaiting_confirmation");
        assert.equal(waiting.envelope.data.count, 2);
        assert.deepEqual(waiting.envelope.data.itemKeys, ["A", "B"]);
        assert.equal(syncCalls, 0);
        assert.equal(dom.dialogs.length, 1);
        await dom.latest.buttons[1].click();
        for (let attempt = 0; attempt < 50 && dom.dialogs.length < 2; attempt += 1) await tick();
        assert.equal(syncCalls, 1);
        assert.equal(dom.dialogs.length, 2);
        await dom.latest.buttons[0].click();
        await tick();
        assert.equal(syncCalls, 1, "cancelled Note must not be written");
    } finally {
        dom.restore();
    }
    const idle = setup({ library: { serverID: "server", collections: [], items: [a], importedAt: 1 } });
    idle.zoteroPage = async () => ({ serverID: "server" });
    const idleResult = await call(idle, "zotero_paper", { action: "auto_sync_notes" });
    assert.match(idleResult.envelope.summary, /没有需要回传/);
    idle.zoteroPage = async () => { throw new Error("offline"); };
    assert.equal((await call(idle, "zotero_paper", { action: "auto_sync_notes" })).envelope.code, "failed");
});

test("zotero_item edits, reads annotations, moves libraries, and never deletes before confirmation", async () => {
    const item = titled("A", "Old", { creators: [{ creatorType: "author", lastName: "Zhang", firstName: "San" }], tags: [{ tag: "alpha" }] });
    item.version = 5;
    const plugin = setup({ library: { serverID: "server", collections: [], items: [item], importedAt: 1 } });
    let deleteDialogTargets = null;
    let deleteCalled = false;
    plugin.openDeleteItemDialog = (items) => { deleteDialogTargets = items; return { element: {} }; };
    plugin.deleteItemFromZotero = async () => { deleteCalled = true; };
    plugin.itemDeleteChildSummary = () => ({ attachments: 1, notes: 0 });
    plugin.openItemPdf = async () => ({ status: "opened", attachmentKey: "ATT1" });
    plugin.fetchAnnotations = async () => [{ key: "ANN1", attachmentKey: "ATT1", data: { annotationText: "hi", annotationComment: "c", pageLabel: "2", color: "#ffd400", annotationType: "highlight" } }];
    plugin.openZoteroUri = () => true;
    plugin.importAnnotations = async () => ({ status: "imported", count: 3, noteDocId: "noteA", blockId: "b1" });
    plugin.loadItemForEdit = async () => ({
        version: 5,
        itemType: "journalArticle",
        data: { title: "Old", creators: [{ creatorType: "author", lastName: "Zhang", firstName: "San" }], tags: [{ tag: "alpha" }] },
        fields: [
            { key: "title", labelKey: "title", kind: "text" },
            { key: "creators", labelKey: "creators", kind: "creators" },
            { key: "tags", labelKey: "tags", kind: "tags" }
        ]
    });
    let written = null;
    plugin.writeItemEdit = async (key, version, patch) => { written = { key, version, patch }; return { item: { ...item, version: 6, data: { ...item.data, ...patch } } }; };
    plugin.saveBinding = async () => {};
    plugin.removePaperFromLibrary = async () => true;
    plugin.syncPaperDatabase = async () => "row1";
    const preview = await call(plugin, "zotero_item", { action: "preview_delete", itemKey: "A" });
    assert.equal(preview.envelope.data.items[0].attachments, 1);
    const deletion = await call(plugin, "zotero_item", { action: "delete", itemKey: "A" });
    assert.equal(deletion.envelope.status, "awaiting_confirmation");
    assert.equal(deletion.envelope.data.requiresConfirmation, true);
    assert.equal(deleteDialogTargets.length, 1);
    assert.equal(deleteCalled, false);
    assert.equal((await call(plugin, "zotero_item", { action: "open_pdf", itemKey: "A" })).envelope.ok, true);
    plugin.openItemPdf = async () => ({ status: "aborted" });
    assert.equal((await call(plugin, "zotero_item", { action: "open_pdf", itemKey: "A" })).envelope.code, "not_found");
    const listed = await call(plugin, "zotero_item", { action: "list_annotations", itemKey: "A" });
    assert.equal(listed.envelope.data.count, 1);
    assert.equal((await call(plugin, "zotero_item", { action: "open_annotation", itemKey: "A", annotationKey: "ANN1" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_item", { action: "open_annotation", itemKey: "A" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_item", { action: "open_annotation", itemKey: "A", annotationKey: "NOPE" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_item", { action: "import_annotations", itemKey: "A" })).envelope.code, "not_found");
    plugin.bindings = { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA", noteDocId: "noteA" } };
    assert.equal((await call(plugin, "zotero_item", { action: "import_annotations", itemKey: "A" })).envelope.data.count, 3);
    assert.equal((await call(plugin, "zotero_item", { action: "open_in_zotero", itemKey: "A" })).envelope.ok, true);
    const fields = await call(plugin, "zotero_item", { action: "get_edit_fields", itemKey: "A" });
    assert.equal(fields.envelope.data.fields.length, 3);
    assert.equal((await call(plugin, "zotero_item", { action: "update", itemKey: "A", fields: { bogus: "x" } })).envelope.code, "invalid_args");
    const unchanged = await call(plugin, "zotero_item", { action: "update", itemKey: "A", fields: { title: "Old" } });
    assert.equal(unchanged.envelope.data.changed, false);
    const updated = await call(plugin, "zotero_item", { action: "update", itemKey: "A", fields: { title: "New" }, expectedVersion: 5 });
    assert.equal(updated.envelope.data.changed, true);
    assert.equal(written.patch.title, "New");
    assert.equal((await call(plugin, "zotero_item", { action: "update", itemKey: "A", fields: { title: "X" }, expectedVersion: 4 })).envelope.code, "conflict");
    plugin.writeItemEdit = async () => { const error = new Error("Precondition failed"); error.status = 412; throw error; };
    assert.equal((await call(plugin, "zotero_item", { action: "update", itemKey: "A", fields: { title: "Newer" } })).envelope.code, "conflict");
    assert.equal((await call(plugin, "zotero_item", { action: "move_to_library", itemKey: "A", library: "文献数据库" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_item", { action: "move_to_library", itemKey: "A", library: "不存在" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_item", { action: "remove_from_library", itemKey: "A", library: "文献数据库" })).envelope.ok, true);
    plugin.removePaperFromLibrary = async () => false;
    assert.equal((await call(plugin, "zotero_item", { action: "remove_from_library", itemKey: "A", library: "文献数据库" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_item", { action: "preview_delete", itemKey: "NOPE" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_item", {})).envelope.code, "invalid_args");
});

test("zotero_attachments lists, previews, requires confirmation for overwrite import, and reads ledger", async () => {
    const item = titled("A", "Paper A");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [item], importedAt: 1 } });
    plugin.itemFileAttachments = async () => [{ key: "ATT1", data: { filename: "a.pdf", contentType: "application/pdf", linkMode: "imported_file", title: "A PDF" } }];
    plugin.attachmentLedgerData = async () => ({ entries: {
        "server:A:ATT1": { serverID: "server", itemKey: "A", attachmentKey: "ATT1", assetPath: "assets/zotero/A/a.pdf", filename: "a.pdf", size: 4, hash: "h1", translation: false, importedAt: 10 }
    } });
    const listed = await call(plugin, "zotero_attachments", { action: "list", itemKey: "A" });
    assert.equal(listed.envelope.data.count, 1);
    assert.equal(listed.envelope.data.attachments[0].isPdf, true);
    const ledger = await call(plugin, "zotero_attachments", { action: "ledger" });
    assert.equal(ledger.envelope.data.count, 1);
    assert.equal((await call(plugin, "zotero_attachments", { action: "ledger", itemKey: "A" })).envelope.data.count, 1);
    plugin.agentAttachmentImportPlan = async () => [
        { itemKey: "A", itemTitle: "Paper A", attachmentKey: "ATT1", filename: "a.pdf", action: "import" },
        { itemKey: "A", itemTitle: "Paper A", attachmentKey: "ATT2", filename: "b.pdf", action: "overwrite" }
    ];
    const preview = await call(plugin, "zotero_attachments", { action: "preview_import", itemKey: "A" });
    assert.deepEqual(preview.envelope.data.counts, { import: 1, overwrite: 1, unchanged: 0, failed: 0, total: 2 });
    let importCalls = 0;
    plugin.importItemAttachments = async () => { importCalls += 1; return { status: "completed", imported: 1, skipped: 0, failed: 0, results: [] }; };
    const dom = installDialogDom();
    try {
        const waiting = await call(plugin, "zotero_attachments", { action: "import", itemKey: "A" });
        assert.equal(waiting.envelope.status, "awaiting_confirmation");
        assert.equal(waiting.envelope.data.requiresConfirmation, true);
        assert.equal(importCalls, 0);
        const confirm = dom.get("[data-strong-confirm-button]");
        assert.equal(confirm.disabled, true);
        dom.get("[data-strong-confirm-check]").checked = true;
        dom.get("[data-strong-confirm-check]").emit("change");
        dom.get("[data-strong-confirm-title]").value = "覆盖导入";
        dom.get("[data-strong-confirm-title]").emit("input");
        assert.equal(confirm.disabled, false);
        confirm.emit("click");
        await tick();
        assert.equal(importCalls, 1);
    } finally {
        dom.restore();
    }
    plugin.agentAttachmentImportPlan = async () => [];
    assert.equal((await call(plugin, "zotero_attachments", { action: "import", itemKey: "A" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_attachments", { action: "list", itemKey: "NOPE" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_attachments", {})).envelope.code, "invalid_args");
});

test("zotero_related lists, adds, removes, refreshes, and respects write_back setting", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b], importedAt: 1 } });
    plugin.relatedCandidates = async () => [{ item: b, types: ["manual"], score: 100, shared: {} }];
    plugin.manualRelationKeys = (key) => key === "A" ? ["B"] : [];
    plugin.linkDocuments = async () => ({ status: "linked", results: [] });
    plugin.removeManualRelation = async () => ({ status: "removed", itemKey: "A", targetKey: "B" });
    plugin.refreshRelated = async () => ({ status: "refreshed", results: [] });
    plugin.writeBackRelatedItems = async () => [{ itemKey: "A", status: "written" }];
    const list = await call(plugin, "zotero_related", { action: "list", itemKey: "A" });
    assert.equal(list.envelope.data.candidates[0].manual, true);
    assert.equal((await call(plugin, "zotero_related", { action: "add", itemKey: "A", targetItemKey: "B" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_related", { action: "add", itemKey: "A", targetItemKey: "A" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_related", { action: "add", itemKey: "A" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_related", { action: "add", itemKey: "A", targetItemKey: "MISSING" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_related", { action: "remove", itemKey: "A", targetItemKey: "B" })).envelope.ok, true);
    plugin.manualRelationKeys = () => [];
    assert.equal((await call(plugin, "zotero_related", { action: "remove", itemKey: "A", targetItemKey: "B" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_related", { action: "refresh", itemKey: "A" })).envelope.ok, true);
    plugin.refreshRelated = async () => ({ status: "aborted" });
    assert.equal((await call(plugin, "zotero_related", { action: "refresh", itemKey: "A" })).envelope.code, "not_found");
    plugin.settings.relatedWriteBack = false;
    const disabled = await call(plugin, "zotero_related", { action: "write_back", itemKey: "A" });
    assert.equal(disabled.envelope.data.enabled, false);
    plugin.settings.relatedWriteBack = true;
    const written = await call(plugin, "zotero_related", { action: "write_back", itemKey: "A" });
    assert.match(written.envelope.summary, /写入 1/);
    assert.equal((await call(plugin, "zotero_related", { action: "list", itemKey: "MISSING" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_related", { action: "nope" })).envelope.code, "invalid_args");
});

test("zotero_reading reads and writes reading state and syncs progress", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b], importedAt: 1 } });
    const set = await call(plugin, "zotero_reading", { action: "set_state", itemKey: "A", status: "reading", progress: 40 });
    assert.equal(set.envelope.data.state.status, "reading");
    assert.equal(set.envelope.data.state.progress, 40);
    assert.equal(set.envelope.data.attrsWritten, false);
    const got = await call(plugin, "zotero_reading", { action: "get_state", itemKey: "A" });
    assert.equal(got.envelope.data.state.progress, 40);
    assert.equal((await call(plugin, "zotero_reading", { action: "refresh_state", itemKey: "A" })).envelope.data.state.status, "reading");
    const batch = await call(plugin, "zotero_reading", { action: "set_state_batch", itemKeys: ["A", "B"], status: "read" });
    assert.equal(batch.envelope.data.count, 2);
    assert.equal(batch.envelope.data.results[0].state.progress, 100);
    assert.equal((await call(plugin, "zotero_reading", { action: "set_state", itemKey: "A", status: "done" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_reading", { action: "set_state", itemKey: "A" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_reading", { action: "set_state", itemKey: "A", progress: 101 })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_reading", { action: "get_state", itemKey: "MISSING" })).envelope.code, "not_found");
    plugin.syncReadingProgress = async () => ({ status: "updated", progress: 75, attachmentKey: "ATT1", lastPageIndex: 3, totalPages: 4 });
    const synced = await call(plugin, "zotero_reading", { action: "sync_progress", itemKey: "A" });
    assert.match(synced.envelope.summary, /75%/);
    plugin.syncReadingProgress = async () => ({ status: "unavailable" });
    assert.equal((await call(plugin, "zotero_reading", { action: "sync_progress", itemKey: "A" })).envelope.code, "failed");
    plugin.syncReadingProgressForLibrary = async () => ({ status: "updated", updated: 2 });
    assert.equal((await call(plugin, "zotero_reading", { action: "sync_library_progress" })).envelope.data.updated, 2);
    assert.equal((await call(plugin, "zotero_reading", { action: "nope" })).envelope.code, "invalid_args");
});

test("zotero_citations inserts, lists, edits forms and items, styles, refreshes, syncs, locates, undoes, and parses links", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b], importedAt: 1 } });
    const calls = [];
    plugin.insertCitations = async (items, options) => { calls.push({ insert: items.map((item) => item.key), options }); };
    try {
        setActiveEditor({ protyle: { block: { rootID: "doc1" } } });
        const inserted = await call(plugin, "zotero_citations", { action: "insert", itemKeys: ["A", "B"], form: "author-date" });
        assert.equal(inserted.envelope.ok, true);
        assert.deepEqual(calls[0].insert, ["A", "B"]);
        assert.equal(calls[0].options.form, "author-date");
        const mismatch = await call(plugin, "zotero_citations", { action: "insert", docId: "other", itemKey: "A" });
        assert.equal(mismatch.envelope.code, "invalid_args");
        setActiveEditor(null);
        assert.equal((await call(plugin, "zotero_citations", { action: "insert", itemKey: "A" })).envelope.code, "invalid_args");
    } finally {
        setActiveEditor(null);
    }
    const markdown = "[1](zotero://select/library/items/A?f=csl&zkeys=A)";
    plugin.request = async (url) => {
        if (url === "/api/query/sql") return [{ id: "blk1", markdown }];
        if (url === "/api/export/exportMdContent") return { content: markdown };
        return null;
    };
    const listed = await call(plugin, "zotero_citations", { action: "list_sites", docId: "doc1" });
    assert.equal(listed.envelope.data.count, 1);
    assert.equal(listed.envelope.data.sites[0].blockId, "blk1");
    assert.deepEqual(listed.envelope.data.sites[0].keys, ["A"]);
    let formAnchor = null;
    plugin.setCitationFormAt = async (anchor, form) => { formAnchor = { anchor, form }; };
    assert.equal((await call(plugin, "zotero_citations", { action: "set_form", docId: "doc1", itemKeys: ["A"], form: "narrative" })).envelope.ok, true);
    assert.equal(formAnchor.form, "narrative");
    assert.equal(formAnchor.anchor.blockId, "blk1");
    assert.equal((await call(plugin, "zotero_citations", { action: "set_form", docId: "doc1", itemKeys: ["A"] })).envelope.code, "invalid_args");
    plugin.agentCitationSites = async () => [
        { blockId: "b1", keys: ["A"], form: "numeric", text: "[1]", href: "" },
        { blockId: "b2", keys: ["A"], form: "numeric", text: "[1]", href: "" }
    ];
    assert.equal((await call(plugin, "zotero_citations", { action: "set_form", docId: "doc1", itemKeys: ["A"], form: "numeric" })).envelope.code, "ambiguous");
    plugin.agentCitationSites = async () => [];
    assert.equal((await call(plugin, "zotero_citations", { action: "set_form", docId: "doc1", itemKeys: ["A"], form: "numeric" })).envelope.code, "not_found");
    plugin.agentCitationSites = async () => [{ blockId: "blk1", keys: ["A"], form: "numeric", text: "[1]", href: "" }];
    const mutations = [];
    plugin.patchCitationAt = async (anchor, mutate) => { mutations.push(mutate({ keys: anchor.keys, text: anchor.text, form: anchor.form })); return true; };
    plugin.citationNumbers = async () => ({ sites: [], numbers: new Map([["A", 1], ["B", 2]]) });
    plugin.refreshDocumentCitations = async () => 2;
    assert.equal((await call(plugin, "zotero_citations", { action: "edit", docId: "doc1", itemKeys: ["A"], newItemKeys: ["B"] })).envelope.ok, true);
    assert.deepEqual(mutations[0].keys, ["B"]);
    assert.equal((await call(plugin, "zotero_citations", { action: "edit", docId: "doc1", itemKeys: ["A"], newItemKeys: [] })).envelope.ok, true);
    assert.equal(mutations[1].remove, true);
    assert.equal((await call(plugin, "zotero_citations", { action: "edit", docId: "doc1", itemKeys: ["A"] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_citations", { action: "edit", docId: "doc1", itemKeys: ["A"], newItemKeys: ["MISSING"] })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_citations", { action: "set_style", style: "apa" })).envelope.ok, true);
    assert.equal(plugin.settings.citationStyle, "apa");
    assert.equal((await call(plugin, "zotero_citations", { action: "set_style", docId: "doc1", style: "ieee" })).envelope.data.refreshed, 2);
    assert.equal((await call(plugin, "zotero_citations", { action: "set_style", style: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_citations", { action: "refresh_document", docId: "doc1" })).envelope.data.count, 2);
    assert.equal((await call(plugin, "zotero_citations", { action: "refresh_document" })).envelope.code, "invalid_args");
    plugin.refreshCitationTree = async () => ["A", "B"];
    assert.equal((await call(plugin, "zotero_citations", { action: "refresh_tree", docId: "doc1" })).envelope.data.count, 2);
    plugin.syncConnectedCollection = async () => "COL1";
    assert.equal((await call(plugin, "zotero_citations", { action: "sync_connected", docId: "doc1" })).envelope.data.collectionKey, "COL1");
    plugin.syncConnectedCollection = async () => { const error = new Error("缺失 X"); error.missingItemKeys = ["X"]; throw error; };
    const missing = await call(plugin, "zotero_citations", { action: "sync_connected", docId: "doc1" });
    assert.equal(missing.envelope.code, "not_found");
    assert.deepEqual(missing.envelope.missingItemKeys, ["X"]);
    plugin.request = async (url) => url === "/api/query/sql" ? [{ block_id: "bib1" }] : null;
    assert.equal((await call(plugin, "zotero_citations", { action: "locate", docId: "doc1" })).envelope.data.blockId, "bib1");
    plugin.request = async () => [];
    assert.equal((await call(plugin, "zotero_citations", { action: "locate", docId: "doc1" })).envelope.code, "not_found");
    const undoArgs = [];
    plugin.undoLastCitation = async (docId) => { undoArgs.push(docId); return { status: "undone", docId: "doc1", label: "插入引用", restored: 1, remaining: 2 }; };
    assert.equal((await call(plugin, "zotero_citations", { action: "undo", docId: "doc1" })).envelope.ok, true);
    assert.deepEqual(undoArgs, ["doc1"]);
    plugin.undoLastCitation = async () => ({ status: "empty", docId: "doc1" });
    assert.equal((await call(plugin, "zotero_citations", { action: "undo", docId: "doc1" })).envelope.code, "not_found");
    const info = await call(plugin, "zotero_citations", { action: "link_info", href: "zotero://select/library/items/A?f=author-date&zkeys=A,B" });
    assert.equal(info.envelope.data.type, "citation");
    assert.deepEqual(info.envelope.data.keys, ["A", "B"]);
    assert.equal(info.envelope.data.form, "author-date");
    assert.equal((await call(plugin, "zotero_citations", { action: "link_info", href: "https://x" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_citations", { action: "bogus" })).envelope.code, "invalid_args");
});

test("zotero_export and zotero_import wrap document and citation operations", async () => {
    const plugin = setup();
    plugin.exportDocument = async (format, docId) => ({ status: "exported", docId, format, filename: "Paper.md" });
    plugin.exportCurrentCitations = async (format, docId) => ({ status: "exported", docId, format, filename: "citations.txt", count: 2, content: "[1]" });
    assert.equal((await call(plugin, "zotero_export", { action: "document", docId: "doc1", format: "markdown" })).envelope.data.filename, "Paper.md");
    assert.equal((await call(plugin, "zotero_export", { action: "document", docId: "doc1" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_export", { action: "document", format: "markdown" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_export", { action: "document", docId: "doc1", format: "docx" })).envelope.ok, true);
    assert.equal((await call(plugin, "zotero_export", { action: "citations", docId: "doc1", format: "apa" })).envelope.data.count, 2);
    assert.equal((await call(plugin, "zotero_export", { action: "citations", docId: "doc1", format: "bogus" })).envelope.code, "invalid_args");
    plugin.exportCurrentCitations = async () => { throw new Error("This document has no citations."); };
    assert.equal((await call(plugin, "zotero_export", { action: "citations", docId: "doc1", format: "apa" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_export", { action: "document", docId: "doc1", format: "markdown" })).envelope.ok, true);
});

test("zotero_import parses, imports, looks up, and reads PDFs", async () => {
    const plugin = setup();
    const json = JSON.stringify([{ type: "article-journal", title: "Imported Paper", author: [{ family: "A", given: "B" }], DOI: "10.1/x" }]);
    const parsed = await call(plugin, "zotero_import", { action: "parse_data", source: json });
    assert.equal(parsed.envelope.data.count, 1);
    assert.equal(parsed.envelope.data.papers[0].title, "Imported Paper");
    assert.equal((await call(plugin, "zotero_import", { action: "parse_data", source: "{bad" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_import", { action: "parse_data" })).envelope.code, "invalid_args");
    const imported = [];
    plugin.importPapers = async (papers, options) => { imported.push({ papers, options }); return { imported: 1, skipped: 0, merged: 0, errors: [] }; };
    assert.equal((await call(plugin, "zotero_import", { action: "papers", source: json })).envelope.data.imported, 1);
    assert.equal(imported[0].options.duplicateAction, "skip");
    assert.equal((await call(plugin, "zotero_import", { action: "papers", papers: [{ title: "Agent Paper" }], duplicateAction: "merge" })).envelope.ok, true);
    assert.equal(imported[1].options.duplicateAction, "merge");
    assert.equal((await call(plugin, "zotero_import", { action: "papers" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_import", { action: "papers", papers: [{ title: "X" }], duplicateAction: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_import", { action: "papers", papers: [{}] })).envelope.code, "invalid_args");
    plugin.lookupIdentifier = async () => ({ title: "Looked Up", doi: "10.1/y" });
    assert.equal((await call(plugin, "zotero_import", { action: "lookup", identifier: "10.1/y" })).envelope.data.paper.title, "Looked Up");
    assert.equal((await call(plugin, "zotero_import", { action: "import_identifier", identifier: "10.1/y" })).envelope.data.imported, 1);
    assert.equal((await call(plugin, "zotero_import", { action: "import_identifier" })).envelope.code, "invalid_args");
    plugin.lookupIdentifier = async () => { throw new Error("network down"); };
    assert.equal((await call(plugin, "zotero_import", { action: "lookup", identifier: "10.1/y" })).envelope.code, "failed");
    assert.equal((await call(plugin, "zotero_import", { action: "import_identifier", identifier: "10.1/y" })).envelope.code, "failed");
    plugin.nodeRequire = (name) => {
        if (name === "fs") return { statSync: () => ({ isFile: () => true, size: 4 }), readFileSync: () => Buffer.from("%PDF") };
        if (name === "path") return { basename: () => "paper.pdf" };
        throw new Error(name);
    };
    plugin.extractPDFMetadata = async (bytes, filename) => ({ title: "PDF Paper", creators: [{ family: "A" }], provider: "XMP", confidence: 0.85, warnings: [] });
    const extracted = await call(plugin, "zotero_import", { action: "extract_pdf", path: "/tmp/paper.pdf" });
    assert.equal(extracted.envelope.data.paper.title, "PDF Paper");
    const pdfImported = await call(plugin, "zotero_import", { action: "import_pdf", path: "/tmp/paper.pdf", title: "Overridden" });
    assert.equal(pdfImported.envelope.data.paper.title, "Overridden");
    assert.equal(pdfImported.envelope.data.imported, 1);
    assert.equal((await call(plugin, "zotero_import", { action: "extract_pdf" })).envelope.code, "invalid_args");
    plugin.nodeRequire = () => ({ statSync: () => { throw new Error("ENOENT"); } });
    assert.equal((await call(plugin, "zotero_import", { action: "extract_pdf", path: "/tmp/missing.pdf" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_import", { action: "bogus" })).envelope.code, "invalid_args");
});

test("zotero_libraries manages libraries, database sync, and intake", async () => {
    const a = titled("A", "Bound");
    const c = titled("C", "Candidate", { dateAdded: "2024-01-01T00:00:00Z" });
    const plugin = setup({
        settings: { paperLibraries: ["文献数据库", "第二"], defaultPaperLibrary: "文献数据库" },
        library: { serverID: "server", collections: [], items: [a, c], importedAt: 1 },
        bindings: { "server:A": { serverID: "server", itemKey: "A", parentDocId: "docA", library: "第二" } }
    });
    const list = await call(plugin, "zotero_libraries", { action: "list" });
    assert.equal(list.envelope.data.libraries.length, 2);
    assert.equal(list.envelope.data.libraries.find((row) => row.name === "第二").paperCount, 1);
    plugin.ensurePaperDatabase = async (name) => ({ docId: `db-${name}`, name });
    assert.equal((await call(plugin, "zotero_libraries", { action: "create", name: "新库" })).envelope.data.created, true);
    assert.ok(plugin.settings.paperLibraries.includes("新库"));
    assert.equal((await call(plugin, "zotero_libraries", { action: "create", name: "../bad" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "create" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "set_default", name: "不存在" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_libraries", { action: "set_default", name: "新库" })).envelope.data.defaultPaperLibrary, "新库");
    plugin.openPaperDatabase = async (name) => ({ name, docId: "db1", avID: "av1" });
    assert.equal((await call(plugin, "zotero_libraries", { action: "open_database", name: "新库" })).envelope.data.docId, "db1");
    assert.equal((await call(plugin, "zotero_libraries", { action: "open_database", name: "不存在" })).envelope.code, "not_found");
    plugin.syncPaperDatabase = async () => "rowA";
    assert.equal((await call(plugin, "zotero_libraries", { action: "sync_item", itemKey: "A", library: "第二" })).envelope.data.itemID, "rowA");
    assert.equal((await call(plugin, "zotero_libraries", { action: "sync_item", itemKey: "A", library: "不存在" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "sync_item", itemKey: "MISSING" })).envelope.code, "not_found");
    plugin.syncAllPaperDatabases = async () => ({ synced: 3, errors: ["e1"] });
    assert.equal((await call(plugin, "zotero_libraries", { action: "sync_all" })).envelope.data.synced, 3);
    plugin.refreshLibrary = async () => {};
    plugin.settings.lastIntakeTime = "";
    const first = await call(plugin, "zotero_libraries", { action: "intake_candidates" });
    assert.equal(first.envelope.data.baselineInitialized, true);
    plugin.refreshLibrary = async () => {};
    plugin.intakeCandidates = () => [c];
    plugin.settings.lastIntakeTime = "2020-01-01T00:00:00.000Z";
    const candidates = await call(plugin, "zotero_libraries", { action: "intake_candidates" });
    assert.equal(candidates.envelope.data.count, 1);
    plugin.intakePapers = async () => ({ imported: 1, errors: [] });
    const intake = await call(plugin, "zotero_libraries", { action: "intake", keys: ["C"], library: "第二" });
    assert.equal(intake.envelope.data.baselineUpdated, true);
    assert.equal(intake.envelope.data.imported, 1);
    assert.equal((await call(plugin, "zotero_libraries", { action: "intake", keys: ["A"], library: "第二" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "intake", keys: ["MISSING"], library: "第二" })).envelope.code, "not_found");
    assert.equal((await call(plugin, "zotero_libraries", { action: "intake", keys: ["C"], library: "不存在" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "intake", library: "第二" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_libraries", { action: "nope" })).envelope.code, "invalid_args");
});

test("zotero_settings reads options, validates patches, and applies side effects", async () => {
    const plugin = setup();
    plugin.request = async (url) => url === "/api/notebook/lsNotebooks" ? {
        notebooks: [{ id: "notebook", name: "笔记" }, { id: "nb2", name: "新笔记本" }, { id: "closed", name: "关闭", closed: true }]
    } : null;
    const got = await call(plugin, "zotero_settings", { action: "get" });
    assert.equal(got.envelope.data.settings.citationStyle, "ieee");
    const options = await call(plugin, "zotero_settings", { action: "list_options" });
    assert.ok(options.envelope.data.tabs.length >= 6);
    assert.deepEqual(options.envelope.data.notebooks.map((row) => row.id), ["notebook", "nb2"]);
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { citationStyle: "apa" } })).envelope.data.settings.citationStyle, "apa");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { bogus: 1 } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { authorLimit: 120 } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { citationForm: "bad" } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { translationServerUrl: "ftp://x" } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { translationSecretNames: ["1BAD"] } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: { notebook: "closed" } })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: {} })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_settings", { action: "update", patch: [] })).envelope.code, "invalid_args");
    let migrated = 0;
    let tagsApplied = 0;
    plugin.migrateBindings = async () => { migrated += 1; };
    plugin.applyDefaultPaperTagsToAll = async () => { tagsApplied += 1; return { applied: 1, errors: [] }; };
    const changed = await call(plugin, "zotero_settings", { action: "update", patch: { notebook: "nb2", defaultPaperTags: "tagA", relatedWriteBack: true } });
    assert.equal(changed.envelope.data.migratedBindings, true);
    assert.equal(changed.envelope.data.defaultTags.applied, 1);
    assert.equal(migrated, 1);
    assert.equal(tagsApplied, 1);
    assert.equal(plugin.settings.relatedWriteBack, true);
});

test("zotero_translation checks environment, reports status, submits, and cancels", async () => {
    const a = titled("A", "Paper A");
    const b = titled("B", "Paper B");
    const c = titled("C", "Paper C");
    const plugin = setup({ library: { serverID: "server", collections: [], items: [a, b, c], importedAt: 1 } });
    plugin.settings.translationBackend = "cli";
    plugin.processRunner = async () => ({ code: 0 });
    const env = await call(plugin, "zotero_translation", { action: "environment" });
    assert.equal(env.envelope.data.checks.healthy, true);
    assert.doesNotMatch(JSON.stringify(env.result), /apiKey|secretValue/i);
    plugin.settings.translationBackend = "server";
    plugin.settings.translationServerSecretName = "MINIMAX_API_KEY";
    plugin.httpRequest = async () => { throw new Error("connect ECONNREFUSED"); };
    plugin.getSecret = async () => "";
    const unhealthy = await call(plugin, "zotero_translation", { action: "environment" });
    assert.equal(unhealthy.envelope.data.checks.healthy, false);
    assert.deepEqual(unhealthy.envelope.data.checks.failed.sort(), ["health", "secret"]);
    plugin.initTranslationState();
    assert.equal((await call(plugin, "zotero_translation", { action: "status" })).envelope.data.counts.total, 0);
    plugin.translationJobs.set("A", { status: "running", mode: "mono", progress: 30, message: "working" });
    plugin.translationJobs.set("B", { status: "completed", mode: "dual", result: { key: "ATT2", exists: false } });
    const all = await call(plugin, "zotero_translation", { action: "status" });
    assert.equal(all.envelope.data.counts.running, 1);
    assert.equal(all.envelope.data.counts.completed, 1);
    const one = await call(plugin, "zotero_translation", { action: "status", itemKey: "A" });
    assert.equal(one.envelope.data.jobs[0].job.status, "running");
    assert.equal((await call(plugin, "zotero_translation", { action: "status", itemKey: "MISSING" })).envelope.code, "not_found");
    const queued = [];
    plugin.queueTranslations = async (keys, mode) => { queued.push({ keys, mode }); keys.forEach((key) => plugin.translationJobs.set(key, { status: "pending", mode })); };
    assert.equal((await call(plugin, "zotero_translation", { action: "submit", itemKey: "C", mode: "dual" })).envelope.ok, true);
    assert.deepEqual(queued[0], { keys: ["C"], mode: "dual" });
    assert.equal((await call(plugin, "zotero_translation", { action: "submit", itemKey: "C" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "zotero_translation", { action: "submit", itemKey: "MISSING", mode: "mono" })).envelope.code, "not_found");
    const cancelled = [];
    plugin.cancelTranslation = (key) => { cancelled.push(key); const job = plugin.translationJobs.get(key); if (job) plugin.translationJobs.set(key, { ...job, status: "cancelled" }); };
    plugin.translationJobs.set("A", { status: "running", mode: "mono" });
    const cancel = await call(plugin, "zotero_translation", { action: "cancel", itemKey: "A" });
    assert.equal(cancel.envelope.data.cancelled, true);
    assert.deepEqual(cancelled, ["A"]);
    const idle = await call(plugin, "zotero_translation", { action: "cancel", itemKey: "B" });
    assert.equal(idle.envelope.data.cancelled, false);
    plugin.translationJobs.delete("C");
    assert.equal((await call(plugin, "zotero_translation", { action: "cancel", itemKey: "C" })).envelope.code, "not_found");
    plugin.translationJobs.set("A", { status: "running", mode: "mono" });
    plugin.translationJobs.set("C", { status: "pending", mode: "dual" });
    let cancelledAll = false;
    plugin.cancelTranslations = () => { cancelledAll = true; for (const [key, job] of plugin.translationJobs) if (["running", "pending"].includes(job.status)) plugin.translationJobs.set(key, { ...job, status: "cancelled" }); };
    const allCancelled = await call(plugin, "zotero_translation", { action: "cancel_all" });
    assert.equal(allCancelled.envelope.data.cancelled, 2);
    assert.equal(cancelledAll, true);
    assert.equal((await call(plugin, "zotero_translation", { action: "bogus" })).envelope.code, "invalid_args");
});

test("zotero_workflow inspects queue directories read-only", async () => {
    const plugin = setup({ settings: { workflowQueueEnabled: true } });
    plugin.listWorkflowJobs = async (directory) => {
        if (directory === "pending") return [{ name: "job1.json", updated: 1 }];
        if (directory === "failed") return [{ name: "bad.json", updated: 2 }];
        return [];
    };
    plugin.readWorkflowJob = async (directory, name) => name === "job1.json"
        ? { id: "job1", type: "ensure_papers", status: "pending" }
        : { id: "bad1", type: "write_documents", status: "failed", error: "boom", result: { secretPayload: "hidden" } };
    const status = await call(plugin, "zotero_workflow", { action: "status" });
    assert.equal(status.envelope.data.directories.pending.count, 1);
    assert.equal(status.envelope.data.directories.pending.jobs[0].id, "job1");
    assert.equal(status.envelope.data.directories.failed.jobs[0].error, "boom");
    assert.doesNotMatch(JSON.stringify(status.result), /secretPayload/);
    const listed = await call(plugin, "zotero_workflow", { action: "list_jobs", directory: "pending" });
    assert.equal(listed.envelope.data.count, 1);
    assert.equal((await call(plugin, "zotero_workflow", { action: "list_jobs", directory: "bogus" })).envelope.code, "invalid_args");
    plugin.listWorkflowJobs = async () => { throw new Error("read dir failed"); };
    assert.equal((await call(plugin, "zotero_workflow", { action: "list_jobs" })).envelope.code, "failed");
    const errored = await call(plugin, "zotero_workflow", { action: "status" });
    assert.equal(errored.envelope.ok, true);
    assert.match(errored.envelope.data.directories.pending.error, /read dir failed/);
    assert.equal((await call(plugin, "zotero_workflow", { action: "bogus" })).envelope.code, "invalid_args");
});

test("write_documents overwrite executes only after strong confirmation check and phrase", async () => {
    const plugin = setup();
    const documents = [];
    plugin.writeDocuments = async (docs) => { documents.push(docs); return docs.map((doc) => ({ status: "written", path: doc.path, contentHash: "h" })); };
    const dom = installDialogDom();
    try {
        const waiting = await call(plugin, "write_documents", { documents: [{ path: "/Zotero/Paper", content: "text", onConflict: "overwrite" }] });
        assert.equal(waiting.envelope.status, "awaiting_confirmation");
        assert.equal(waiting.envelope.data.requiresConfirmation, true);
        assert.equal(documents.length, 0);
        const confirm = dom.get("[data-strong-confirm-button]");
        assert.equal(confirm.disabled, true);
        dom.get("[data-strong-confirm-check]").checked = true;
        dom.get("[data-strong-confirm-check]").emit("change");
        dom.get("[data-strong-confirm-title]").value = "覆盖写入";
        dom.get("[data-strong-confirm-title]").emit("input");
        assert.equal(confirm.disabled, false);
        confirm.emit("click");
        await tick();
        assert.equal(documents.length, 1);
        assert.equal(documents[0][0].onConflict, "overwrite");
    } finally {
        dom.restore();
    }
});

test("translate_paper validates mode and missing items", async () => {
    const plugin = setup({ library: { serverID: "server", collections: [], items: [titled("A", "Paper A")], importedAt: 1 } });
    plugin.initTranslationState();
    plugin.queueTranslations = async () => {};
    assert.equal((await call(plugin, "translate_paper", { itemKey: "A", mode: "bogus" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "translate_paper", { itemKey: "A" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "translate_paper", { itemKey: "MISSING", mode: "mono" })).envelope.code, "not_found");
});
test("ensure_papers validates paper payload and reports writer failure", async () => {
    const plugin = setup();
    plugin.ensurePapers = async (papers, options) => papers.map((paper) => ({ itemKey: "A", itemStatus: "created", title: paper.title, forceCreate: options.forceCreate }));
    const ok = await call(plugin, "ensure_papers", { papers: [{ title: "Paper" }], forceCreate: true });
    assert.equal(ok.envelope.ok, true);
    assert.equal(ok.envelope.data.papers[0].forceCreate, true);
    assert.equal((await call(plugin, "ensure_papers", {})).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: [] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: "bad" })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: Array.from({ length: 51 }, (_, index) => ({ title: `Paper ${index}` })) })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: [null] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: [{}] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: [{ title: "   " }] })).envelope.code, "invalid_args");
    assert.equal((await call(plugin, "ensure_papers", { papers: [{ title: "Paper" }], forceCreate: "yes" })).envelope.code, "invalid_args");
    plugin.ensurePapers = async () => { throw new Error("zotero down"); };
    const failed = await call(plugin, "ensure_papers", { papers: [{ title: "Paper" }] });
    assert.equal(failed.envelope.ok, false);
    assert.equal(failed.envelope.code, "failed");
});

test("refresh_library reports invalid notify and refresh failures", async () => {
    const plugin = setup();
    plugin.refreshLibrary = async () => {};
    const ok = await call(plugin, "refresh_library", {});
    assert.equal(ok.envelope.ok, true);
    assert.equal(ok.envelope.data.items, 0);
    assert.equal((await call(plugin, "refresh_library", { notify: "yes" })).envelope.code, "invalid_args");
    plugin.refreshLibrary = async () => { throw new Error("refresh failed"); };
    const failed = await call(plugin, "refresh_library", {});
    assert.equal(failed.envelope.ok, false);
    assert.equal(failed.envelope.code, "failed");
    assert.match(failed.envelope.error, /refresh failed/);
});

test("zotero_library reports failures for statistics, export, connection, environment, and binding checks", async () => {
    const plugin = setup();
    plugin.collectStatistics = async () => { throw new Error("stats failed"); };
    assert.equal((await call(plugin, "zotero_library", { action: "statistics" })).envelope.code, "failed");
    plugin.collectStatistics = async () => ({ totals: { items: 0 } });
    plugin.exportStatisticsCsv = async () => { throw new Error("disk full"); };
    assert.equal((await call(plugin, "zotero_library", { action: "export_statistics_csv" })).envelope.code, "failed");
    plugin.zoteroPage = async () => ({});
    const conn = await call(plugin, "zotero_library", { action: "check_connection" });
    assert.equal(conn.envelope.code, "failed");
    assert.match(conn.envelope.error, /Zotero 10\+ required/);
    plugin.zoteroPage = async () => { throw new Error("offline"); };
    assert.equal((await call(plugin, "zotero_library", { action: "check_connection" })).envelope.code, "failed");
    plugin.agentEnvironmentReport = async () => ({ rows: [], checks: {} });
    assert.equal((await call(plugin, "zotero_library", { action: "environment_check" })).envelope.ok, true);
    plugin.agentEnvironmentReport = async () => { throw new Error("env failed"); };
    assert.equal((await call(plugin, "zotero_library", { action: "environment_check" })).envelope.code, "failed");
    plugin.inspectBindingIssues = async () => { throw new Error("binding failed"); };
    assert.equal((await call(plugin, "zotero_library", { action: "binding_check" })).envelope.code, "failed");
    plugin.inspectBindingIssues = async () => [{ item: { key: "A", data: { title: "Paper" } }, itemKey: "A", binding: { parentDocId: "d1", noteDocId: "d2" }, inspection: { boundParentExists: false, boundNoteExists: true } }];
    const issues = await call(plugin, "zotero_library", { action: "binding_check" });
    assert.equal(issues.envelope.data.count, 1);
    plugin.collectStatistics = async () => ({ totals: { items: 0 } });
    plugin.exportStatisticsCsv = async () => ({ path: "data/storage/petal/stat.csv", rows: 0 });
    const exported = await call(plugin, "zotero_library", { action: "export_statistics_csv" });
    assert.equal(exported.envelope.ok, true);
});

test("zotero_settings complete_onboarding writes the flag and reports write failure", async () => {
    const plugin = setup();
    const done = await call(plugin, "zotero_settings", { action: "complete_onboarding" });
    assert.equal(done.envelope.ok, true);
    assert.equal(done.envelope.data.onboardingCompleted, true);
    assert.equal(plugin.settings.onboardingCompleted, true);
    plugin.updateSettings = async () => { throw new Error("settings write failed"); };
    const failed = await call(plugin, "zotero_settings", { action: "complete_onboarding" });
    assert.equal(failed.envelope.ok, false);
    assert.equal(failed.envelope.code, "failed");
});
