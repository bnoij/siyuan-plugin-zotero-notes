const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function makeTempPdf(t, name = "paper.pdf", bytes = "%PDF-1.7 original") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zotero-notes-import-"));
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return file;
}

function makeSiyuanFetch() {
    const files = new Map();
    const uploads = [];
    const removed = [];
    let counter = 0;
    const jsonResponse = (status, payload) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(payload),
        json: async () => payload
    });
    const fetchMock = async (url, init = {}) => {
        if (url === "/api/asset/upload") {
            const form = init.body;
            const dir = String(form.get("assetsDirPath") || "");
            const file = form.get("file[]");
            const rawName = String(file.name || "attachment.bin");
            const dot = rawName.lastIndexOf(".");
            const ext = dot > 0 ? rawName.slice(dot) : "";
            const base = dot > 0 ? rawName.slice(0, dot) : rawName;
            const assetPath = dir + base + "-" + (++counter) + ext;
            const bytes = new Uint8Array(await file.arrayBuffer());
            files.set(assetPath, bytes);
            uploads.push({ dir, name: rawName, assetPath, bytes });
            return jsonResponse(200, {
                code: 0,
                data: {
                    succMap: { [rawName]: assetPath },
                    succFiles: [{ index: 0, name: rawName, path: assetPath }]
                }
            });
        }
        if (url === "/api/file/getFile") {
            const payload = JSON.parse(init.body);
            const assetPath = String(payload.path || "").replace(/^\/data\//, "");
            if (files.has(assetPath)) {
                const bytes = files.get(assetPath);
                return {
                    ok: true,
                    status: 200,
                    text: async () => Buffer.from(bytes).toString("utf8"),
                    json: async () => ({ code: 0, msg: "", data: null }),
                    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
                };
            }
            return jsonResponse(202, { code: 404, msg: "not found", data: null });
        }
        if (url === "/api/file/removeFile") {
            const payload = JSON.parse(init.body);
            const assetPath = String(payload.path || "").replace(/^\/data\//, "");
            removed.push(assetPath);
            files.delete(assetPath);
            return jsonResponse(200, { code: 0, msg: "", data: null });
        }
        throw new Error("unexpected fetch " + url);
    };
    return { files, uploads, removed, fetchMock };
}

function withSiyuanFetch(t, runtime) {
    const previous = globalThis.fetch;
    globalThis.fetch = runtime.fetchMock;
    t.after(() => { globalThis.fetch = previous; });
}

function stubZoteroFiles(plugin, map) {
    plugin.zoteroRequest = async (requestPath) => {
        if (requestPath.endsWith("/children")) return { data: map.children || [] };
        const match = /\/items\/([^/]+)\/file\/view\/url$/.exec(requestPath);
        if (match) {
            const file = map.files[match[1]];
            if (!file) {
                const error = new Error("missing attachment " + match[1]);
                error.status = 404;
                throw error;
            }
            return { data: pathToFileURL(file).href };
        }
        throw new Error("unexpected zoteroRequest " + requestPath);
    };
}

function importPlugin(writes) {
    const plugin = makePlugin();
    plugin.settings = plugin.normalizeSettings({});
    plugin.saveData = async (name, value) => { writes.push({ name, value }); };
    plugin.recordActivity = async () => {};
    return plugin;
}

test("attachment import settings normalize paths and reject escapes", () => {
    const plugin = makePlugin();
    const basic = plugin.settingsTabs().find((tab) => tab.id === "basic");
    assert.ok(basic.fields.some((field) => field.key === "attachmentImportDir"));
    assert.equal(plugin.t("attachmentImportDir"), "附件导入目录");
    assert.equal(plugin.normalizeSettings({}).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "  /assets/zotero/ " }).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "my\\papers\\" }).attachmentImportDir, "assets/my/papers");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "assets/../outside" }).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "../../Windows" }).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "C:\\temp" }).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.normalizeSettings({ attachmentImportDir: "assets/bad?name" }).attachmentImportDir, "assets/zotero");
    assert.equal(plugin.constructor.safeAttachmentFilename("C:\\docs\\my paper?.pdf", "fallback.pdf"), "my paper_.pdf");
    assert.equal(plugin.constructor.attachmentMarkdownLink("assets/zotero/P/paper a.pdf", "paper a.pdf"), "[paper a.pdf](assets/zotero/P/paper%20a.pdf)");
});

