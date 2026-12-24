const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, setActiveEditor } = require("./helpers/load-plugin.js");

function collectMenu(build) {
    const items = [];
    build({ addItem: (entry) => items.push(entry) });
    return items;
}

function makeNode(tag = "div") {
    const handlers = {};
    const attributes = {};
    const node = {
        tagName: String(tag || "div").toUpperCase(),
        className: "",
        textContent: "",
        children: [],
        style: {},
        offsetWidth: 320,
        offsetHeight: 120,
        attributes,
        setAttribute(name, value) { attributes[name] = value; },
        getAttribute(name) { return attributes[name]; },
        append(...children) { this.children.push(...children); },
        addEventListener(type, handler) { handlers[type] = handler; },
        remove() {},
        contains(other) { return other === this || this.children.includes(other); },
        handlers
    };
    node.classList = {
        add(name) { node.className = [node.className, name].filter(Boolean).join(" "); },
        contains(name) { return String(node.className || "").split(/\s+/).includes(name); }
    };
    return node;
}

function makeDocumentStub(menus) {
    return {
        createElement: (tag) => makeNode(tag),
        createElementNS: (_namespace, tag) => makeNode(tag),
        body: { children: [], append(child) { this.children.push(child); } },
        querySelectorAll: (selector) => (selector === ".b3-menu" ? menus : [])
    };
}

function menuLabels(menu) {
    return menu.items.map((item) => (item.children || []).map((child) => child.textContent || "").join(""));
}

function withDom(run) {
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const opened = [];
    const listeners = [];
    const body = { children: [], append(child) { this.children.push(child); } };
    globalThis.window = {
        innerWidth: 1280,
        innerHeight: 800,
        open: (uri) => { opened.push(uri); },
        addEventListener: (type, handler) => { listeners.push({ type, handler }); },
        removeEventListener: (type, handler) => {
            const index = listeners.findIndex((entry) => entry.type === type && entry.handler === handler);
            if (index >= 0) listeners.splice(index, 1);
        }
    };
    globalThis.document = { createElement: () => makeNode(), body };
    return Promise.resolve().then(() => run({ opened, listeners, body })).finally(() => {
        globalThis.window = previousWindow;
        globalThis.document = previousDocument;
    });
}

function fakeMenu() {
    const container = makeNode("div");
    container.className = "b3-menu__items";
    const labels = () => {
        const found = [];
        const walk = (node) => {
            if (node.className === "b3-menu__label") found.push(node);
            (node.children || []).forEach(walk);
        };
        walk(container);
        return found;
    };
    return {
        container,
        items: container.children,
        children: [container],
        getBoundingClientRect: () => ({ width: 200, height: 100 }),
        querySelectorAll: (selector) => (selector === ".b3-menu__label" ? labels() : []),
        append(child) { container.append(child); }
    };
}

test("the top bar menu exposes thirteen localized entries", () => {
    const plugin = makePlugin();
    const labels = collectMenu((menu) => plugin.populateMainMenu(menu)).map((entry) => entry.label);
    assert.equal(labels.length, 13);
    for (const key of ["openZoteroDock", "openNotePicker", "refresh", "insertCitation", "exportContent", "syncConnectedCitations", "paperDatabase", "readingStatistics", "libraryManager", "intakeTitle", "importPapers", "advancedImport", "settings"]) {
        assert.ok(labels.includes(plugin.t(key)), "missing " + key);
    }
});

test("the dock item menu exposes the fourteen item actions in order", () => {
    const plugin = makePlugin();
    const model = plugin.dockActionModel(remoteItem("PAPER1"), { parentDocId: "doc", noteDocId: "note" });
    assert.equal(model.primary.label, plugin.t("openNote"));
    assert.deepEqual(model.secondary.map((entry) => entry.label), [
        plugin.t("resourcePage"),
        plugin.t("refreshMetadata"),
        plugin.t("syncNote"),
        plugin.t("importAnnotations"),
        plugin.t("importAttachments"),
        plugin.t("openPdf"),
        plugin.t("jumpToAnnotation"),
        plugin.t("translatePdf"),
        plugin.t("moveToLibrary"),
        plugin.t("setReadState"),
        plugin.t("editItem"),
        plugin.t("relatedOpen"),
        plugin.t("openZotero"),
        plugin.t("deleteItem")
    ]);
});

test("an unbound document menu offers citation, export and connected citations", async () => {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    const items = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => items.push(entry) });
    assert.deepEqual(items.map((entry) => entry.label), [plugin.t("insertCitation"), plugin.t("exportDocument"), plugin.t("syncConnectedCitations")]);
});

