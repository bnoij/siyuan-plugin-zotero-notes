const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function added(key, dateAdded) {
    const item = remoteItem(key);
    item.data.dateAdded = dateAdded;
    return item;
}

test("intakeCandidates lists only unbound items added after the baseline", () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, lastIntakeTime: "2026-12-06T00:00:00Z" };
    plugin.library.items = [
        added("NEW", "2026-12-06T01:00:00Z"),
        added("OLD", "2026-12-05T01:00:00Z"),
        added("BOUND", "2026-12-06T02:00:00Z")
    ];
    plugin.bindings = { "server:BOUND": { serverID: "server", itemKey: "BOUND", parentDocId: "doc" } };
    assert.deepEqual(plugin.intakeCandidates().map((item) => item.key), ["NEW"]);
});

test("intakeCandidates ignores an edited old item because version changes do not matter", () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, lastIntakeTime: "2026-12-06T00:00:00Z" };
    const old = added("OLD", "2026-12-01T00:00:00Z");
    old.version = 99999;
    plugin.library.items = [old];
    assert.deepEqual(plugin.intakeCandidates(), []);
});

test("intakeNewPapers sets the baseline on first use and imports nothing", async () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, lastIntakeTime: "" };
    plugin.refreshLibrary = async () => {};
    const patches = [];
    plugin.updateSettings = async (patch) => {
        patches.push(patch);
        plugin.settings = { ...plugin.settings, ...patch };
        return plugin.settings;
    };
    const result = await plugin.intakeNewPapers();
    assert.equal(result.imported, 0);
    assert.equal(typeof result.baseline, "string");
    assert.equal(patches.length, 1);
    assert.equal(typeof patches[0].lastIntakeTime, "string");
});

test("intakeNewPapers reports nothing when no unbound item was added after the baseline", async () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, lastIntakeTime: "2026-12-06T00:00:00Z" };
    plugin.library.items = [added("OLD", "2026-12-01T00:00:00Z")];
    plugin.refreshLibrary = async () => {};
    plugin.updateSettings = async () => plugin.settings;
    const result = await plugin.intakeNewPapers();
    assert.equal(result.imported, 0);
    assert.equal(result.candidates, undefined);
});
