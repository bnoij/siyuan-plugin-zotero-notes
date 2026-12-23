const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin } = require("./helpers/load-plugin.js");

test("insertAtCursor uses protyle.insert when the host still exposes it", () => {
    const plugin = makePlugin();
    const calls = [];
    const editor = { protyle: { insert: (markdown, blockMode) => calls.push({ markdown, blockMode }) } };
    assert.equal(plugin.insertAtCursor(editor, "[1]", true), "protyle");
    assert.deepEqual(calls, [{ markdown: "[1]", blockMode: true }]);
});

test("insertAtCursor falls back to protyle.getInstance().insert on newer hosts", () => {
    const plugin = makePlugin();
    const calls = [];
    const editor = {
        protyle: {
            getInstance: () => ({ insert: (markdown, blockMode) => calls.push({ markdown, blockMode }) })
        }
    };
    assert.equal(plugin.insertAtCursor(editor, "[1]", true), "instance");
    assert.deepEqual(calls, [{ markdown: "[1]", blockMode: true }]);
});

test("insertAtCursor reports a clear error when no insert entry exists", () => {
    const plugin = makePlugin();
    assert.throws(() => plugin.insertAtCursor({ protyle: {} }, "[1]"), /没有可用的插入接口/);
    assert.throws(() => plugin.insertAtCursor(null, "[1]"), /没有可用的插入接口/);
});
