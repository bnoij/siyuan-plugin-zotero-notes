const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, dialogInstances, setDialogFactory, setActiveEditor } = require("./helpers/load-plugin.js");

let opened = [];
let lastDialog = null;

function makeNode() {
    const handlers = {};
    return {
        textContent: "",
        className: "",
        type: "",
        children: [],
        classList: { add() {} },
        append(...children) { this.children.push(...children); },
        addEventListener(type, handler) { handlers[type] = handler; },
        handlers
    };
}

setDialogFactory(() => {
    const list = makeNode();
    const cancel = makeNode();
    const openPdf = makeNode();
    const nodes = {
        ".b3-dialog__container": makeNode(),
        ".b3-dialog__content": makeNode(),
        ".b3-dialog__action": makeNode(),
        ".siyuan-plugin-zotero-notes__annotation-list": list,
        ".b3-button--cancel": cancel,
        "[data-annotation-pdf]": openPdf
    };
    const element = { querySelector: (selector) => nodes[selector] || makeNode() };
    lastDialog = { element, list, cancel, openPdf };
    return element;
});

function withWindow(run) {
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    opened = [];
    globalThis.window = { open: (uri) => { opened.push(uri); } };
    globalThis.document = { createElement: () => makeNode() };
    return Promise.resolve().then(run).finally(() => {
        globalThis.window = previousWindow;
        globalThis.document = previousDocument;
    });
}

test("pdfAttachments accepts PDF content types and .pdf filenames", () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER1");
    item.attachments = [
        { key: "A1", data: { itemType: "attachment", contentType: "application/pdf" } },
        { key: "A2", data: { itemType: "attachment", filename: "paper.PDF" } },
        { key: "A3", data: { itemType: "attachment", contentType: "text/html" } }
    ];
    assert.deepEqual(plugin.pdfAttachments(item).map((attachment) => attachment.key), ["A1", "A2"]);
});

test("pdfAttachments skips URL-type attachments that have no file", () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER1");
    item.attachments = [
        { key: "U1", data: { itemType: "attachment", contentType: "application/pdf", linkMode: "imported_url" } },
        { key: "F1", data: { itemType: "attachment", contentType: "application/pdf", linkMode: "imported_file" } },
        { key: "U2", data: { itemType: "attachment", filename: "paper.pdf", linkMode: "linked_url" } },
        { key: "F2", data: { itemType: "attachment", filename: "other.pdf", linkMode: "linked_file" } }
    ];
    assert.deepEqual(plugin.pdfAttachments(item).map((attachment) => attachment.key), ["F1", "F2"]);
});

test("openItemPdf prefers a file attachment over a URL attachment", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        item.attachments = [
            { key: "U1", data: { contentType: "application/pdf", linkMode: "imported_url" } },
            { key: "F1", data: { contentType: "application/pdf", linkMode: "imported_file" } }
        ];
        const result = await plugin.openItemPdf(item);
        assert.equal(result.attachmentKey, "F1");
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/F1"]);
    });
});

test("openItemPdf reports no attachment when only URL attachments exist", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        item.attachments = [{ key: "U1", data: { contentType: "application/pdf", linkMode: "linked_url" } }];
        plugin.zoteroRequest = async () => ({ data: [{ key: "U2", data: { itemType: "attachment", contentType: "application/pdf", linkMode: "imported_url" } }] });
        const result = await plugin.openItemPdf(item);
        assert.deepEqual(result, { status: "aborted" });
        assert.deepEqual(opened, []);
    });
});

test("openItemPdf opens the first PDF attachment in Zotero", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        item.attachments = [{ key: "PDF1", data: { contentType: "application/pdf" } }];
        const result = await plugin.openItemPdf(item);
        assert.deepEqual(result, { status: "opened", attachmentKey: "PDF1" });
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1"]);
    });
});

test("openItemPdf falls back to a live children query", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        const paths = [];
        plugin.zoteroRequest = async (path) => {
            paths.push(path);
            return { data: [{ key: "PDF9", data: { itemType: "attachment", contentType: "application/pdf" } }] };
        };
        const result = await plugin.openItemPdf(item);
        assert.equal(result.attachmentKey, "PDF9");
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF9"]);
        assert.equal(paths.length, 1);
    });
});

test("openItemPdf reports no attachment without opening anything", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        plugin.zoteroRequest = async () => ({ data: [{ key: "N1", data: { itemType: "note" } }] });
        const result = await plugin.openItemPdf(item);
        assert.deepEqual(result, { status: "aborted" });
        assert.deepEqual(opened, []);
    });
});

