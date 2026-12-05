const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, menuInstances } = require("./helpers/load-plugin.js");

function nextTick() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

test("item overflow menu is built and opened only after the click event finishes", async () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER001");
    const model = plugin.dockActionModel(item, undefined);
    const before = menuInstances.length;
    plugin.openItemOverflow({ clientX: 120, clientY: 240 }, model);
    assert.equal(menuInstances.length, before, "menu must not be created while the click event is still dispatching");
    await nextTick();
    const menu = menuInstances[menuInstances.length - 1];
    assert.equal(menu.id, "zotero-notes-item-menu");
    assert.equal(menu.items.length, model.secondary.length);
    assert.deepEqual(menu.items.map((entry) => entry.label), model.secondary.map((action) => action.label));
    assert.deepEqual(menu.opened, [{ x: 120, y: 240 }]);
});

test("item overflow menu falls back to the origin when the event has no coordinates", async () => {
    const plugin = makePlugin();
    const model = plugin.dockActionModel(remoteItem("PAPER002"), undefined);
    plugin.openItemOverflow(undefined, model);
    await nextTick();
    const menu = menuInstances[menuInstances.length - 1];
    assert.deepEqual(menu.opened, [{ x: 0, y: 0 }]);
});

test("main menu is built and opened only after the click event finishes", async () => {
    const plugin = makePlugin();
    const before = menuInstances.length;
    plugin.openMainMenu({ clientX: 800, clientY: 20 });
    assert.equal(menuInstances.length, before);
    await nextTick();
    const menu = menuInstances[menuInstances.length - 1];
    assert.equal(menu.id, "zotero-notes-main-menu");
    assert.ok(menu.items.length > 0);
    assert.deepEqual(menu.opened, [{ x: 800, y: 20 }]);
});