test("importItemAttachments uploads a Zotero attachment into the configured directory and records the ledger", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    plugin.library.serverID = "server";
    const pdf = makeTempPdf(t, "original paper.pdf", "%PDF-1.7 original attachment");
    const item = { key: "PAPER001", attachments: [] };
    stubZoteroFiles(plugin, {
        children: [{ key: "ATT1", data: { itemType: "attachment", contentType: "application/pdf", filename: "original paper.pdf", linkMode: "imported_file" } }],
        files: { ATT1: pdf }
    });

    const result = await plugin.importItemAttachments(item);
    assert.equal(result.status, "completed");
    assert.equal(result.imported, 1);
    assert.equal(result.skipped, 0);
    assert.equal(result.failed, 0);
    assert.equal(runtime.uploads.length, 1);
    assert.equal(runtime.uploads[0].dir, "assets/zotero/PAPER001/");
    assert.equal(runtime.uploads[0].name, "original paper.pdf");
    const imported = result.results[0];
    assert.equal(imported.status, "imported");
    assert.equal(imported.attachmentKey, "ATT1");
    assert.equal(imported.itemKey, "PAPER001");
    assert.equal(imported.filename, "original paper.pdf");
    assert.equal(imported.size, Buffer.byteLength("%PDF-1.7 original attachment"));
    assert.match(imported.assetPath, /^assets\/zotero\/PAPER001\/original paper-1\.pdf$/);
    assert.equal(imported.reference, imported.assetPath);
    assert.equal(imported.markdown, "[original paper.pdf](" + imported.assetPath.replace(/ /g, "%20") + ")");
    assert.ok(imported.importedAt > 0);
    assert.match(imported.hash, /^[0-9a-f]{32}$/);
    assert.ok(runtime.files.has(imported.assetPath));

    const ledgerWrite = writes.filter((entry) => entry.name === "attachment-ledger.json").pop();
    assert.ok(ledgerWrite);
    const saved = ledgerWrite.value.entries["server:PAPER001:ATT1"];
    assert.equal(saved.assetPath, imported.assetPath);
    assert.equal(saved.filename, "original paper.pdf");
    assert.equal(saved.size, imported.size);
    assert.equal(saved.hash, imported.hash);
    assert.equal(saved.importedAt, imported.importedAt);
});