test("a bound document menu offers every item action including move to library", async () => {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    const item = remoteItem("PAPER1");
    plugin.library.items = [item];
    plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
    const items = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => items.push(entry) });
    assert.deepEqual(items.map((entry) => entry.label), [
        plugin.t("insertCitation"),
        plugin.t("openNote"),
        plugin.t("refreshMetadata"),
        plugin.t("syncNote"),
        plugin.t("importAnnotations"),
        plugin.t("openPdf"),
        plugin.t("jumpToAnnotation"),
        plugin.t("translatePdf"),
        plugin.t("moveToLibrary"),
        plugin.t("setReadState"),
        plugin.t("editItem"),
        plugin.t("relatedOpen"),
        plugin.t("openZotero"),
        plugin.t("deleteItem")
    ]);
});

test("a fresh citation anchor adds the citation entries to the document menu", async () => {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    plugin.citationContext = { href: "zotero://select/library/items/PAPER1?f=numeric&zkeys=PAPER1", keys: ["PAPER1"], form: "numeric", blockId: "b1", docId: "", at: Date.now() };
    const items = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => items.push(entry) });
    assert.deepEqual(items.slice(0, 5).map((entry) => entry.label), [
        plugin.t("editCitation") + "…",
        plugin.t("citationForm"),
        plugin.t("citationStyle") + "…",
        plugin.t("locateCitation"),
        plugin.t("refreshCitations")
    ]);
    assert.deepEqual(items[1].submenu.map((entry) => entry.label), [
        plugin.t("citationFormNumeric"),
        plugin.t("citationFormAuthorDate"),
        plugin.t("citationFormNarrative")
    ]);
});

test("right-clicking a citation link appends the link entry and the citation entries", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        const menu = fakeMenu();
        plugin.zoteroLinkContext = { href: "zotero://select/library/items/PAPER1?f=numeric&zkeys=PAPER1", at: Date.now() };
        plugin.citationContext = { href: "zotero://select/library/items/PAPER1?f=numeric&zkeys=PAPER1", keys: ["PAPER1"], form: "numeric", blockId: "b1", docId: "", at: Date.now() };
        const previousDocument = globalThis.document;
        globalThis.document = makeDocumentStub([menu]);
        try {
            plugin.appendZoteroLinkMenuItem();
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.deepEqual(menuLabels(menu), [
                plugin.t("openZoteroLink"),
                plugin.t("editCitation") + "…",
                plugin.t("citationFormNumeric"),
                plugin.t("citationFormAuthorDate"),
                plugin.t("citationFormNarrative"),
                plugin.t("citationStyle") + "…",
                plugin.t("locateCitation"),
                plugin.t("refreshCitations")
            ]);
        } finally {
            globalThis.document = previousDocument;
        }
    });
});

test("right-clicking a non-citation link appends only the link entry", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        const menu = fakeMenu();
        plugin.zoteroLinkContext = { href: "zotero://open-pdf/library/items/PDF1?page=2", at: Date.now() };
        const previousDocument = globalThis.document;
        globalThis.document = makeDocumentStub([menu]);
        try {
            plugin.appendZoteroLinkMenuItem();
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.deepEqual(menuLabels(menu), [plugin.t("openZoteroLink")]);
        } finally {
            globalThis.document = previousDocument;
        }
    });
});

test("the interaction commands register sixteen commands and three slash commands", () => {
    const plugin = makePlugin();
    const commands = [];
    plugin.addCommand = (command) => commands.push(command);
    plugin.registerDocumentMenus = () => {};
    plugin.registerInteractionCommands();
    assert.deepEqual(commands.map((command) => command.langKey).sort(), [
        "advancedImport",
        "checkZoteroConnection",
        "environmentCheck",
        "exportContent",
        "importPapers",
        "insertCitation",
        "jumpToAnnotation",
        "openNotePicker",
        "openPaperPdf",
        "openZoteroDock",
        "openZoteroSettings",
        "readingStatistics",
        "replayOnboarding",
        "resourcePage",
        "syncConnectedCitations",
        "undoCitation"
    ].sort());
    assert.equal(commands.find((command) => command.langKey === "undoCitation").hotkey, "Ctrl+Alt+Z");
    assert.equal(plugin.protyleSlash.length, 3);
});

test("the agent capabilities register the full capability set in builder order", () => {
    const plugin = makePlugin();
    const names = [];
    plugin.registerAgentCapability = (action) => { names.push(action.name); return action.name; };
    plugin.eventBus = { on() {}, off() {} };
    plugin.registerAgentActions();
    assert.deepEqual(names, ["ensure_papers","write_documents","refresh_library","translate_paper","zotero_library","zotero_ui","zotero_paper","zotero_item","zotero_attachments","zotero_related","zotero_reading","zotero_citations","zotero_export","zotero_import","zotero_libraries","zotero_settings","zotero_translation","zotero_workflow"]);
});



test("documentMenuEntries mirrors the host menu labels for unbound and bound documents", async () => {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    const unbound = plugin.documentMenuEntries("doc1").entries.map((entry) => entry.label);
    assert.deepEqual(unbound, [plugin.t("insertCitation"), plugin.t("exportDocument"), plugin.t("syncConnectedCitations")]);
    const item = remoteItem("PAPER1");
    plugin.library.items = [item];
    plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
    const bound = plugin.documentMenuEntries("doc1").entries.map((entry) => entry.label);
    const items = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => items.push(entry.label) });
    assert.deepEqual(bound, items);
});

