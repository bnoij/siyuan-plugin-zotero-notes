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

test("intakePapers files the paper into the chosen library and records it on the binding", async () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, paperLibraries: ["文献数据库", "阅读清单"], defaultPaperLibrary: "文献数据库" };
    plugin.library.items = [added("NEW", "2026-12-06T01:00:00Z")];
    const synced = [];
    plugin.createOrOpen = async (item) => {
        plugin.bindings["server:NEW"] = { serverID: "server", itemKey: item.key, parentDocId: "doc", library: "文献数据库" };
    };
    plugin.saveBinding = async () => {};
    plugin.syncPaperDatabase = async (item, library) => { synced.push([item.key, library]); };
    const result = await plugin.intakePapers(["NEW"], "阅读清单");
    assert.deepEqual(result, { imported: 1, errors: [] });
    assert.deepEqual(synced, [["NEW", "阅读清单"]]);
    assert.equal(plugin.bindings["server:NEW"].library, "阅读清单");
});

test("intakePapers reports a failure without touching the binding", async () => {
    const plugin = makePlugin();
    plugin.library.items = [added("NEW", "2026-12-06T01:00:00Z")];
    plugin.createOrOpen = async () => { throw new Error("no notebook"); };
    plugin.saveBinding = async () => { throw new Error("saveBinding must not run"); };
    plugin.syncPaperDatabase = async () => { throw new Error("sync must not run"); };
    const result = await plugin.intakePapers(["NEW"], "阅读清单");
    assert.equal(result.imported, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /no notebook/);
    assert.equal(plugin.bindings["server:NEW"], undefined);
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
