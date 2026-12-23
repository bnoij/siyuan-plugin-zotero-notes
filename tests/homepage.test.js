const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { makePlugin, remoteItem, messages } = require("./helpers/load-plugin.js");
const PluginClass = require("../index.js");

function attachment(key, data) {
    return { key, data: { key, itemType: "attachment", ...data } };
}

function tempPdf(t, pages = 7) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zotero-home-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "stored.pdf");
    const body = "%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count " + pages + " >>\nendobj\n%%EOF\n";
    fs.writeFileSync(file, body);
    return file;
}

function homepageItem() {
    const item = remoteItem("PAPER001");
    item.data.title = "Paper Home";
    item.data.creators = [{ creatorType: "author", firstName: "San", lastName: "Zhang" }];
    item.data.DOI = "10.1000/home";
    item.data.publicationTitle = "Journal";
    item.data.abstractNote = "Abstract text";
    item.data.tags = [{ tag: "one" }, { tag: "two" }];
    item.attachments = [
        attachment("FILEPDF1", { title: "Stored PDF", linkMode: "imported_file", contentType: "application/pdf", filename: "stored.pdf" }),
        attachment("LINKPDF1", { title: "Linked PDF", linkMode: "linked_url", contentType: "application/pdf", filename: "linked.pdf" }),
        attachment("TRANS1", { title: "stored.no_watermark.zh-CN.mono.pdf", linkMode: "imported_file", contentType: "application/pdf", filename: "stored.no_watermark.zh-CN.mono.pdf" })
    ];
    return item;
}


// 模拟思源 /api/export/exportMdContent 的真实输出：YAML 头、文档标题、脚注定义、重排后的表格。
function siYuanExport(markdown, title) {
    const body = String(markdown || "")
        .replace(/\[Note\]\(siyuan:\/\/blocks\/[^)]+\)/g, "Note[^1]")
        .split("\n")
        .map((line) => {
            if (/^\|\s*:?-{2,}/.test(line)) return "| -------------------------------------------| -------------------------------------------| ----------------------| ----------------------|";
            if (line.startsWith("|") && line.endsWith("|")) return "|" + line.slice(1, -1).split("|").map((cell) => cell.trim()).join("|") + "|";
            return line;
        })
        .join("\n");
    return [
        "---",
        `title: ${title}`,
        "date: 2025-01-01T00:00:00+08:00",
        "lastmod: 2025-01-02T00:00:00+08:00",
        "---",
        "",
        `# ${title}`,
        "",
        body,
        "",
        "[^1]: # Note",
        "",
        "    Note body",
        ""
    ].join("\n");
}

function legacyChildBlocks(item, noteDocId, extraBlock) {
    const blocks = [];
    if (noteDocId) blocks.push({ type: "p", markdown: `[Note](siyuan://blocks/${noteDocId})`, content: "Note" });
    blocks.push({ type: "h", markdown: "# 基本信息" });
    blocks.push({ type: "b", markdown: [
        "> - **标题：**  Title",
        "> - **作者：**  Author",
        "> - **年份：**  2025",
        "> - **期刊：**  Journal",
        "> - **DOI：**  10.1000/home"
    ].join("\n") });
    blocks.push({ type: "h", markdown: "## 概要" });
    if (item.data.abstractNote) blocks.push({ type: "p", markdown: item.data.abstractNote, content: item.data.abstractNote });
    blocks.push({ type: "h", markdown: "## 标签" });
    if ((item.data.tags || []).length) blocks.push({ type: "l", markdown: item.data.tags.map((tag) => `- ${tag.tag}`).join("\n"), content: item.data.tags.map((tag) => tag.tag).join(" ") });
    blocks.push({ type: "h", markdown: "## 文件" });
    blocks.push({ type: "t", markdown: "|文件名|本地绝对路径|在 Zotero 中选中附件|在 Zotero 中直接打开|\n| --- | --- | --- | --- |\n| - | - | - | - |", content: "文件名 本地绝对路径" });
    if (extraBlock) blocks.push(extraBlock);
    return blocks;
}

function ledgerPlugin(ledger) {
    const plugin = makePlugin();
    plugin.loadData = async (name) => name === "attachment-ledger.json" ? ledger : null;
    plugin.saveData = async () => {};
    return plugin;
}

