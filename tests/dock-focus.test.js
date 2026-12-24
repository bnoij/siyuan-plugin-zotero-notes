const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin } = require("./helpers/load-plugin.js");

function withDockItems(items, run) {
    const previous = globalThis.document;
    globalThis.document = { querySelectorAll: (selector) => (selector === ".dock__item" ? items : []) };
    try {
        return run();
    } finally {
        globalThis.document = previous;
    }
}

function makeDockItem(active) {
    const clicks = [];
    const item = {
        clicks,
        getAttribute: (name) => (name === "data-type" ? "siyuan-plugin-zotero-noteszotero-notes-dock" : null),
        classList: { contains: (name) => name === "dock__item--active" && active },
        click: () => clicks.push("click")
    };
    return item;
}

test("focusDock opens the dock panel when it is closed", () => {
    const plugin = makePlugin();
    const item = makeDockItem(false);
    withDockItems([item], () => plugin.focusDock());
    assert.deepEqual(item.clicks, ["click"]);
});

test("focusDock leaves an already open dock panel alone", () => {
    const plugin = makePlugin();
    const item = makeDockItem(true);
    withDockItems([item], () => plugin.focusDock());
    assert.deepEqual(item.clicks, []);
});

test("focusDock skips reading progress sync when asked for a read-only agent open", () => {
    const plugin = makePlugin();
    plugin.library = { items: [{ key: "A" }] };
    let synced = 0;
    plugin.syncReadingProgressForLibrary = () => { synced += 1; };
    withDockItems([], () => plugin.focusDock({ skipSyncProgress: true }));
    assert.equal(synced, 0);
    withDockItems([], () => plugin.focusDock());
    assert.equal(synced, 1);
});

test("focusDock stays safe when the host exposes no dock items", () => {
    const plugin = makePlugin();
    assert.doesNotThrow(() => withDockItems([], () => plugin.focusDock()));
    assert.equal(plugin.dockElement ?? null, null);
});