test("the editor block menu appends the document entries and dedupes by label", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        plugin.recoveryRequired = new Set();
        const item = remoteItem("PAPER1");
        plugin.library.items = [item];
        plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
        const menu = fakeMenu();
        const previousDocument = globalThis.document;
        globalThis.document = makeDocumentStub([menu]);
        setActiveEditor({ protyle: { block: { rootID: "doc1" } } });
        try {
            plugin.appendEditorMenuItems();
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.deepEqual(menuLabels(menu), [
                plugin.t("insertCitation"),
                plugin.t("openNote"),
                plugin.t("refreshMetadata"),
                plugin.t("syncNote"),
                plugin.t("importAnnotations"),
                plugin.t("openPdf"),
                plugin.t("jumpToAnnotation"),
                plugin.t("translatePdf"),
                plugin.t("moveToLibrary"),
                plugin.t("setReadState"),
                plugin.t("editItem"),
                plugin.t("relatedOpen"),
                plugin.t("openZotero"),
                plugin.t("deleteItem")
            ]);
            plugin.appendEditorMenuItems();
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(menu.items.length, 14);
        } finally {
            setActiveEditor(null);
            globalThis.document = previousDocument;
        }
    });
});

test("appended menu entries mirror the host item structure inside the items container", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        plugin.recoveryRequired = new Set();
        const item = remoteItem("PAPER1");
        plugin.library.items = [item];
        plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
        const menu = fakeMenu();
        const previousDocument = globalThis.document;
        globalThis.document = makeDocumentStub([menu]);
        setActiveEditor({ protyle: { block: { rootID: "doc1" } } });
        try {
            plugin.appendEditorMenuItems();
            await new Promise((resolve) => setTimeout(resolve, 5));
            for (const node of menu.items) {
                assert.equal(node.tagName, "BUTTON");
                assert.equal(node.className, "b3-menu__item");
                assert.equal(node.type, "button");
                const icon = node.children[0];
                assert.equal(icon.tagName, "SVG");
                assert.equal(icon.getAttribute("class"), "b3-menu__icon");
                assert.equal(icon.children[0].getAttribute("xlink:href"), icon.children[0].getAttribute("href"));
                const label = node.children[1];
                assert.equal(label.className, "b3-menu__label");
                assert.ok(label.textContent.length > 0);
            }
            const openPdf = menu.items.find((node) => node.children[1].textContent === plugin.t("openPdf"));
            assert.equal(openPdf.children[0].children[0].getAttribute("href"), "#zoteroNotesIconPdf");
            const jump = menu.items.find((node) => node.children[1].textContent === plugin.t("jumpToAnnotation"));
            assert.equal(jump.children[0].children[0].getAttribute("href"), "#zoteroNotesIconAnnotation");
            const openZotero = menu.items.find((node) => node.children[1].textContent === plugin.t("openZotero"));
            assert.equal(openZotero.children[0].children[0].getAttribute("href"), "#zoteroNotesIconZotero");
            const related = menu.items.find((node) => node.children[1].textContent === plugin.t("relatedOpen"));
            assert.equal(related.children[0].children[0].getAttribute("href"), "#iconLink");
            assert.notEqual(openPdf.children[0].children[0].getAttribute("href"), openZotero.children[0].children[0].getAttribute("href"));
            assert.notEqual(jump.children[0].children[0].getAttribute("href"), related.children[0].children[0].getAttribute("href"));
            const openNote = menu.items.find((node) => node.children[1].textContent === plugin.t("openNote"));
            assert.equal(openNote.children[0].children[0].getAttribute("href"), "#zoteroNotesIconNote");
            const insertCitation = menu.items.find((node) => node.children[1].textContent === plugin.t("insertCitation"));
            assert.equal(insertCitation.children[0].children[0].getAttribute("href"), "#iconLink");
        } finally {
            setActiveEditor(null);
            globalThis.document = previousDocument;
        }
    });
});

test("the context menu routes link right-clicks to the link menu and editor right-clicks to the editor menu", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        const calls = [];
        plugin.appendZoteroLinkMenuItem = () => { calls.push("link"); };
        plugin.appendEditorMenuItems = () => { calls.push("editor"); };
        plugin.handleContextMenu({ target: { closest: (selector) => (selector === ".protyle" ? {} : null) } });
        assert.deepEqual(calls, ["editor"]);
        const linkNode = { getAttribute: (name) => (name === "data-href" ? "zotero://open-pdf/library/items/PDF1" : null) };
        plugin.handleContextMenu({ target: { closest: (selector) => (selector.includes("zotero://") ? linkNode : selector === ".protyle" ? {} : null) } });
        assert.deepEqual(calls, ["editor", "link"]);
        plugin.handleContextMenu({ target: { closest: () => null } });
        assert.deepEqual(calls, ["editor", "link"]);
    });
});