test("re-importing the same unchanged attachment skips uploading and creates no duplicate", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const pdf = makeTempPdf(t);
    const item = { key: "PAPER002" };
    stubZoteroFiles(plugin, {
        children: [{ key: "ATT2", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.pdf", linkMode: "imported_file" } }],
        files: { ATT2: pdf }
    });

    const first = await plugin.importItemAttachments(item);
    const second = await plugin.importItemAttachments(item);
    assert.equal(first.imported, 1);
    assert.equal(second.status, "completed");
    assert.equal(second.imported, 0);
    assert.equal(second.skipped, 1);
    assert.equal(second.results[0].status, "unchanged");
    assert.equal(runtime.uploads.length, 1);
    assert.equal(second.results[0].assetPath, first.results[0].assetPath);
    assert.equal(runtime.files.size, 1);
});

test("a Zotero-side attachment update re-uploads and removes the stale SiYuan copy", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const pdf = makeTempPdf(t, "paper.pdf", "%PDF v1");
    const item = { key: "PAPER003" };
    const children = [{ key: "ATT3", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.pdf", linkMode: "imported_file" } }];
    stubZoteroFiles(plugin, { children, files: { ATT3: pdf } });

    const first = await plugin.importItemAttachments(item);
    fs.writeFileSync(pdf, "%PDF v2 updated");
    const second = await plugin.importItemAttachments(item);

    assert.equal(second.imported, 1);
    assert.equal(second.results[0].status, "updated");
    assert.notEqual(second.results[0].assetPath, first.results[0].assetPath);
    assert.equal(runtime.uploads.length, 2);
    assert.equal(runtime.uploads[1].bytes.length, Buffer.byteLength("%PDF v2 updated"));
    assert.deepEqual(runtime.removed, [first.results[0].assetPath]);
    assert.equal(runtime.files.has(first.results[0].assetPath), false);
    assert.equal(runtime.files.size, 1);

    const ledgerWrite = writes.filter((entry) => entry.name === "attachment-ledger.json").pop();
    const saved = ledgerWrite.value.entries["server:PAPER003:ATT3"];
    assert.equal(saved.assetPath, second.results[0].assetPath);
    assert.equal(saved.hash, second.results[0].hash);
});

test("a missing SiYuan asset is detected and restored on the next import", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const pdf = makeTempPdf(t, "paper.pdf", "%PDF v1");
    const item = { key: "PAPER004" };
    stubZoteroFiles(plugin, {
        children: [{ key: "ATT4", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.pdf", linkMode: "imported_file" } }],
        files: { ATT4: pdf }
    });

    const first = await plugin.importItemAttachments(item);
    runtime.files.delete(first.results[0].assetPath);
    const second = await plugin.importItemAttachments(item);

    assert.equal(second.imported, 1);
    assert.equal(second.skipped, 0);
    assert.equal(second.results[0].status, "restored");
    assert.equal(runtime.uploads.length, 2);
    assert.notEqual(second.results[0].assetPath, first.results[0].assetPath);
    assert.ok(runtime.files.has(second.results[0].assetPath));
});

test("changing the configured directory moves existing attachments on the next import", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const pdf = makeTempPdf(t, "paper.pdf", "%PDF v1");
    const item = { key: "PAPER005" };
    stubZoteroFiles(plugin, {
        children: [{ key: "ATT5", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.pdf", linkMode: "imported_file" } }],
        files: { ATT5: pdf }
    });

    const first = await plugin.importItemAttachments(item);
    assert.match(first.results[0].assetPath, /^assets\/zotero\/PAPER005\//);
    plugin.settings = plugin.normalizeSettings({ attachmentImportDir: "assets/zotero-papers" });
    const second = await plugin.importItemAttachments(item);
    assert.match(second.results[0].assetPath, /^assets\/zotero-papers\/PAPER005\//);
    assert.equal(runtime.uploads.length, 2);
    assert.equal(runtime.uploads[1].dir, "assets/zotero-papers/PAPER005/");
    assert.deepEqual(runtime.removed, [first.results[0].assetPath]);
    assert.equal(runtime.files.size, 1);
});

test("the item action imports both the original PDF and the translated child attachment into the same directory", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const original = makeTempPdf(t, "paper.pdf", "%PDF original");
    const dir = path.dirname(original);
    const translated = path.join(dir, "paper.zh-CN.no_watermark.mono.pdf");
    fs.writeFileSync(translated, "%PDF translated mono");
    const item = { key: "PAPER006" };
    stubZoteroFiles(plugin, {
        children: [
            { key: "ATT6", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.pdf", linkMode: "imported_file" } },
            { key: "TRANS6", data: { itemType: "attachment", contentType: "application/pdf", filename: "paper.zh-CN.no_watermark.mono.pdf", linkMode: "imported_file" } },
            { key: "NOTE6", data: { itemType: "note", note: "not an attachment" } },
            { key: "URL6", data: { itemType: "attachment", contentType: "application/pdf", filename: "linked.pdf", linkMode: "linked_url" } }
        ],
        files: { ATT6: original, TRANS6: translated }
    });

    const result = await plugin.importItemAttachments(item);
    assert.equal(result.status, "completed");
    assert.equal(result.imported, 2);
    assert.equal(result.failed, 0);
    assert.deepEqual(runtime.uploads.map((entry) => entry.dir), ["assets/zotero/PAPER006/", "assets/zotero/PAPER006/"]);
    const translatedResult = result.results.find((entry) => entry.attachmentKey === "TRANS6");
    assert.ok(translatedResult);
    assert.equal(translatedResult.filename, "paper.zh-CN.no_watermark.mono.pdf");
    assert.match(translatedResult.assetPath, /^assets\/zotero\/PAPER006\/paper\.zh-CN\.no_watermark\.mono-\d+\.pdf$/);
});

test("translationAttachment can import 8890 translation bytes into the same configured directory", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    plugin.settings = plugin.normalizeSettings({
        translationBackend: "server",
        attachmentImportDir: "assets/zotero-translations",
        translationServerSecretName: "MINIMAX_API_KEY"
    });
    const pdf = makeTempPdf(t, "paper.pdf", "%PDF original");
    const translatedBytes = new TextEncoder().encode("%PDF translated by 8890");
    const calls = [];
    plugin.zoteroRequest = async (requestPath, options = {}) => {
        calls.push({ path: requestPath, options });
        if ((options.method || "GET") === "POST") return { data: { successful: { "0": { key: "TRANSLATED7", version: 1 } } } };
        return { data: pathToFileURL(pdf).href };
    };
    plugin.runPdf2zhServer = async () => ({ bytes: translatedBytes, filename: "paper.zh-CN.no_watermark.mono.pdf", mode: "mono", taskId: "T1" });
    plugin.withWriteKey = async (operation) => operation("key");
    plugin.uploadZoteroFile = async (key) => ({ key, exists: false });

    const item = { key: "PAPER007", attachments: [{ key: "PDF7", data: { contentType: "application/pdf", linkMode: "imported_file", filename: "paper.pdf" } }] };
    const result = await plugin.translationAttachment(item, "mono", { importToSiyuan: true });
    assert.equal(result.key, "TRANSLATED7");
    assert.ok(result.siyuan);
    assert.equal(result.siyuan.status, "imported");
    assert.equal(result.siyuan.attachmentKey, "TRANSLATED7");
    assert.equal(result.siyuan.itemKey, "PAPER007");
    assert.match(result.siyuan.assetPath, /^assets\/zotero-translations\/PAPER007\//);
    assert.equal(runtime.uploads.length, 1);
    assert.equal(runtime.uploads[0].dir, "assets/zotero-translations/PAPER007/");
    assert.equal(runtime.uploads[0].name, "paper.zh-CN.no_watermark.mono.pdf");
    assert.deepEqual(Array.from(runtime.uploads[0].bytes), Array.from(translatedBytes));

    const repeat = await plugin.translationAttachment(item, "mono", { importToSiyuan: true });
    assert.equal(repeat.siyuan.status, "unchanged");
    assert.equal(runtime.uploads.length, 1);
});

test("translationAttachment without importToSiyuan does not touch SiYuan assets", async (t) => {
    const plugin = makePlugin();
    plugin.settings = plugin.normalizeSettings({ translationBackend: "server", translationServerSecretName: "MINIMAX_API_KEY" });
    const pdf = makeTempPdf(t, "paper.pdf", "%PDF original");
    plugin.zoteroRequest = async (requestPath, options = {}) => {
        if ((options.method || "GET") === "POST") return { data: { successful: { "0": { key: "TRANSLATED8", version: 1 } } } };
        return { data: pathToFileURL(pdf).href };
    };
    plugin.runPdf2zhServer = async () => ({ bytes: new TextEncoder().encode("%PDF translated"), filename: "t.pdf", mode: "mono" });
    plugin.withWriteKey = async (operation) => operation("key");
    plugin.uploadZoteroFile = async (key) => ({ key, exists: false });
    plugin.recordActivity = async () => {};
    plugin.importAttachmentData = async () => { throw new Error("SiYuan import must be opt-in"); };
    const item = { key: "PAPER008", attachments: [{ key: "PDF8", data: { contentType: "application/pdf", linkMode: "imported_file", filename: "paper.pdf" } }] };
    const result = await plugin.translationAttachment(item, "mono");
    assert.equal(result.key, "TRANSLATED8");
    assert.equal(result.siyuan, undefined);
});

test("translated bytes can be imported directly with a stable per-item ledger key", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    plugin.settings = plugin.normalizeSettings({ attachmentImportDir: "assets/zotero" });
    const bytes = new TextEncoder().encode("%PDF translated dual");
    const first = await plugin.importTranslatedAttachment({ key: "PAPER009" }, {
        bytes,
        filename: "paper.zh-CN.dual.pdf",
        mode: "dual"
    });
    assert.equal(first.status, "imported");
    assert.equal(first.attachmentKey, "PAPER009:translation:dual");
    assert.match(first.assetPath, /^assets\/zotero\/PAPER009\/paper\.zh-CN\.dual-\d+\.pdf$/);
    const second = await plugin.importTranslatedAttachment({ key: "PAPER009" }, {
        bytes,
        filename: "paper.zh-CN.dual.pdf",
        mode: "dual"
    });
    assert.equal(second.status, "unchanged");
    assert.equal(runtime.uploads.length, 1);
});

test("items without file attachments abort without uploading", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    stubZoteroFiles(plugin, { children: [{ key: "NOTE1", data: { itemType: "note" } }], files: {} });
    const result = await plugin.importItemAttachments({ key: "PAPER010" });
    assert.equal(result.status, "aborted");
    assert.equal(result.imported, 0);
    assert.equal(runtime.uploads.length, 0);
    assert.equal(writes.filter((entry) => entry.name === "attachment-ledger.json").length, 0);
});

test("one failed attachment does not block the others and all failures mark the batch failed", async (t) => {
    const runtime = makeSiyuanFetch();
    withSiyuanFetch(t, runtime);
    const writes = [];
    const plugin = importPlugin(writes);
    const pdf = makeTempPdf(t, "ok.pdf", "%PDF ok");
    const item = { key: "PAPER011" };
    stubZoteroFiles(plugin, {
        children: [
            { key: "BROKEN", data: { itemType: "attachment", contentType: "application/pdf", filename: "broken.pdf", linkMode: "imported_file" } },
            { key: "GOOD", data: { itemType: "attachment", contentType: "application/pdf", filename: "ok.pdf", linkMode: "imported_file" } }
        ],
        files: { GOOD: pdf }
    });
    const partial = await plugin.importItemAttachments(item);
    assert.equal(partial.status, "completed");
    assert.equal(partial.imported, 1);
    assert.equal(partial.failed, 1);
    assert.equal(partial.results.find((entry) => entry.attachmentKey === "BROKEN").status, "failed");

    stubZoteroFiles(plugin, {
        children: [{ key: "BROKEN", data: { itemType: "attachment", contentType: "application/pdf", filename: "broken.pdf", linkMode: "imported_file" } }],
        files: {}
    });
    const failed = await plugin.importItemAttachments(item);
    assert.equal(failed.status, "failed");
    assert.equal(failed.imported, 0);
    assert.equal(failed.failed, 1);
});

test("upload failures surface the kernel message and do not write a ledger entry", async (t) => {
    const previous = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (url === "/api/asset/upload") {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: -1, msg: "assets 目录不可写", data: null })
            };
        }
        throw new Error("unexpected fetch " + url);
    };
    t.after(() => { globalThis.fetch = previous; });
    const writes = [];
    const plugin = importPlugin(writes);
    await assert.rejects(
        plugin.importTranslatedAttachment({ key: "PAPER012" }, { bytes: new TextEncoder().encode("%PDF"), filename: "x.pdf" }),
        /assets 目录不可写/
    );
    assert.equal(writes.filter((entry) => entry.name === "attachment-ledger.json").length, 0);
});