test("annotationUri prefers the page index and falls back to a numeric page label", () => {
    const plugin = makePlugin();
    assert.equal(plugin.annotationUri({ key: "ANNO1", attachmentKey: "PDF1", data: { pageLabel: "xii", position: { pageIndex: 11 } } }), "zotero://open-pdf/library/items/PDF1?page=12&annotation=ANNO1");
    assert.equal(plugin.annotationUri({ key: "ANNO2", attachmentKey: "PDF1", data: { position: { pageIndex: 3 } } }), "zotero://open-pdf/library/items/PDF1?page=4&annotation=ANNO2");
    assert.equal(plugin.annotationUri({ key: "ANNO3", attachmentKey: "PDF1", data: { pageLabel: "7" } }), "zotero://open-pdf/library/items/PDF1?page=7&annotation=ANNO3");
    assert.equal(plugin.annotationUri({ key: "ANNO4", attachmentKey: "PDF1", data: { pageLabel: "xii" } }), "zotero://open-pdf/library/items/PDF1?annotation=ANNO4");
    assert.equal(plugin.annotationUri({ key: "ANNO5", attachmentKey: "PDF1", data: {} }), "zotero://open-pdf/library/items/PDF1?annotation=ANNO5");
});

test("a Zotero link click is handed to the system instead of SiYuan", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const anchor = { getAttribute: (name) => (name === "data-href" ? "zotero://open-pdf/library/items/PDF1?page=2" : null) };
        let prevented = 0;
        let stopped = 0;
        plugin.handleZoteroLinkClick({
            button: 0,
            target: { closest: (selector) => (selector.includes("zotero://") ? anchor : null) },
            preventDefault: () => { prevented += 1; },
            stopPropagation: () => { stopped += 1; }
        });
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1?page=2"]);
        assert.equal(prevented, 1);
        assert.equal(stopped, 1);
        opened = [];
        plugin.handleZoteroLinkClick({ button: 0, target: { closest: () => null }, preventDefault() {}, stopPropagation() {} });
        plugin.handleZoteroLinkClick({ button: 1, target: { closest: () => anchor }, preventDefault() {}, stopPropagation() {} });
        assert.deepEqual(opened, []);
    });
});

test("a Zotero link rendered as a plain href anchor is also intercepted", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const anchor = { getAttribute: (name) => (name === "href" ? "zotero://open-pdf/library/items/PAPER1?page=2" : null) };
        let prevented = 0;
        plugin.handleZoteroLinkClick({
            button: 0,
            target: { closest: (selector) => (selector.includes("zotero://") ? anchor : null) },
            preventDefault: () => { prevented += 1; },
            stopPropagation() {}
        });
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PAPER1?page=2"]);
        assert.equal(prevented, 1);
    });
});

test("an ordinary link is left to SiYuan", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const anchor = { getAttribute: (name) => (name === "href" ? "https://example.com" : null) };
        let prevented = 0;
        plugin.handleZoteroLinkClick({
            button: 0,
            target: { closest: () => anchor },
            preventDefault: () => { prevented += 1; },
            stopPropagation() {}
        });
        assert.deepEqual(opened, []);
        assert.equal(prevented, 0);
    });
});

test("the annotation picker lists annotations and jumps to the clicked one", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        plugin.fetchAnnotations = async () => [
            { key: "ANNO1", attachmentKey: "PDF1", data: { pageLabel: "7", position: { pageIndex: 6 }, annotationText: "First", annotationComment: "Note" } },
            { key: "ANNO2", attachmentKey: "PDF1", data: { pageLabel: "9", annotationText: "Second" } }
        ];
        const before = dialogInstances.length;
        const pending = plugin.openAnnotationPicker(item);
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(dialogInstances.length, before + 1);
        assert.equal(lastDialog.list.children.length, 2);
        const firstRow = lastDialog.list.children[0];
        firstRow.children.at(-1).handlers.click();
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1?page=7&annotation=ANNO1"]);
        dialogInstances.at(-1).destroy();
        assert.deepEqual(await pending, { status: "cancelled" });
    });
});

test("openAnnotationPicker reports when there is nothing to jump to", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        plugin.fetchAnnotations = async () => [];
        const before = dialogInstances.length;
        const result = await plugin.openAnnotationPicker(item);
        assert.deepEqual(result, { status: "aborted" });
        assert.equal(dialogInstances.length, before);
    });
});

test("captureZoteroLink remembers a right-clicked Zotero link and forgets other targets", () => {
    const plugin = makePlugin();
    const anchor = { getAttribute: (name) => (name === "data-href" ? "zotero://open-pdf/library/items/PDF1?page=2" : null) };
    const stored = plugin.captureZoteroLink({ target: { closest: (selector) => (selector.includes("zotero://") ? anchor : null) } });
    assert.equal(stored.href, "zotero://open-pdf/library/items/PDF1?page=2");
    assert.equal(plugin.freshZoteroLink().href, stored.href);
    plugin.captureZoteroLink({ target: { closest: () => null } });
    assert.equal(plugin.freshZoteroLink(), null);
});

