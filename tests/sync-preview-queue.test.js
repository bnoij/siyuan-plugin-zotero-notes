const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, dialogInstances, setDialogFactory } = require("./helpers/load-plugin.js");

let lastDialog = null;

function makeButton() {
    const handlers = {};
    return {
        textContent: "",
        disabled: false,
        handlers,
        addEventListener(type, handler) { handlers[type] = handler; }
    };
}

function makeNode() {
    return {
        textContent: "",
        innerHTML: "",
        children: [],
        classList: { add() {} },
        append(...children) { this.children.push(...children); },
        addEventListener() {},
        querySelector() { return makeNode(); },
        querySelectorAll() { return []; }
    };
}

function makeDialogElement() {
    const buttons = [makeButton(), makeButton()];
    const root = makeNode();
    root.querySelectorAll = (selector) => (selector === "button" ? buttons : []);
    return { element: root, buttons };
}

setDialogFactory(() => {
    lastDialog = makeDialogElement();
    return lastDialog.element;
});

const ITEM = "ITEM1";

function setup() {
    const plugin = makePlugin();
    plugin.bindings = { "server:ITEM1": { serverID: "server", itemKey: ITEM, parentDocId: "paper", noteDocId: "note" } };
    plugin.recoveryRequired = new Set();
    plugin.library.items = [remoteItem(ITEM)];
    plugin.markItemRow = () => {};
    plugin.sanitizeNoteHTML = async (html) => ({ html, warnings: [] });
    plugin.saveBinding = async () => {};
    plugin.syncNote = async () => {};
    plugin.request = async (url) => {
        if (url === "/api/lute/copyStdMarkdown") return "# Note\n\nBody text";
        if (url === "/api/lute/md2html") return { html: "<p>Body text</p>" };
        throw new Error(`Unexpected request ${url}`);
    };
    return plugin;
}

function withDocument(run) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement: () => ({
            className: "",
            textContent: "",
            classList: { add() {} },
            append() {},
            addEventListener() {},
            setAttribute() {}
        })
    };
    return Promise.resolve()
        .then(run)
        .finally(() => { globalThis.document = previous; });
}

async function waitForDialog(before) {
    for (let attempt = 0; attempt < 50 && dialogInstances.length === before; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(dialogInstances.length, before + 1, "预览对话框没有打开");
    return dialogInstances.at(-1);
}

test("an open note preview does not block the next queued operation", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const plugin = setup();
        const before = dialogInstances.length;
        const pending = plugin.previewNoteSync(remoteItem(ITEM));
        const dialog = await waitForDialog(before);

        let ran = false;
        await plugin.enqueue(async () => { ran = true; });
        assert.equal(ran, true, "预览对话框打开期间队列被占住");

        dialog.destroy();
        assert.deepEqual(await pending, { status: "cancelled" });
    });
});

test("the document menu sync entry opens the preview without holding the queue", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const plugin = setup();
        const { entries } = plugin.documentMenuEntries("paper");
        const sync = entries.find((entry) => entry.label === plugin.t("syncNote"));
        assert.ok(sync, "文档菜单里没有回传 Note 入口");

        const before = dialogInstances.length;
        const pending = sync.run();
        const dialog = await waitForDialog(before);

        let ran = false;
        await plugin.enqueue(async () => { ran = true; });
        assert.equal(ran, true, "文档菜单回传入口占住了操作队列");

        dialog.destroy();
        await pending;
    });
});