test("default homepage renders metadata, attachment info, sync status and direct links", async (t) => {
    const pdf = tempPdf(t, 7);
    const plugin = ledgerPlugin({
        entries: {
            "server:PAPER001:FILEPDF1": {
                attachmentKey: "FILEPDF1",
                itemKey: "PAPER001",
                serverID: "server",
                assetPath: "assets/zotero/PAPER001/stored-20260101-abc.pdf",
                filename: "stored.pdf",
                importedAt: 1
            }
        }
    });
    plugin.zoteroRequest = async (url) => {
        if (url.endsWith("/FILEPDF1/file/view/url")) return { data: pdf };
        if (url.endsWith("/LINKPDF1/file/view/url")) return { data: "" };
        return { data: "" };
    };
    const markdown = await plugin.homepageMarkdown(homepageItem(), "note1");
    assert.match(markdown, /# Paper Home/);
    assert.match(markdown, /\*\*标题：\*\*  Paper Home/);
    assert.match(markdown, /\[Note\]\(siyuan:\/\/blocks\/note1\)/);
    assert.match(markdown, /\[刷新\]\(zotero-notes:\/\/refresh\?item=PAPER001\)/);
    assert.match(markdown, /\[打开\]\(zotero:\/\/open-pdf\/library\/items\/FILEPDF1\)/);
    assert.match(markdown, /\[选中\]\(zotero:\/\/select\/library\/items\/LINKPDF1\)/);
    assert.equal(markdown.includes("open-pdf/library/items/LINKPDF1"), false);
    assert.match(markdown, /assets\/zotero\/PAPER001\/stored-20260101-abc\.pdf/);
    assert.match(markdown, /\| 文件 \| 大小 \| 页数 \| 状态 \| Zotero \| 思源 \|/);
    assert.match(markdown, /已导入/);
    assert.match(markdown, /未导入/);
    assert.match(markdown, /\[打开\]\(assets\/zotero\/PAPER001\/stored-20260101-abc\.pdf\)/);
    const tableHeader = markdown.split("\n").find((line) => line.startsWith("| 文件 |")) || "";
    assert.equal(tableHeader.includes("在 Zotero 中"), false);
    assert.equal(tableHeader.includes("同步状态"), false);
    assert.match(markdown, /已翻译/);
    assert.match(markdown, /\| 7 \|/);
    assert.match(markdown, /\*\*附件：\*\*  3 个（已导入思源 1）/);
});

test("home template supports range over attachments and safely handles unknown or broken placeholders", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    plugin.zoteroRequest = async () => ({ data: "" });
    plugin.settings.homeTemplate = [
        "# {{title}}",
        "unknown={{notAField}} nested={{title.constructor}}",
        "{{range attachments}}- {{.filename}} / {{.importedText}} / {{.missing}} / {{.openLink}}",
        "{{end}}{{if DOI}}DOI {{DOI}}{{end}}",
        "{{if DOI}}missing end tag",
        "tail {{unclosed"
    ].join("\n");
    const markdown = await plugin.homepageMarkdown(homepageItem(), "note1");
    assert.match(markdown, /# Paper Home/);
    assert.match(markdown, /unknown= nested=/);
    assert.match(markdown, /- stored\.pdf \/ 未导入.*\[打开\]\(zotero:\/\/open-pdf\/library\/items\/FILEPDF1\)/);
    assert.match(markdown, /- stored\.no\\_watermark\.zh-CN\.mono\.pdf \/ 未导入/);
    assert.match(markdown, /DOI 10\.1000\/home/);
    assert.equal(markdown.includes("{{"), false);
    assert.match(markdown, /tail/);
});

test("malformed placeholder before a valid block does not swallow the block", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    plugin.zoteroRequest = async () => ({ data: "" });
    plugin.settings.homeTemplate = [
        "# {{title}}",
        "未知={{notAField}} · {{unclosed",
        "",
        "{{range attachments}}",
        "- {{.filename}} | {{.importedText}} | {{.openLink}}",
        "{{end}}",
        "{{if DOI}}DOI={{DOI}}{{end}}"
    ].join("\n");
    const markdown = await plugin.homepageMarkdown(homepageItem(), "note1");
    assert.match(markdown, /- stored\.pdf \| 未导入 \| \[打开\]\(zotero:\/\/open-pdf\/library\/items\/FILEPDF1\)/);
    assert.match(markdown, /- linked\.pdf \| 未导入 \| -/);
    assert.match(markdown, /DOI=10\.1000\/home/);
    assert.equal(markdown.includes("{{"), false);
});