test("freshZoteroLink ignores a stale right-click context", () => {
    const plugin = makePlugin();
    plugin.zoteroLinkContext = { href: "zotero://select/library/items/PAPER1", at: Date.now() - 9000 };
    assert.equal(plugin.freshZoteroLink(), null);
    plugin.zoteroLinkContext = { href: "zotero://select/library/items/PAPER1", at: Date.now() - 1000 };
    assert.equal(plugin.freshZoteroLink().href, "zotero://select/library/items/PAPER1");
});

test("the right-click entry is appended to the host link menu without duplicates", async () => {
    await withWindow(async () => {
        // 先让前一个用例遗留的补菜单定时器跑完（此时 document 没有 querySelectorAll，它们会直接返回）。
        await new Promise((resolve) => setTimeout(resolve, 5));
        const plugin = makePlugin();
        const items = [];
        let closed = 0;
        const menu = {
            children: [],
            getBoundingClientRect: () => ({ width: 200, height: 100 }),
            querySelectorAll: () => items,
            append(child) {
                this.children.push(child);
                items.push({ textContent: (child.children || []).map((node) => node.textContent).join("") });
            }
        };
        globalThis.window.siyuan = { menus: [{ element: menu, remove() { closed += 1; } }] };
        const previousDocument = globalThis.document;
        globalThis.document = {
            createElement: () => makeNode(),
            querySelectorAll: (selector) => (selector === ".b3-menu" ? [menu] : [])
        };
        try {
            const anchor = { getAttribute: (name) => (name === "data-href" ? "zotero://open-pdf/library/items/PDF1?annotation=ANNO1" : null) };
            const event = { target: { closest: (selector) => (selector.includes("zotero://") ? anchor : null) } };
            plugin.captureZoteroLink(event);
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(menu.children.length, 1);
            menu.children[0].handlers.click({});
            assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1?annotation=ANNO1"]);
            assert.equal(closed, 1, "the host menu must be closed after the entry is used");
            plugin.captureZoteroLink(event);
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(menu.children.length, 1);
        } finally {
            globalThis.document = previousDocument;
        }
    });
});

test("the dock keeps the PDF jump entries enabled without a binding", () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER1");
    for (const binding of [null, { parentDocId: "doc", noteDocId: "note" }]) {
        const secondary = plugin.dockActionModel(item, binding).secondary;
        const openPdf = secondary.find((entry) => entry.label === plugin.t("openPdf"));
        const jump = secondary.find((entry) => entry.label === plugin.t("jumpToAnnotation"));
        assert.ok(openPdf);
        assert.ok(jump);
        assert.equal(openPdf.disabled, false);
        assert.equal(jump.disabled, false);
    }
});

test("the document menu offers the jump entries for a bound document", async () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER1");
    plugin.library.items = [item];
    plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
    plugin.recoveryRequired = new Set();
    const labels = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => labels.push(entry.label) });
    assert.ok(labels.includes(plugin.t("openPdf")));
    assert.ok(labels.includes(plugin.t("jumpToAnnotation")));
});

test("right-clicking a Zotero link adds an open-in-Zotero entry", async () => {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    plugin.zoteroLinkContext = { href: "zotero://open-pdf/library/items/PDF1?page=2", at: Date.now() };
    const labels = [];
    await plugin.addDocumentMenuItems("doc1", { addItem: (entry) => labels.push(entry.label) });
    assert.ok(labels.includes(plugin.t("openZoteroLink")));
});

test("document commands resolve the bound item of the active document", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        const item = remoteItem("PAPER1");
        item.attachments = [{ key: "PDF1", data: { contentType: "application/pdf" } }];
        plugin.library.items = [item];
        plugin.bindings = { "server:PAPER1": { serverID: "server", itemKey: "PAPER1", parentDocId: "doc1", noteDocId: "note1" } };
        setActiveEditor({ protyle: { block: { rootID: "note1" } } });
        try {
            assert.equal(plugin.activeDocumentItem(), item);
            const result = await plugin.openActiveDocumentPdf();
            assert.equal(result.status, "opened");
            assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1"]);
        } finally {
            setActiveEditor(null);
        }
    });
});

test("document commands report when the document is not bound", async () => {
    await withWindow(async () => {
        const plugin = makePlugin();
        setActiveEditor({ protyle: { block: { rootID: "other" } } });
        try {
            assert.deepEqual(await plugin.openActiveDocumentPdf(), { status: "aborted" });
            assert.deepEqual(await plugin.openActiveDocumentAnnotations(), { status: "aborted" });
            assert.deepEqual(opened, []);
        } finally {
            setActiveEditor(null);
        }
    });
});
