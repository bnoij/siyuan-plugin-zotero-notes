const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

test("normalizeCSLItem maps authors, dates, journal, DOI, and arXiv identity", () => {
    const plugin = makePlugin();
    const paper = plugin.normalizeCSLItem({
        id: "paper1",
        type: "article-journal",
        title: "Paper",
        author: [{ family: "Zhang", given: "San" }],
        issued: { "date-parts": [[2024, 12, 23]] },
        "container-title": "Journal",
        DOI: "10.1000/test",
        URL: "https://arxiv.org/abs/2401.00001",
        keyword: "one,two",
        abstract: "Abstract"
    });
    assert.equal(paper.itemType, "journalArticle");
    assert.equal(paper.date, "2024-12-23");
    assert.equal(paper.creators[0].family, "Zhang");
    assert.equal(paper.doi, "10.1000/test");
    assert.equal(paper.arxiv_id, "2401.00001");
    assert.equal(paper.abstract, "Abstract");
});

test("parseBibTeX handles multiple entries, nested braces, and escaped characters", () => {
    const plugin = makePlugin();
    const entries = plugin.parseBibTeX(`@article{zhang2024,
  title={A {Nested} Paper \& Study},
  author={Zhang, San and Lin, Si},
  journal={Journal},
  year={2024},
  doi={10.1000/test}
}
@book{book1, title={Book}, author={Li, Mo}, year={2020}`);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].data.title, "A {Nested} Paper & Study");
    assert.equal(entries[0].data.creators.length, 2);
    assert.equal(entries[0].data.DOI, "10.1000/test");
    assert.equal(entries[1].data.itemType, "book");
});

test("importPapers skips duplicates only after an explicit decision", async () => {
    const plugin = makePlugin();
    const duplicate = remoteItem("PAPER001");
    duplicate.data.title = "Duplicate";
    duplicate.data.DOI = "10.1000/test";
    plugin.library.items = [duplicate];
    const imported = [];
    plugin.ensurePapers = async (papers) => { imported.push(...papers); return papers.map((paper) => ({ key: paper.key })); };
    const paper = { title: "Duplicate", doi: "10.1000/test", creators: [], tags: [] };
    const skipped = await plugin.importPapers([paper], { duplicateAction: "skip" });
    assert.equal(skipped.skipped, 1);
    assert.equal(imported.length, 0);
    const created = await plugin.importPapers([paper], { duplicateAction: "create" });
    assert.equal(created.imported, 1);
    assert.equal(imported.length, 1);
});

test("importFile keeps import failures instead of hiding them behind parse errors", async () => {
    const plugin = makePlugin();
    plugin.importPapers = async () => ({
        imported: 0,
        skipped: 0,
        merged: 0,
        errors: [{ itemStatus: "error", error: "Zotero rejected the item" }]
    });
    const file = { text: async () => JSON.stringify([{ id: "x", type: "article-journal", title: "Paper" }]) };
    const outcome = await plugin.importFile(file, "skip");
    assert.equal(outcome.imported, 0);
    assert.equal(outcome.errors.length, 1);
    assert.equal(outcome.errors[0].error, "Zotero rejected the item");
});

test("importPapers reports merge failures instead of dropping them", async () => {
    const plugin = makePlugin();
    const duplicate = remoteItem("PAPER002");
    duplicate.data.title = "Duplicate";
    duplicate.data.DOI = "10.1000/merge";
    plugin.library.items = [duplicate];
    plugin.mergeIntoZoteroItem = async () => { throw new Error("Zotero rejected the merge"); };
    const result = await plugin.importPapers([{ title: "Duplicate", doi: "10.1000/merge", creators: [], tags: [] }], { duplicateAction: "merge" });
    assert.equal(result.merged, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].error, /rejected the merge/);
});

test("researchItemData never sends name together with firstName and lastName", () => {
    const plugin = makePlugin();
    const twoField = plugin.researchItemData({ title: "T", creators: [{ family: "Test", given: "Zotero Notes" }] });
    assert.deepEqual(twoField.creators, [{ creatorType: "author", lastName: "Test", firstName: "Zotero Notes" }]);
    assert.equal("name" in twoField.creators[0], false);
    const singleField = plugin.researchItemData({ title: "T", creators: [{ name: "Zotero Notes" }] });
    assert.deepEqual(singleField.creators, [{ creatorType: "author", name: "Zotero Notes" }]);
    const fromAuthors = plugin.researchItemData({ title: "T", authors: ["Someone"] });
    assert.deepEqual(fromAuthors.creators, [{ creatorType: "author", name: "Someone" }]);
    const empty = plugin.researchItemData({ title: "T", creators: [{ family: "", given: "" }] });
    assert.deepEqual(empty.creators, []);
});

test("createResearchItem reports the reason Zotero rejected the item", async () => {
    const plugin = makePlugin();
    plugin.withWriteKey = async (operation) => operation("KEY");
    plugin.zoteroRequest = async () => ({
        data: { successful: {}, failed: { "0": { code: 400, message: "Invalid itemType" } } },
        response: new Headers(),
        serverID: "server"
    });
    await assert.rejects(
        () => plugin.createResearchItem({ title: "Paper", creators: [], tags: [] }, ""),
        /Invalid itemType/
    );
});

test("createResearchItem retries with journalArticle when Zotero rejects the item type per item", async () => {
    const plugin = makePlugin();
    plugin.withWriteKey = async (operation) => operation("KEY");
    const bodies = [];
    let call = 0;
    plugin.zoteroRequest = async (path, options) => {
        bodies.push(options.body[0]);
        call += 1;
        if (call === 1) {
            return {
                data: { successful: {}, failed: { "0": { code: 400, message: "Invalid itemType preprint" } } },
                response: new Headers(),
                serverID: "server"
            };
        }
        return {
            data: { successful: { "0": { key: "NEWKEY1", data: { key: "NEWKEY1", itemType: "journalArticle" } } }, failed: {} },
            response: new Headers(),
            serverID: "server"
        };
    };

    const created = await plugin.createResearchItem({ title: "Paper", creators: [], tags: [] }, "");

    assert.equal(created.key, "NEWKEY1");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].itemType, "preprint");
    assert.equal(bodies[1].itemType, "journalArticle");
});

test("createResearchItem does not retry when Zotero rejects the item for another reason", async () => {
    const plugin = makePlugin();
    plugin.withWriteKey = async (operation) => operation("KEY");
    let calls = 0;
    plugin.zoteroRequest = async () => {
        calls += 1;
        return {
            data: { successful: {}, failed: { "0": { code: 400, message: "Creator data cannot contain both 'name' and 'firstName'/'lastName' properties" } } },
            response: new Headers(),
            serverID: "server"
        };
    };

    await assert.rejects(
        () => plugin.createResearchItem({ title: "Paper", creators: [], tags: [] }, ""),
        /Creator data cannot contain both/
    );
    assert.equal(calls, 1);
});

test("parseImportData rejects malformed content without losing valid entries", () => {
    const plugin = makePlugin();
    const result = plugin.parseImportData(`[{"type":"article-journal","title":"Paper","author":[]}]`);
    assert.equal(result.papers.length, 1);
    assert.throws(() => plugin.parseImportData("not-a-bibliography"), /无法识别/);
});
