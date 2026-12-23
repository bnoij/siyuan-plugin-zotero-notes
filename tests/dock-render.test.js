const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function makeNode(tag = "div") {
    const node = {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        title: "",
        hidden: false,
        dataset: {},
        style: {},
        children: [],
        classList: {
            add(name) { node.className = `${node.className} ${name}`.trim(); },
            contains(name) { return String(node.className).split(/\s+/).includes(name); }
        },
        setAttribute() {},
        addEventListener() {},
        append(...children) { node.children.push(...children); }
    };
    return node;
}

function countByClass(node, className) {
    let total = String(node.className).split(/\s+/).includes(className) ? 1 : 0;
    node.children.forEach((child) => { total += countByClass(child, className); });
    return total;
}

function findByClass(node, className, found = []) {
    if (String(node.className).split(/\s+/).includes(className)) found.push(node);
    node.children.forEach((child) => findByClass(child, className, found));
    return found;
}

function withDocument(run) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement: (tag) => makeNode(tag),
        createElementNS: (namespace, tag) => makeNode(tag)
    };
    return Promise.resolve()
        .then(run)
        .finally(() => { globalThis.document = previous; });
}

function setup() {
    const plugin = makePlugin();
    plugin.recoveryRequired = new Set();
    plugin.readStateFor = () => ({ status: "", progress: null });
    plugin.library.collections = [
        { key: "C1", data: { key: "C1", name: "World", parentCollection: false } },
        { key: "C2", data: { key: "C2", name: "Other", parentCollection: false } }
    ];
    const inCollection = (key, collectionKey) => {
        const item = remoteItem(key);
        item.data.collections = [collectionKey];
        return item;
    };
    plugin.library.items = [
        inCollection("A1", "C1"),
        inCollection("A2", "C1"),
        inCollection("A3", "C1"),
        inCollection("B1", "C2"),
        inCollection("B2", "C2")
    ];
    return plugin;
}

test("only expanded collections create item rows", async () => {
    await withDocument(async () => {
        const plugin = setup();
        plugin.expanded = new Set(["C1"]);
        const collections = plugin.library.collections;

        const expandedRow = plugin.renderCollection(collections[0], collections);
        const collapsedRow = plugin.renderCollection(collections[1], collections);

        assert.equal(countByClass(expandedRow, "siyuan-plugin-zotero-notes__item"), 3);
        assert.equal(countByClass(collapsedRow, "siyuan-plugin-zotero-notes__item"), 0);
        // 折叠分类仍然显示标题与计数。
        assert.equal(findByClass(collapsedRow, "siyuan-plugin-zotero-notes__count")[0].textContent, "2");
    });
});

test("the uncategorized node only creates item rows when expanded", async () => {
    await withDocument(async () => {
        const plugin = setup();
        const items = plugin.library.items.slice(0, 2);

        plugin.expanded = new Set();
        assert.equal(countByClass(plugin.renderVirtualCollection("未分类", items), "siyuan-plugin-zotero-notes__item"), 0);

        plugin.expanded = new Set(["__uncategorized__"]);
        assert.equal(countByClass(plugin.renderVirtualCollection("未分类", items), "siyuan-plugin-zotero-notes__item"), 2);
    });
});
