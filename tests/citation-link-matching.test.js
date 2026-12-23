const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

// 真实文档里的数字引用在 kramdown / 导出 Markdown 中是 [\[1\]]（方括号被转义），
// 重编号时又会写成 [[1]]；旧的正则两种都匹配不到，还把同一行的相邻链接并成一个。
function pluginWithItems(keys = ["PAPER001"]) {
    const plugin = makePlugin();
    plugin.library.items = keys.map((key) => remoteItem(key));
    return plugin;
}

test("documentCitationSites 识别转义方括号标签并忽略附件「选中」链接", async () => {
    const plugin = pluginWithItems();
    plugin.request = async (url) => {
        if (url !== "/api/export/exportMdContent") return null;
        return {
            content: [
                "[\\[1\\]](zotero://select/library/items/PAPER001?f=csl&zkeys=PAPER001)",
                "|ZZ 附件|[选中](zotero://select/library/items/ATTACH01)|",
                "- \\[1\\] Paper [↗](zotero://select/library/items/PAPER001?bib=1)"
            ].join("\n")
        };
    };
    const sites = await plugin.documentCitationSites("doc1");
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].keys, ["PAPER001"]);
    assert.equal(sites[0].text, "[1]");
});

test("同一行相邻的两个引用链接不会被并成一个", async () => {
    const plugin = pluginWithItems(["PAPER001", "PAPER002"]);
    plugin.request = async (url) => {
        if (url !== "/api/export/exportMdContent") return null;
        return {
            content: "See [\\[1\\]](zotero://select/library/items/PAPER001?f=csl&zkeys=PAPER001) and [\\[2\\]](zotero://select/library/items/PAPER002?f=csl&zkeys=PAPER002)."
        };
    };
    const sites = await plugin.documentCitationSites("doc1");
    assert.deepEqual(sites.map((site) => site.keys[0]), ["PAPER001", "PAPER002"]);
    assert.deepEqual(sites.map((site) => site.text), ["[1]", "[2]"]);
});

test("patchCitationAt 能移除转义方括号的引用并写入撤销栈", async () => {
    const plugin = pluginWithItems();
    const updates = [];
    plugin.request = async (url, data) => {
        if (url === "/api/block/getBlockKramdown") {
            return { kramdown: "正文 [\\[1\\]](zotero://select/library/items/PAPER001?f=csl&zkeys=PAPER001)\n{: id=\"block1\" updated=\"2026\"}" };
        }
        if (url === "/api/block/updateBlock") updates.push(data);
        return null;
    };
    const anchor = { blockId: "block1", keys: ["PAPER001"], form: "numeric", text: "[1]", docId: "doc1" };
    const changed = await plugin.patchCitationAt(anchor, () => ({ remove: true }));
    assert.equal(changed, true);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].data.includes("zotero://select"), false);
    assert.equal(plugin.citationUndo.get("doc1").length, 1);
});

test("renumberCitationMarkdown 重编号转义标签且不改写附件链接", () => {
    const plugin = pluginWithItems();
    const markdown = "[\\[9\\]](zotero://select/library/items/PAPER001?f=csl&zkeys=PAPER001) 与 [选中](zotero://select/library/items/ATTACH01)";
    const next = plugin.renumberCitationMarkdown(markdown, [{ key: "PAPER001", number: 3 }]);
    assert.match(next, /\[\[3\]\]\(zotero:\/\/select\/library\/items\/PAPER001/);
    assert.match(next, /\[选中\]\(zotero:\/\/select\/library\/items\/ATTACH01\)/);
});

test("rewriteCitationMarkdown 重写转义方括号标签", () => {
    const plugin = pluginWithItems();
    const markdown = "[\\[9\\]](zotero://select/library/items/PAPER001?f=csl&zkeys=PAPER001)";
    const next = plugin.rewriteCitationMarkdown(markdown, new Map([["PAPER001", 2]]));
    assert.match(next, /\[\[2\]\]\(zotero:\/\/select\/library\/items\/PAPER001/);
});