test("note template treats unknown placeholders and malformed blocks safely", () => {
    const plugin = makePlugin();
    plugin.settings.noteTemplate = "# {{title}} {{unknown}} {{if DOI}}broken";
    const output = plugin.initialNoteMarkdown(homepageItem(), "note1");
    assert.match(output, /^# Paper Home  broken$/);
    assert.equal(output.includes("{{"), false);
});

test("refreshHomepage updates only the managed homepage block and pulls fresh Zotero data", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const calls = [];
    const updates = [];
    const cached = homepageItem();
    plugin.library.items = [cached];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.zoteroRequest = async (url) => {
        calls.push(url);
        if (url === "/users/0/items/PAPER001") {
            const fresh = remoteItem("PAPER001");
            fresh.data.title = "Fresh from Zotero";
            return { data: fresh };
        }
        if (url === "/users/0/items/PAPER001/children") return { data: [] };
        return { data: "" };
    };
    plugin.request = async (url, data) => {
        calls.push(url);
        if (url === "/api/query/sql") {
            if (String(data.stmt).includes(PluginClass.ATTR_HOME)) return [{ block_id: "homeBlock1" }];
            return [];
        }
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        return null;
    };
    const result = await plugin.refreshHomepage(homepageItem(), { fresh: true, notify: false });
    assert.equal(result.mode, "updated");
    assert.ok(calls.includes("/users/0/items/PAPER001"));
    assert.equal(plugin.library.items[0].data.title, "Fresh from Zotero");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, "homeBlock1");
    assert.match(updates[0].data, /Fresh from Zotero/);
});

