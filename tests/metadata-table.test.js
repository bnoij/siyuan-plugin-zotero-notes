const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function attachment(key, data) {
    return { key, data: { key, itemType: "attachment", ...data } };
}

function tableRows(markdown) {
    return markdown.split("\n").filter((line) => line.startsWith("| ") && line.includes("zotero://select/library/items/"));
}

function rowFor(markdown, key) {
    return tableRows(markdown).find((line) => line.includes(`zotero://select/library/items/${key}`)) || "";
}

test("metadata table offers open-pdf only for file attachments", async () => {
    const plugin = makePlugin();
    plugin.zoteroRequest = async () => ({ data: "" });
    const item = remoteItem("PAPER001");
    item.attachments = [
        attachment("LINKPDF1", { title: "Linked PDF", linkMode: "linked_url", contentType: "application/pdf" }),
        attachment("URLPDF1", { title: "Imported URL PDF", linkMode: "imported_url", contentType: "application/pdf" }),
        attachment("FILEPDF1", { title: "Stored PDF", linkMode: "imported_file", contentType: "application/pdf", filename: "stored.pdf" }),
        attachment("HTML1", { title: "Snapshot", linkMode: "imported_url", contentType: "text/html" })
    ];

    const markdown = await plugin.metadataMarkdown(item, "");

    // 文件型 PDF 仍然给出「打开」链接。
    assert.match(rowFor(markdown, "FILEPDF1"), /\[打开\]\(zotero:\/\/open-pdf\/library\/items\/FILEPDF1\)/);
    // 链接型 PDF 没有本地文件，该列必须是「-」。
    assert.equal(rowFor(markdown, "LINKPDF1").includes("zotero://open-pdf"), false);
    assert.match(rowFor(markdown, "LINKPDF1"), /\| - \|$/);
    assert.equal(rowFor(markdown, "URLPDF1").includes("zotero://open-pdf"), false);
    assert.match(rowFor(markdown, "URLPDF1"), /\| - \|$/);
    // 非 PDF 附件仍是「-」。
    assert.equal(rowFor(markdown, "HTML1").includes("zotero://open-pdf"), false);
    assert.match(rowFor(markdown, "HTML1"), /\| - \|$/);
    // 「在 Zotero 中选中附件」一列对所有附件保持不变。
    ["LINKPDF1", "URLPDF1", "FILEPDF1", "HTML1"].forEach((key) => {
        assert.ok(rowFor(markdown, key).includes(`[选中](zotero://select/library/items/${key})`), `missing select link for ${key}`);
    });
});

test("metadata table keeps the open link when linkMode is absent", async () => {
    const plugin = makePlugin();
    plugin.zoteroRequest = async () => ({ data: "" });
    const item = remoteItem("PAPER002");
    item.attachments = [attachment("NOLINK1", { title: "Legacy PDF", contentType: "application/pdf" })];

    const markdown = await plugin.metadataMarkdown(item, "");

    assert.match(rowFor(markdown, "NOLINK1"), /\[打开\]\(zotero:\/\/open-pdf\/library\/items\/NOLINK1\)/);
});
