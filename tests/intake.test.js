const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, setDialogFactory } = require("./helpers/load-plugin.js");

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

test("intakePapers counts a recovery-required item as a failure and skips the database row", async () => {
    const plugin = makePlugin();
    plugin.library.items = [added("NEW", "2026-12-06T01:00:00Z")];
    let synced = 0;
    plugin.createOrOpen = async () => ({ status: "recovery-required" });
    plugin.saveBinding = async () => { throw new Error("saveBinding must not run"); };
    plugin.syncPaperDatabase = async () => { synced += 1; };

    const result = await plugin.intakePapers(["NEW"], "阅读清单");

    assert.equal(result.imported, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /recovery-required/);
    assert.equal(synced, 0);
    assert.equal(plugin.bindings["server:NEW"], undefined);
});

function makeIntakeNode(tag = "div") {
    const node = {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        value: "",
        type: "",
        checked: false,
        dataset: {},
        children: [],
        handlers: {},
        classList: {
            add() {},
            contains(name) { return String(node.className).split(/\s+/).includes(name); }
        },
        append(...children) { node.children.push(...children); },
        addEventListener(type, handler) { node.handlers[type] = handler; },
        querySelectorAll(selector) {
            if (selector !== "input[type=checkbox]") return [];
            const inputs = [];
            const walk = (current) => current.children.forEach((child) => {
                if (child.tagName === "INPUT") inputs.push(child);
                walk(child);
            });
            walk(node);
            return inputs;
        }
    };
    return node;
}

test("intakeNewPapers keeps unchecked candidates by rewinding the baseline", async () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, lastIntakeTime: "2026-12-06T00:00:00Z", paperLibraries: ["文献数据库"], defaultPaperLibrary: "文献数据库" };
    plugin.library.items = [
        added("A", "2026-12-06T01:00:00Z"),
        added("B", "2026-12-06T02:00:00Z"),
        added("C", "2026-12-06T03:00:00Z")
    ];
    plugin.refreshLibrary = async () => {};
    const saved = [];
    plugin.updateSettings = async (patch) => {
        saved.push(patch);
        plugin.settings = { ...plugin.settings, ...patch };
        return plugin.settings;
    };
    plugin.intakePapers = async (keys) => ({ imported: keys.length, errors: [] });
    let queued = null;
    plugin.enqueue = (task) => { queued = task(); return queued; };

    const list = makeIntakeNode("div");
    const select = makeIntakeNode("select");
    const confirm = makeIntakeNode("button");
    const cancel = makeIntakeNode("button");
    const nodes = {
        ".siyuan-plugin-zotero-notes__intake": list,
        "[data-intake-library]": select,
        "[data-intake-confirm]": confirm,
        ".b3-button--cancel": cancel
    };
    const previousDocument = globalThis.document;
    globalThis.document = { createElement: (tag) => makeIntakeNode(tag) };
    setDialogFactory(() => ({ querySelector: (selector) => nodes[selector] || makeIntakeNode("div") }));
    try {
        await plugin.intakeNewPapers();
        const boxes = list.querySelectorAll("input[type=checkbox]");
        assert.equal(boxes.length, 3);
        // 只勾选第一条，另外两条留在列表里。
        boxes[1].checked = false;
        boxes[2].checked = false;
        confirm.handlers.click();
        await queued;

        assert.equal(saved.length, 1);
        const baseline = Date.parse(saved[0].lastIntakeTime);
        assert.ok(baseline < Date.parse("2026-12-06T02:00:00Z"));
        assert.ok(baseline < Date.parse("2026-12-06T03:00:00Z"));
        // 未勾选的两条下次仍会成为候选，已入库的那条（dateAdded 早于新基线）不再出现。
        assert.deepEqual(plugin.intakeCandidates().map((item) => item.key).sort(), ["B", "C"]);
    } finally {
        setDialogFactory(null);
        globalThis.document = previousDocument;
    }
});

test("intakeNewPapers keeps the baseline when more than 50 candidates exist", async () => {
    const plugin = makePlugin();
    const baseline = "2026-12-06T00:00:00Z";
    plugin.settings = { ...plugin.settings, lastIntakeTime: baseline, paperLibraries: ["文献数据库"], defaultPaperLibrary: "文献数据库" };
    const start = Date.parse("2026-12-06T01:00:00Z");
    plugin.library.items = Array.from({ length: 51 }, (_, index) => added(`N${index}`, new Date(start + index * 60000).toISOString()));
    plugin.refreshLibrary = async () => {};
    const saved = [];
    plugin.updateSettings = async (patch) => {
        saved.push(patch);
        plugin.settings = { ...plugin.settings, ...patch };
        return plugin.settings;
    };
    const importedKeys = [];
    plugin.intakePapers = async (keys) => {
        importedKeys.push(keys);
        return { imported: keys.length, errors: [] };
    };
    let queued = null;
    plugin.enqueue = (task) => { queued = task(); return queued; };

    const list = makeIntakeNode("div");
    const select = makeIntakeNode("select");
    const confirm = makeIntakeNode("button");
    const cancel = makeIntakeNode("button");
    const nodes = {
        ".siyuan-plugin-zotero-notes__intake": list,
        "[data-intake-library]": select,
        "[data-intake-confirm]": confirm,
        ".b3-button--cancel": cancel
    };
    const previousDocument = globalThis.document;
    globalThis.document = { createElement: (tag) => makeIntakeNode(tag) };
    setDialogFactory(() => ({ querySelector: (selector) => nodes[selector] || makeIntakeNode("div") }));
    try {
        await plugin.intakeNewPapers();
        const boxes = list.querySelectorAll("input[type=checkbox]");
        assert.equal(boxes.length, 50);

        // 渲染出来的 50 条默认全勾选，直接点「入库」。
        confirm.handlers.click();
        await queued;

        assert.equal(importedKeys[0].length, 50);
        // 候选超过 50 条：基线保持不变，第 51 条及之后下次仍会被列出。
        assert.equal(saved.length, 0);
        assert.equal(plugin.settings.lastIntakeTime, baseline);
    } finally {
        setDialogFactory(null);
        globalThis.document = previousDocument;
    }
});