test("managed homepage refresh writes through the homepage block id without touching the note doc", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const updates = [];
    const attrs = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.request = async (url, data) => {
        if (url === "/api/query/sql") return [{ block_id: "homeBlock1" }];
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        if (url === "/api/attr/setBlockAttrs") { attrs.push(data); return null; }
        return null;
    };
    const result = await plugin.refreshHomepage(homepageItem(), { notify: false });
    assert.equal(result.mode, "updated");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, "homeBlock1");
    assert.match(updates[0].data, /^\{\{\{row\n/);
    assert.match(updates[0].data, /# Paper Home/);
    assert.equal(updates.some((entry) => entry.id === "noteDoc"), false);
    assert.equal(attrs.at(-1).id, "homeBlock1");
    assert.equal(attrs.at(-1).attrs[PluginClass.ATTR_HOME], "true");
});

test("legacy homepage generated only by the plugin is migrated in place without data loss", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    item.attachments = [];
    plugin.zoteroRequest = async () => ({ data: "" });
    const legacy = await plugin.metadataMarkdown(item, "noteDoc");
    const updates = [];
    const attrs = [];
    const queries = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.request = async (url, data) => {
        if (url === "/api/query/sql") {
            queries.push(data.stmt);
            if (String(data.stmt).includes(PluginClass.ATTR_HOME)) return [];
            return [{ id: "superBlock1" }];
        }
        if (url === "/api/export/exportMdContent") return { content: siYuanExport(legacy, "Paper Home") };
        if (url === "/api/block/getChildBlocks") return updates.length ? [{ id: "superBlock1", type: "s", markdown: "{{{row" }] : null;
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        if (url === "/api/attr/setBlockAttrs") { attrs.push(data); return null; }
        return null;
    };
    const result = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(result.mode, "migrated");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, "homeDoc");
    assert.match(updates[0].data, /^\{\{\{row\n/);
    assert.equal(attrs.at(-1).id, "superBlock1");
    assert.equal(result.blockId, "superBlock1");
});

test("legacy homepage with user content keeps the original content and prepends the managed homepage", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    item.attachments = [];
    plugin.zoteroRequest = async () => ({ data: "" });
    const legacy = await plugin.metadataMarkdown(item, "noteDoc");
    const userExtra = "\n\n## 我自己的笔记\n\n不要丢。";
    const calls = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/query/sql") return [];
        if (url === "/api/export/exportMdContent") return { content: siYuanExport(legacy + userExtra, "Paper Home") };
        if (url === "/api/block/prependBlock") return [{ doOperations: [{ action: "insert", id: "prepended1" }] }];
        return null;
    };
    const result = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(result.mode, "prepended");
    assert.equal(calls.some((call) => call.url === "/api/block/updateBlock"), false);
    assert.equal(calls.some((call) => call.url === "/api/block/deleteBlock"), false);
    const prepend = calls.find((call) => call.url === "/api/block/prependBlock");
    assert.equal(prepend.data.parentID, "homeDoc");
    assert.match(prepend.data.data, /# Paper Home/);
    assert.equal(calls.some((call) => call.url === "/api/attr/setBlockAttrs" && call.data.id === "prepended1"), true);
});

test("legacy homepage whose Zotero metadata changed still migrates by block structure", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    item.attachments = [];
    item.data.tags = [{ tag: "fresh-tag-from-zotero" }];
    const updates = [];
    const attrs = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.request = async (url, data) => {
        if (url === "/api/query/sql") {
            if (String(data.stmt).includes(PluginClass.ATTR_HOME)) return [];
            return [{ id: "superBlock1" }];
        }
        if (url === "/api/block/getChildBlocks") return updates.length ? [{ id: "superBlock1", type: "s", markdown: "{{{row" }] : legacyChildBlocks(homepageItem(), "noteDoc");
        if (url === "/api/export/exportMdContent") return { content: "metadata changed since legacy doc was created" };
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        if (url === "/api/attr/setBlockAttrs") { attrs.push(data); return null; }
        return null;
    };
    const result = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(result.mode, "migrated");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, "homeDoc");
    assert.match(updates[0].data, /\{\{\{row\n/);
    assert.equal(attrs.at(-1).id, "superBlock1");
    assert.equal(result.blockId, "superBlock1");
});

test("legacy homepage with an extra user block is preserved even when metadata changed", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    item.attachments = [];
    const calls = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/query/sql") return [];
        if (url === "/api/block/getChildBlocks") return legacyChildBlocks(homepageItem(), "noteDoc", { type: "p", markdown: "我的笔记", content: "我的笔记" });
        if (url === "/api/export/exportMdContent") return { content: "# legacy doc with user content" };
        if (url === "/api/block/prependBlock") return [{ doOperations: [{ action: "insert", id: "prepended1" }] }];
        return null;
    };
    const result = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(result.mode, "prepended");
    assert.equal(calls.some((call) => call.url === "/api/block/updateBlock"), false);
    assert.equal(calls.some((call) => call.url === "/api/block/deleteBlock"), false);
    assert.equal(calls.some((call) => call.url === "/api/attr/setBlockAttrs" && call.data.id === "prepended1"), true);
});

test("refresh right after migration updates the managed block even while the SQL index is stale", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    item.attachments = [];
    plugin.zoteroRequest = async () => ({ data: "" });
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    let superblockExists = false;
    let hasHomeAttr = false;
    const calls = [];
    plugin.request = async (url, data) => {
        calls.push({ url, data });
        if (url === "/api/query/sql") return [];
        if (url === "/api/block/getChildBlocks") return superblockExists ? [{ id: "superBlock1", type: "s", markdown: "{{{row" }] : legacyChildBlocks(homepageItem(), "noteDoc");
        if (url === "/api/attr/getBlockAttrs") return hasHomeAttr && data.id === "superBlock1" ? { [PluginClass.ATTR_HOME]: "true" } : {};
        if (url === "/api/block/updateBlock") {
            if (data.id === "homeDoc") superblockExists = true;
            return null;
        }
        if (url === "/api/block/prependBlock") throw new Error("should not prepend a duplicate homepage");
        if (url === "/api/attr/setBlockAttrs") {
            if (data.id === "superBlock1") hasHomeAttr = true;
            return null;
        }
        if (url === "/api/export/exportMdContent") return { content: "legacy doc" };
        return null;
    };
    const first = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(first.mode, "migrated");
    assert.equal(first.blockId, "superBlock1");
    const second = await plugin.refreshHomepage(item, { notify: false });
    assert.equal(second.mode, "updated");
    assert.equal(second.blockId, "superBlock1");
    assert.equal(calls.some((call) => call.url === "/api/block/prependBlock"), false);
    assert.equal(calls.filter((call) => call.url === "/api/block/updateBlock").length, 2);
});