test("ledger normalization keeps valid entries and drops malformed rows", () => {
    const normalized = makePlugin().constructor.normalizeAttachmentLedger({
        version: 1,
        entries: {
            ok: { attachmentKey: "A1", itemKey: "P1", assetPath: "assets\\zotero\\P1\\a.pdf", filename: "a.pdf", size: "12", hash: "abc", importedAt: 42 },
            missingPath: { attachmentKey: "A2" },
            missingKey: { assetPath: "assets/zotero/P1/b.pdf" },
            garbage: null
        }
    });
    assert.deepEqual(Object.keys(normalized.entries), ["ok"]);
    assert.equal(normalized.entries.ok.assetPath, "assets/zotero/P1/a.pdf");
    assert.equal(normalized.entries.ok.size, 12);
    assert.equal(normalized.entries.ok.importedAt, 42);
    assert.equal(normalized.entries.ok.importedFilename, "a.pdf");
});

test("the dock item action is wired to importItemAttachments", async () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER013");
    const action = plugin.dockActionModel(item, null).secondary.find((entry) => entry.label === plugin.t("importAttachments"));
    assert.ok(action);
    assert.equal(action.disabled, false);
    let importedKey = "";
    plugin.importItemAttachments = async (target) => { importedKey = target.key; return { status: "completed" }; };
    await action.onClick();
    assert.equal(importedKey, "PAPER013");
});
