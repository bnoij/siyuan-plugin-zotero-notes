const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { makePlugin, remoteItem, menuInstances } = require("./helpers/load-plugin.js");

function makeNode(tag = "div") {
    const node = {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        title: "",
        hidden: false,
        disabled: false,
        tabIndex: 0,
        children: [],
        dataset: {},
        style: {},
        attributes: {},
        handlers: {},
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getAttribute(name) { return this.attributes[name] ?? null; },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        addEventListener(type, handler) { this.handlers[type] = handler; },
        classList: {
            add(name) {
                const list = node.className.split(/\s+/).filter(Boolean);
                if (!list.includes(name)) list.push(name);
                node.className = list.join(" ");
            },
            contains(name) { return node.className.split(/\s+/).includes(name); }
        }
    };
    return node;
}

function findAll(node, predicate, found = []) {
    if (predicate(node)) found.push(node);
    (node.children || []).forEach((child) => findAll(child, predicate, found));
    return found;
}

function withDocument(run) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement: (tag) => makeNode(tag),
        createElementNS: (_namespace, tag) => makeNode(tag)
    };
    return Promise.resolve().then(run).finally(() => { globalThis.document = previous; });
}

function setup() {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    plugin.readingState = {};
    plugin.readStateFor = () => ({ status: "", progress: null });
    plugin.library.items = [remoteItem("A1"), remoteItem("A2")];
    return plugin;
}

function nextTick() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

test("the Dock renders exactly three action buttons and no batch or per-row controls", async () => {
    await withDocument(async () => {
        const plugin = setup();
        plugin.dockElement = makeNode("div");
        plugin.buildDock();
        const actions = findAll(plugin.dockElement, (node) => node.className.includes("__dock-actions"))[0];
        assert.ok(actions, "missing dock action bar");
        const buttons = findAll(actions, (node) => node.tagName === "BUTTON");
        assert.deepEqual(buttons.map((button) => button.children[1].textContent), [plugin.t("openHome"), plugin.t("openNote"), plugin.t("more")]);
        assert.equal(plugin.batchReadButton, undefined);
        const toolbar = findAll(plugin.dockElement, (node) => node.className.includes("__toolbar"))[0];
        assert.equal(toolbar.children.length, 2, "toolbar keeps only search and status filter");
        assert.equal(findAll(toolbar, (node) => node.tagName === "BUTTON").length, 0);

        const row = plugin.renderItem(plugin.library.items[0]);
        assert.equal(findAll(row, (node) => node.tagName === "BUTTON").length, 0);
        assert.equal(findAll(row, (node) => node.tagName === "INPUT").length, 0);
        assert.equal(findAll(row, (node) => node.className.includes("__select")).length, 0);
    });
});

test("the three dock buttons stay disabled until a single item is selected", () => {
    const plugin = setup();
    plugin.syncDockActions();
    assert.equal(plugin.openHomeButton, undefined);
    plugin.openHomeButton = { disabled: false };
    plugin.openNoteButton = { disabled: false };
    plugin.moreButton = { disabled: false };
    plugin.selectedItems = new Set();
    plugin.syncDockActions();
    assert.equal(plugin.openHomeButton.disabled, true);
    assert.equal(plugin.openNoteButton.disabled, true);
    assert.equal(plugin.moreButton.disabled, true);
    plugin.toggleItemSelection("A1");
    plugin.syncDockActions();
    assert.equal(plugin.openHomeButton.disabled, false);
    assert.equal(plugin.openNoteButton.disabled, false);
    assert.equal(plugin.moreButton.disabled, false);
});

test("selection is single-item: selecting another row replaces the current item", () => {
    const plugin = setup();
    plugin.selectedItems = new Set();
    plugin.toggleItemSelection("A1");
    assert.deepEqual(plugin.selectedItemKeys(), ["A1"]);
    plugin.toggleItemSelection("A2", true);
    assert.deepEqual(plugin.selectedItemKeys(), ["A2"]);
    assert.equal(plugin.selectedItem().key, "A2");
    plugin.toggleItemSelection("A2", false);
    assert.deepEqual(plugin.selectedItemKeys(), []);
    assert.equal(plugin.selectedItem(), null);
});

