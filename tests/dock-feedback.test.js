const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin } = require("./helpers/load-plugin.js");

test("renderStatus stores the message and the indicator state", () => {
    const plugin = makePlugin();
    delete plugin.renderStatus;
    plugin.statusElement = { dataset: {}, textContent: "" };
    plugin.renderStatus("loading", "loading");
    assert.equal(plugin.statusElement.textContent, "loading");
    assert.equal(plugin.statusElement.dataset.state, "loading");
    plugin.renderStatus("375 篇文献");
    assert.equal(plugin.statusElement.dataset.state, "idle");
});

test("flashStatus shows a transient state and returns to ready", async () => {
    const plugin = makePlugin();
    plugin.statusElement = { dataset: {} };
    plugin.flashStatus("success", 10);
    assert.equal(plugin.statusElement.dataset.state, "success");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(plugin.statusElement.dataset.state, "ready");
});

test("trackItemAction marks the row busy and then successful", async () => {
    const plugin = makePlugin();
    const states = [];
    plugin.markItemRow = (key, state) => states.push([key, state]);
    const result = await plugin.trackItemAction("ITEM1", async () => "done");
    assert.equal(result, "done");
    assert.deepEqual(states, [["ITEM1", "busy"], ["ITEM1", "success"]]);
});

test("trackItemAction reports a soft failure instead of a false success", async () => {
    const plugin = makePlugin();
    const states = [];
    plugin.markItemRow = (key, state) => states.push([key, state]);
    const result = await plugin.trackItemAction("ITEM3", async () => ({ status: "failed" }));
    assert.deepEqual(result, { status: "failed" });
    assert.deepEqual(states, [["ITEM3", "busy"], ["ITEM3", "error"]]);
});

test("trackItemAction clears the indicator when nothing happened", async () => {
    const plugin = makePlugin();
    const states = [];
    plugin.markItemRow = (key, state) => states.push([key, state]);
    await plugin.trackItemAction("ITEM4", async () => ({ status: "aborted" }));
    await plugin.trackItemAction("ITEM5", async () => ({ status: "cancelled" }));
    assert.deepEqual(states, [
        ["ITEM4", "busy"],
        ["ITEM4", "idle"],
        ["ITEM5", "busy"],
        ["ITEM5", "idle"]
    ]);
});

test("trackItemAction marks the row failed and rethrows", async () => {
    const plugin = makePlugin();
    const states = [];
    plugin.markItemRow = (key, state) => states.push([key, state]);
    await assert.rejects(
        () => plugin.trackItemAction("ITEM2", async () => { throw new Error("boom"); }),
        /boom/
    );
    assert.deepEqual(states, [["ITEM2", "busy"], ["ITEM2", "error"]]);
});
