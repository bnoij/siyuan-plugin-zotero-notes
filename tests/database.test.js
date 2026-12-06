const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function paper() {
    const item = remoteItem("PAPER001");
    item.data.creators = [{ creatorType: "author", firstName: "Huatao", lastName: "Xu" }];
    item.data.publicationTitle = "Journal";
    item.data.DOI = "10.1000/test";
    item.data.tags = [{ tag: "one" }, { tag: "two" }];
    item.data.url = "https://example.org";
    return item;
}

test("databaseCellValue maps text, multi-select tags, and URLs", () => {
    const plugin = makePlugin();
    assert.deepEqual(plugin.databaseCellValue("title", paper()), { type: "text", text: { content: "Paper" } });
    assert.deepEqual(plugin.databaseCellValue("tags", paper()).mSelect.map((value) => value.content), ["one", "two"]);
    assert.equal(plugin.databaseCellValue("url", paper()).url.content, "https://example.org");
});

test("syncPaperDatabase reuses a bound row without creating a duplicate", async () => {
    const plugin = makePlugin();
    const calls = [];
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: {} }) };
        if (url === "/api/av/getAttributeViewItemIDsByBoundIDs") return { PAPER001: "row1" };
        return null;
    };
    await plugin.syncPaperDatabase(paper());
    assert.equal(calls.some((call) => call.url === "/api/av/addAttributeViewBlocks"), false);
    assert.equal(calls.some((call) => call.url === "/api/av/setAttributeViewBlockAttr"), true);
});

test("syncPaperDatabase adds a missing row before writing mapped cells", async () => {
    const plugin = makePlugin();
    const calls = [];
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: {} }) };
        if (url === "/api/av/getAttributeViewItemIDsByBoundIDs") return calls.filter((call) => call.url === "/api/av/addAttributeViewBlocks").length ? { PAPER001: "row1" } : {};
        return null;
    };
    await plugin.syncPaperDatabase(paper());
    const add = calls.find((call) => call.url === "/api/av/addAttributeViewBlocks");
    assert.equal(add.data.srcs[0].id, "PAPER001");
    assert.equal(calls.some((call) => call.url === "/api/av/setAttributeViewBlockAttr"), true);
});

test("a new library is created with the user-maintained project and note columns", async () => {
    const plugin = makePlugin();
    const keys = [];
    plugin.ensureRoot = async () => ({ id: "root-doc", path: "/Zotero" });
    plugin.request = async (url, data) => {
        if (url === "/api/filetree/getIDsByHPath") return [];
        if (url === "/api/filetree/createDocWithMd") return "library-doc";
        if (url === "/api/attr/getBlockAttrs") return {};
        if (url === "/api/av/addAttributeViewKey") { keys.push(data.keyName); return null; }
        return null;
    };
    const database = await plugin.ensurePaperDatabase("阅读清单");
    assert.equal(database.name, "阅读清单");
    assert.ok(keys.includes("所属项目"));
    assert.ok(keys.includes("备注"));
});

test("an existing library is reused without adding project or note columns", async () => {
    const plugin = makePlugin();
    const keys = [];
    plugin.ensureRoot = async () => ({ id: "root-doc", path: "/Zotero" });
    plugin.request = async (url, data) => {
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: { title: "k1" } }) };
        if (url === "/api/av/addAttributeViewKey") { keys.push(data.keyName); return null; }
        return null;
    };
    const database = await plugin.ensurePaperDatabase("文献数据库");
    assert.equal(database.docId, "library-doc");
    assert.deepEqual(keys, []);
});

test("syncPaperDatabase never overwrites the project or note columns", async () => {
    const plugin = makePlugin();
    const written = [];
    plugin.ensureRoot = async () => ({ id: "root-doc", path: "/Zotero" });
    plugin.request = async (url, data) => {
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: { title: "k1", authors: "k2", year: "k3", journal: "k4", doi: "k5", tags: "k6", url: "k7", citekey: "k8", project: "k9", note: "k10" } }) };
        if (url === "/api/av/getAttributeViewItemIDsByBoundIDs") return { PAPER001: "row1" };
        if (url === "/api/av/setAttributeViewBlockAttr") { written.push(data.keyID); return null; }
        return null;
    };
    await plugin.syncPaperDatabase(paper(), "文献数据库");
    assert.ok(written.includes("k1"));
    assert.equal(written.includes("k9"), false);
    assert.equal(written.includes("k10"), false);
});

test("removePaperFromLibrary deletes the row from the previous library", async () => {
    const plugin = makePlugin();
    const calls = [];
    plugin.ensureRoot = async () => ({ id: "root-doc", path: "/Zotero" });
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: {} }) };
        if (url === "/api/av/getAttributeViewItemIDsByBoundIDs") return { "doc-1": "row1" };
        return null;
    };
    plugin.bindings = { "server:PAPER001": { serverID: "server", itemKey: "PAPER001", parentDocId: "doc-1" } };
    assert.equal(await plugin.removePaperFromLibrary(paper(), "文献数据库"), true);
    const remove = calls.find((call) => call.url === "/api/av/removeAttributeViewBlocks");
    assert.deepEqual(remove.data, { avID: "av1", srcIDs: ["row1"] });
});

test("removePaperFromLibrary does nothing when the library has no row", async () => {
    const plugin = makePlugin();
    const calls = [];
    plugin.ensureRoot = async () => ({ id: "root-doc", path: "/Zotero" });
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/filetree/getIDsByHPath") return ["library-doc"];
        if (url === "/api/attr/getBlockAttrs") return { "custom-zotero-library-data": JSON.stringify({ avID: "av1", avBlockId: "block1", fieldKeyIds: {} }) };
        if (url === "/api/av/getAttributeViewItemIDsByBoundIDs") return {};
        return null;
    };
    plugin.bindings = { "server:PAPER001": { serverID: "server", itemKey: "PAPER001", parentDocId: "doc-1" } };
    assert.equal(await plugin.removePaperFromLibrary(paper(), "文献数据库"), false);
    assert.equal(calls.some((call) => call.url === "/api/av/removeAttributeViewBlocks"), false);
});

test("normalizeSettings keeps the library list and the default library consistent", () => {
    const plugin = makePlugin();
    const defaults = plugin.normalizeSettings({});
    assert.deepEqual(defaults.paperLibraries, ["文献数据库"]);
    assert.equal(defaults.defaultPaperLibrary, "文献数据库");
    const custom = plugin.normalizeSettings({ paperLibraries: ["阅读清单", "阅读清单", "  "], defaultPaperLibrary: "不存在" });
    assert.deepEqual(custom.paperLibraries, ["阅读清单"]);
    assert.equal(custom.defaultPaperLibrary, "阅读清单");
});