test("opening the homepage auto-refreshes from Zotero once per window and ignores other documents", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    plugin.library.items = [item];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.enqueueStrict = (operation) => operation();
    plugin.reportFailure = (error) => { throw error; };
    const updates = [];
    plugin.zoteroRequest = async (url) => {
        if (url === "/users/0/items/PAPER001") {
            const fresh = remoteItem("PAPER001");
            fresh.data.title = "Auto Refreshed";
            return { data: fresh };
        }
        if (url === "/users/0/items/PAPER001/children") return { data: [] };
        return { data: "" };
    };
    plugin.request = async (url, data) => {
        if (url === "/api/query/sql") {
            if (String(data.stmt).includes(PluginClass.ATTR_HOME)) return [{ block_id: "homeBlock1" }];
            return [];
        }
        if (url === "/api/block/updateBlock") { updates.push(data); return null; }
        return null;
    };
    await plugin.handleHomepageOpened("homeDoc");
    assert.equal(updates.length, 1);
    assert.match(updates[0].data, /Auto Refreshed/);
    const second = plugin.handleHomepageOpened("homeDoc");
    assert.equal(second, null);
    assert.equal(updates.length, 1);
    // 打开笔记页会触发阅读进度同步（不是首页刷新），同样受节流保护。
    const syncs = [];
    plugin.syncReadingProgress = async (key) => { syncs.push(key); return { status: "unavailable" }; };
    const noteOpen = plugin.handleHomepageOpened("noteDoc");
    assert.ok(noteOpen && typeof noteOpen.then === "function");
    await noteOpen;
    assert.deepEqual(syncs, ["PAPER001"]);
    assert.equal(updates.length, 1);
});

test("clicking the homepage refresh link triggers a refresh instead of opening a URL", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    plugin.library.items = [item];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    const refreshes = [];
    plugin.refreshHomepage = async (target, options) => { refreshes.push({ key: target.key, options }); return { status: "refreshed" }; };
    plugin.enqueueStrict = (operation) => Promise.resolve().then(operation);
    let opened = 0;
    const previousWindow = globalThis.window;
    globalThis.window = { open: () => { opened++; } };
    try {
        let prevented = 0;
        let stopped = 0;
        const node = { getAttribute: () => "zotero-notes://refresh?item=PAPER001" };
        const event = {
            button: 0,
            target: { closest: () => node },
            preventDefault: () => { prevented++; },
            stopPropagation: () => { stopped++; }
        };
        plugin.handleZoteroLinkClick(event);
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(prevented, 1);
        assert.equal(stopped, 1);
        assert.equal(opened, 0);
        assert.equal(refreshes.length, 1);
        assert.equal(refreshes[0].key, "PAPER001");
        assert.equal(refreshes[0].options.fresh, true);
    } finally {
        globalThis.window = previousWindow;
    }
});

test("auto homepage refresh skips instead of rewriting with empty metadata when the item is uncached and Zotero fails", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    plugin.library.items = [];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.enqueueStrict = (operation) => operation();
    plugin.zoteroRequest = async () => { throw new Error("Failed to fetch"); };
    const calls = [];
    plugin.request = async (url, data) => { calls.push({ url, data }); return null; };
    const result = await plugin.handleHomepageOpened("homeDoc");
    assert.equal(result.status, "skipped");
    assert.equal(calls.length, 0, "the managed homepage must not be rewritten");
});

test("manual metadata refresh reports a failure instead of refreshed when Zotero is unreachable", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    plugin.library.items = [item];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.zoteroRequest = async () => { throw new Error("Failed to fetch"); };
    const calls = [];
    plugin.request = async (url, data) => { calls.push({ url, data }); return null; };
    messages.length = 0;
    const result = await plugin.refreshMetadata(item);
    assert.equal(result.status, "failed");
    assert.equal(calls.length, 0, "the homepage must not be overwritten on a failed manual refresh");
    assert.ok(messages.some((message) => message.includes(plugin.t("refreshFailed"))), "missing failure notice");
    assert.equal(messages.some((message) => message.includes(plugin.t("metadataRefreshed"))), false);
});