test("clicking a list row selects that item without opening anything", async () => {
    await withDocument(async () => {
        const plugin = setup();
        plugin.selectedItems = new Set();
        const row = plugin.renderItem(plugin.library.items[1]);
        assert.equal(row.dataset.selected, "false");
        row.handlers.click();
        assert.deepEqual(plugin.selectedItemKeys(), ["A2"]);
        assert.equal(plugin.selectedItem().key, "A2");
    });
});

test("dockActionModel exposes openHome, openNote and more alongside the item secondary actions", () => {
    const plugin = setup();
    const model = plugin.dockActionModel(remoteItem("A1"), { parentDocId: "doc", noteDocId: "note" });
    assert.equal(model.home.label, plugin.t("openHome"));
    assert.equal(model.home.target, "home");
    assert.equal(model.note.label, plugin.t("openNote"));
    assert.equal(model.note.target, "note");
    assert.equal(model.more.label, plugin.t("more"));
    assert.equal(model.secondary.length, 14);
});

test("the item overflow menu uses each action's own icon instead of iconPlugin", async () => {
    const plugin = setup();
    const model = plugin.dockActionModel(remoteItem("A1"), { parentDocId: "doc", noteDocId: "note" });
    const before = menuInstances.length;
    plugin.openItemOverflow({ clientX: 10, clientY: 20 }, model);
    await nextTick();
    assert.equal(menuInstances.length, before + 1);
    const menu = menuInstances.at(-1);
    const alias = { iconNote: "zoteroNotesIconNote", iconZotero: "zoteroNotesIconZotero", iconText: "iconFont", iconTrash: "iconTrashcan" };
    const expectedIcons = model.secondary.map((action) => {
        const name = action.icon.replace(/^#/, "");
        return alias[name] || name;
    });
    assert.deepEqual(menu.items.map((entry) => entry.icon), expectedIcons);
    assert.equal(menu.items.some((entry) => entry.icon === "iconPlugin"), false);
    assert.deepEqual(model.secondary.map((action) => action.icon), [
        "iconFiles", "iconRefresh", "iconUpload", "iconNote", "iconDownload", "zoteroNotesIconPdf", "zoteroNotesIconAnnotation",
        "iconLanguage", "iconFolder", "iconBookmark", "iconEdit", "iconLink", "iconZotero", "iconTrash"
    ]);
    assert.equal(menu.items.at(-1).icon, "iconTrashcan", "delete item menu entry uses an existing host icon");
    assert.notEqual(model.secondary[5].icon, model.secondary[12].icon);
    assert.notEqual(model.secondary[6].icon, model.secondary[11].icon);
});

test("dock toolbar CSS supports the three-button footer and keeps the status filter readable", () => {
    const css = fs.readFileSync("index.css", "utf8");
    assert.match(css, /\.siyuan-plugin-zotero-notes__dock\s*\{[^}]*display:\s*flex/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__dock\s*\{[^}]*height:\s*100%/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__tree\s*\{[^}]*flex:\s*1 1 auto/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__tree\s*\{[^}]*padding:[^;]*18px/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__dock-actions\s*\{[^}]*display:\s*flex/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__dock-action\s*\{[^}]*flex:\s*1 1 0/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__read-filter\s*\{[^}]*flex:\s*0 0 auto/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__read-filter\s*\{[^}]*min-width:\s*72px/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__read-filter\s*\{[^}]*align-items:\s*center/);
    assert.match(css, /\.siyuan-plugin-zotero-notes__read-filter\s*\{[^}]*padding:\s*4px 6px/);
    assert.doesNotMatch(css, /\.siyuan-plugin-zotero-notes__batch/);
    assert.doesNotMatch(css, /\.siyuan-plugin-zotero-notes__select\b/);
});
