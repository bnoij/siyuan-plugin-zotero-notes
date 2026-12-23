const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem, messages, messageCalls, hiddenMessages } = require("./helpers/load-plugin.js");
const PluginClass = require("../index.js");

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
        append(...children) { node.children.push(...children); },
        replaceChildren(...children) { node.children = [...children]; }
    };
    return node;
}

function findByClass(node, className, found = []) {
    if (String(node.className).split(/\s+/).includes(className)) found.push(node);
    (node.children || []).forEach((child) => findByClass(child, className, found));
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

test("library and status counts follow the filtered search results", async () => {
    await withDocument(async () => {
        const plugin = makePlugin();
        plugin.recoveryRequired = new Set();
        plugin.selectedItems = new Set();
        plugin.expanded = new Set();
        plugin.readFilter = "all";
        plugin.searchQuery = "";
        plugin.readStateFor = () => ({ status: "", progress: null });
        delete plugin.renderStatus;
        plugin.treeElement = makeNode("div");
        plugin.statusElement = makeNode("div");
        plugin.library.collections = [];
        plugin.library.items = ["A1", "A2", "B1"].map((key) => {
            const item = remoteItem(key);
            item.data.title = key === "B1" ? "Beta paper" : "Alpha paper";
            return item;
        });

        plugin.renderTree();
        assert.equal(findByClass(plugin.treeElement, "siyuan-plugin-zotero-notes__count")[0].textContent, "3");
        assert.equal(plugin.statusElement.textContent, "3 篇文献");

        plugin.searchQuery = "alpha";
        plugin.renderTree();
        assert.equal(findByClass(plugin.treeElement, "siyuan-plugin-zotero-notes__count")[0].textContent, "2");
        assert.equal(plugin.statusElement.textContent, "2 / 3 篇文献");

        plugin.searchQuery = "zzz";
        plugin.renderTree();
        assert.equal(findByClass(plugin.treeElement, "siyuan-plugin-zotero-notes__count")[0].textContent, "0");
        assert.equal(plugin.statusElement.textContent, "0 / 3 篇文献");

        plugin.searchQuery = "";
        plugin.renderTree();
        assert.equal(findByClass(plugin.treeElement, "siyuan-plugin-zotero-notes__count")[0].textContent, "3");
        assert.equal(plugin.statusElement.textContent, "3 篇文献");
    });
});

test("failure toasts use the shortened timeout and keep plugin-owned ids", () => {
    messages.length = 0;
    messageCalls.length = 0;
    hiddenMessages.length = 0;
    const plugin = makePlugin();
    plugin.reportFailure(new Error("boom"));
    assert.equal(messageCalls.length, 1);
    assert.match(messageCalls[0].message, /操作失败.*boom/);
    assert.equal(messageCalls[0].timeout, PluginClass.FAILURE_MESSAGE_MS);
    assert.ok(messageCalls[0].timeout <= 4000, "failure toast must not linger for 8 seconds");
    assert.equal(plugin.toastIds.size, 1);
    plugin.reportFailure(Object.assign(new Error("aborted"), { name: "AbortError" }));
    assert.equal(messageCalls.length, 1, "abort errors stay silent");
});

test("a new notify or a subsequent action dismisses the previous plugin toast", async () => {
    messages.length = 0;
    messageCalls.length = 0;
    hiddenMessages.length = 0;
    const plugin = makePlugin();
    plugin.notify("first failure", 3500);
    const firstId = [...plugin.toastIds][0];
    plugin.notify("second message", 2000);
    const secondId = [...plugin.toastIds][0];
    assert.ok(hiddenMessages.includes(firstId), "old toast is dismissed when a new one appears");
    assert.deepEqual([...plugin.toastIds], [secondId]);
    await plugin.enqueue(async () => "ok");
    assert.ok(hiddenMessages.includes(secondId), "subsequent action dismisses the toast");
    assert.equal(plugin.toastIds.size, 0);
});

test("dismissToast is a no-op when no plugin toast is tracked", () => {
    const plugin = makePlugin();
    assert.equal(plugin.dismissToast(), 0);
});
