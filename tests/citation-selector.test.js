const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

test("resolveCitationSelection returns the selected library items", () => {
    const plugin = makePlugin();
    plugin.library.items = [remoteItem("AAAA1111"), remoteItem("BBBB2222")];
    const result = plugin.resolveCitationSelection(["BBBB2222", "AAAA1111"]);
    assert.deepEqual(result.items.map((item) => item.key), ["BBBB2222", "AAAA1111"]);
    assert.equal(result.notified, false);
});

test("resolveCitationSelection reports an empty selection instead of silently returning", () => {
    const plugin = makePlugin();
    plugin.library.items = [remoteItem("AAAA1111")];
    for (const keys of [[], ["ZZZZ9999"], null, undefined]) {
        const result = plugin.resolveCitationSelection(keys);
        assert.deepEqual(result.items, []);
        assert.equal(result.notified, true);
    }
});

test("the empty-selection hint falls back to the built-in message", () => {
    const plugin = makePlugin();
    assert.equal(plugin.t("selectCitationFirst"), "请先在列表里勾选至少一篇文献，再点插入。");
});
