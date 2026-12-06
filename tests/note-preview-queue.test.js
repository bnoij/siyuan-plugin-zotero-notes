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

function setup({ request, syncNote } = {}) {
    const plugin = makePlugin();
    plugin.bindings = { "server:ITEM1": { serverID: "server", itemKey: ITEM, parentDocId: "paper", noteDocId: "note" } };
    plugin.markItemRow = () => {};
    plugin.sanitizeNoteHTML = async (html) => ({ html, warnings: [] });
    plugin.saveBinding = async () => {};
    plugin.syncNote = syncNote || (async () => {});
    plugin.request = request || (async (url) => {
        if (url === "/api/lute/copyStdMarkdown") return "# Note\n\nBody text";
        if (url === "/api/lute/md2html") return { html: "<p>Body text</p>" };
        throw new Error(`Unexpected request ${url}`);
    });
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

test("an open note preview does not block other queued operations", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const plugin = setup();
        const before = dialogInstances.length;
        const pending = plugin.previewNoteSync(remoteItem(ITEM));
        const dialog = await waitForDialog(before);
        let ran = false;
        await plugin.enqueue(async () => { ran = true; });
        assert.equal(ran, true, "对话框打开期间队列被占住");
        dialog.destroy();
        assert.deepEqual(await pending, { status: "cancelled" });
    });
});

test("the dock sync action opens the preview without holding the queue", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const plugin = setup();
        const binding = plugin.bindings["server:ITEM1"];
        const model = plugin.dockActionModel(remoteItem(ITEM), binding);
        const sync = model.secondary.find((entry) => entry.label === plugin.t("syncNote"));
        const before = dialogInstances.length;
        const pending = sync.onClick();
        const dialog = await waitForDialog(before);
        let ran = false;
        await plugin.enqueue(async () => { ran = true; });
        assert.equal(ran, true, "Dock 回传入口占住了操作队列");
        dialog.destroy();
        await pending;
    });
});

test("confirming the preview writes through the queue after earlier operations", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const order = [];
        const plugin = setup({ syncNote: async () => { order.push("sync"); } });
        const before = dialogInstances.length;
        const pending = plugin.previewNoteSync(remoteItem(ITEM));
        await waitForDialog(before);
        const other = plugin.enqueue(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            order.push("other");
        });
        await lastDialog.buttons[1].handlers.click();
        assert.deepEqual(await pending, { status: "synced" });
        await other;
        assert.deepEqual(order, ["other", "sync"]);
    });
});

test("a failed write reports failed and leaves the queue usable", { timeout: 2000 }, async () => {
    await withDocument(async () => {
        const plugin = setup({
            syncNote: async () => {
                const error = new Error("conflict");
                error.status = 412;
                throw error;
            }
        });
        const before = dialogInstances.length;
        const pending = plugin.previewNoteSync(remoteItem(ITEM));
        await waitForDialog(before);
        await lastDialog.buttons[1].handlers.click();
        assert.deepEqual(await pending, { status: "failed" });
        let ran = false;
        await plugin.enqueue(async () => { ran = true; });
        assert.equal(ran, true, "回传失败后队列没有恢复");
    });
});

test("a failed export rejects without opening a dialog and keeps the queue usable", { timeout: 2000 }, async () => {
    const plugin = setup({
        request: async (url) => {
            if (url === "/api/lute/copyStdMarkdown") throw new Error("export failed");
            throw new Error(`Unexpected request ${url}`);
        }
    });
    const before = dialogInstances.length;
    await assert.rejects(() => plugin.previewNoteSync(remoteItem(ITEM)), /export failed/);
    assert.equal(dialogInstances.length, before, "导出失败时不应打开对话框");
    let ran = false;
    await plugin.enqueue(async () => { ran = true; });
    assert.equal(ran, true, "导出失败后队列没有恢复");
});

test("enqueueStrict rethrows while enqueue reports and resolves", { timeout: 2000 }, async () => {
    const plugin = setup();
    await assert.rejects(() => plugin.enqueueStrict(async () => { throw new Error("strict"); }), /strict/);
    const swallowed = await plugin.enqueue(async () => { throw new Error("swallowed"); });
    assert.equal(swallowed, undefined);
    let ran = false;
    await plugin.enqueue(async () => { ran = true; });
    assert.equal(ran, true, "队列在连续失败后没有恢复");
    await plugin.runDetached(async () => { throw new Error("detached"); });
});