test("manual metadata refresh still succeeds and notifies when Zotero answers", async () => {
    const plugin = ledgerPlugin({ entries: {} });
    const item = homepageItem();
    plugin.library.items = [item];
    plugin.bindings["server:PAPER001"] = { itemKey: "PAPER001", parentDocId: "homeDoc", noteDocId: "noteDoc" };
    plugin.zoteroRequest = async (url) => {
        if (url === "/users/0/items/PAPER001") {
            const fresh = remoteItem("PAPER001");
            fresh.data.title = "Paper Home Refreshed";
            return { data: fresh };
        }
        if (url === "/users/0/items/PAPER001/children") return { data: [] };
        return { data: "" };
    };
    plugin.request = async (url) => {
        if (url === "/api/query/sql") return [{ block_id: "homeBlock1" }];
        return null;
    };
    messages.length = 0;
    const result = await plugin.refreshMetadata(item);
    assert.equal(result.status, "refreshed");
    assert.ok(messages.some((message) => message.includes(plugin.t("metadataRefreshed"))));
});

test("template settings expose editable homepage and note templates with safe defaults", () => {
    const plugin = makePlugin();
    const tabs = plugin.settingsTabs();
    const writing = tabs.find((tab) => tab.id === "writing");
    const fields = writing.fields.map((field) => field.key);
    assert.ok(fields.includes("homeTemplate"));
    assert.ok(fields.includes("noteTemplate"));
    const defaults = plugin.normalizeSettings({});
    assert.match(defaults.homeTemplate, /\{\{attachmentTable\}\}/);
    assert.match(defaults.homeTemplate, /\{\{refreshButton\}\}/);
    assert.equal(plugin.normalizeSettings({ homeTemplate: "   " }).homeTemplate, PluginClass.DEFAULT_HOME_TEMPLATE);
    assert.equal(plugin.normalizeSettings({ homeTemplate: "custom {{title}}" }).homeTemplate, "custom {{title}}");
    const effort = tabs.find((tab) => tab.id === "translation").fields.find((field) => field.key === "translationServerReasoningEffort");
    assert.equal(effort.type, "select");
    assert.deepEqual(effort.options.map(([value]) => value), ["", "none", "low", "medium", "high", "xhigh", "max"]);
});

test("ledger preserves the translation flag and pdf page count is parsed safely", () => {
    const ledger = PluginClass.normalizeAttachmentLedger({
        entries: {
            "server:ITEM:TRANS": { attachmentKey: "TRANS", itemKey: "ITEM", assetPath: "assets/zotero/ITEM/a.pdf", translation: true }
        }
    });
    assert.equal(ledger.entries["server:ITEM:TRANS"].translation, true);
    const bytes = new TextEncoder().encode("%PDF-1.4 << /Type /Pages /Count 12 >>");
    assert.equal(PluginClass.pdfPageCountFromBytes(bytes), 12);
    assert.equal(PluginClass.pdfPageCountFromBytes(new Uint8Array()), 0);
    assert.equal(PluginClass.isTranslationFilename("paper.no_watermark.zh-CN.mono.pdf"), true);
    assert.equal(PluginClass.isTranslationFilename("stored.pdf"), false);
});

test("homepage attachment table CSS scrolls horizontally instead of clipping status text", () => {
    const css = fs.readFileSync("index.css", "utf8");
    assert.match(css, /\[custom-zotero-home="true"\] \.table[^{]*\{[^}]*overflow-x:\s*auto/);
    assert.match(css, /\[custom-zotero-home="true"\] \.table > div\[contenteditable="false"\] \{[^}]*overflow-x:\s*auto/);
    assert.match(css, /\[custom-zotero-home="true"\] \.table > div\[contenteditable="false"\]::-webkit-scrollbar \{[^}]*height:\s*8px/);
    assert.match(css, /\[custom-zotero-home="true"\] table \{[^}]*width:\s*max-content/);
    assert.match(css, /\[custom-zotero-home="true"\] table \{[^}]*table-layout:\s*auto/);
    assert.match(css, /\[custom-zotero-home="true"\] table td \{[^}]*white-space:\s*nowrap/);
    assert.match(css, /\[custom-zotero-home="true"\] table td \{[^}]*word-break:\s*keep-all/);
    assert.match(css, /\[custom-zotero-home="true"\] table th \{[^}]*white-space:\s*nowrap/);
});
