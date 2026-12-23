const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function makeNode() {
    const handlers = {};
    return {
        className: "",
        textContent: "",
        type: "",
        children: [],
        style: {},
        offsetWidth: 320,
        offsetHeight: 120,
        removed: false,
        classList: { add() {} },
        setAttribute() {},
        append(...children) { this.children.push(...children); },
        addEventListener(type, handler) { handlers[type] = handler; },
        remove() { this.removed = true; },
        contains(node) { return node === this || this.children.includes(node); },
        handlers
    };
}

function withDom(run) {
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const opened = [];
    const listeners = [];
    const body = { children: [], append(child) { this.children.push(child); } };
    globalThis.window = {
        innerWidth: 1280,
        innerHeight: 800,
        open: (uri) => { opened.push(uri); },
        addEventListener: (type, handler) => { listeners.push({ type, handler }); },
        removeEventListener: (type, handler) => {
            const index = listeners.findIndex((entry) => entry.type === type && entry.handler === handler);
            if (index >= 0) listeners.splice(index, 1);
        }
    };
    globalThis.document = { createElement: () => makeNode(), body };
    return Promise.resolve().then(() => run({ opened, listeners, body })).finally(() => {
        globalThis.window = previousWindow;
        globalThis.document = previousDocument;
    });
}

function linkEvent(href, options = {}) {
    const node = {
        getAttribute: (name) => (name === "data-href" || name === "href" ? href : null),
        getBoundingClientRect: () => ({ left: 100, top: 100, bottom: 120, width: 80, height: 20 }),
        closest: () => null,
        contains: (target) => target === node
    };
    return {
        button: 0,
        ctrlKey: !!options.ctrlKey,
        metaKey: !!options.metaKey,
        target: { closest: (selector) => (selector.includes("zotero://") ? node : null) },
        preventDefault() { this.prevented = true; },
        stopPropagation() { this.stopped = true; }
    };
}

const CITATION = "zotero://select/library/items/ABCD1234?f=numeric&zkeys=ABCD1234";

test("zoteroLinkType classifies select links as citations", () => {
    const plugin = makePlugin();
    assert.equal(plugin.zoteroLinkType(CITATION), "citation");
});

test("zoteroLinkType classifies open-pdf links with an annotation key as annotations", () => {
    const plugin = makePlugin();
    assert.equal(plugin.zoteroLinkType("zotero://open-pdf/library/items/PDF1?page=2&annotation=ANNO1"), "annotation");
});

test("zoteroLinkType classifies plain open-pdf links as pdf", () => {
    const plugin = makePlugin();
    assert.equal(plugin.zoteroLinkType("zotero://open-pdf/library/items/PDF1?page=2"), "pdf");
});

test("zoteroLinkType returns other for unknown schemes and empty for non-zotero links", () => {
    const plugin = makePlugin();
    assert.equal(plugin.zoteroLinkType("zotero://attachment/library/items/A1"), "other");
    assert.equal(plugin.zoteroLinkType("https://example.com"), "");
});

test("citationLinkBehavior defaults to the info card", () => {
    const plugin = makePlugin();
    assert.equal(plugin.citationLinkBehavior(), "card");
});

test("citationLinkBehavior falls back to the info card for unknown values", () => {
    const plugin = makePlugin();
    plugin.settings = { ...plugin.settings, citationLinkBehavior: "nope" };
    assert.equal(plugin.citationLinkBehavior(), "card");
});

test("citationLinkBehavior keeps the three supported values", () => {
    const plugin = makePlugin();
    for (const value of ["card", "ctrl", "always"]) {
        plugin.settings = { ...plugin.settings, citationLinkBehavior: value };
        assert.equal(plugin.citationLinkBehavior(), value);
    }
});

test("normalizeSettings keeps a valid citation link behavior and repairs an invalid one", () => {
    const plugin = makePlugin();
    assert.equal(plugin.normalizeSettings({ citationLinkBehavior: "always" }).citationLinkBehavior, "always");
    assert.equal(plugin.normalizeSettings({ citationLinkBehavior: "bogus" }).citationLinkBehavior, "card");
    assert.equal(plugin.normalizeSettings({}).citationLinkBehavior, "card");
});

test("a plain click on a citation link shows the card and does not launch Zotero", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.deepEqual(opened, []);
        assert.equal(body.children.length, 1);
        assert.ok(plugin.citationCard);
    });
});

test("ctrl+click on a citation link launches Zotero without a card", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION, { ctrlKey: true }));
        assert.deepEqual(opened, [CITATION]);
        assert.equal(body.children.length, 0);
    });
});

test("the ctrl mode ignores a plain click and jumps on ctrl+click", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.settings = { ...plugin.settings, citationLinkBehavior: "ctrl" };
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.deepEqual(opened, []);
        assert.equal(body.children.length, 0);
        plugin.handleZoteroLinkClick(linkEvent(CITATION, { metaKey: true }));
        assert.equal(opened.length, 1);
    });
});

test("the always mode launches Zotero on a plain click", async () => {
    await withDom(async ({ opened }) => {
        const plugin = makePlugin();
        plugin.settings = { ...plugin.settings, citationLinkBehavior: "always" };
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.equal(opened.length, 1);
    });
});

test("pdf and annotation links keep jumping on a plain click", async () => {
    await withDom(async ({ opened }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent("zotero://open-pdf/library/items/PDF1?page=2"));
        plugin.handleZoteroLinkClick(linkEvent("zotero://open-pdf/library/items/PDF1?annotation=ANNO1"));
        assert.deepEqual(opened, ["zotero://open-pdf/library/items/PDF1?page=2", "zotero://open-pdf/library/items/PDF1?annotation=ANNO1"]);
    });
});

test("a bare select link to a key outside the library jumps instead of opening the card", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent("zotero://select/library/items/ATTACH1"));
        assert.deepEqual(opened, ["zotero://select/library/items/ATTACH1"]);
        assert.equal(body.children.length, 0);
        assert.ok(!plugin.citationCard);
    });
});

test("a bare select link to a library item still opens the card", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.library.items = [remoteItem("ABCD1234")];
        plugin.handleZoteroLinkClick(linkEvent("zotero://select/library/items/ABCD1234"));
        assert.deepEqual(opened, []);
        assert.equal(body.children.length, 1);
    });
});

test("a citation link keeps the card even when its item left the library", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.deepEqual(opened, []);
        assert.equal(body.children.length, 1);
    });
});

test("the ctrl mode still jumps for a bare select link to an attachment key", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.settings = { ...plugin.settings, citationLinkBehavior: "ctrl" };
        plugin.handleZoteroLinkClick(linkEvent("zotero://select/library/items/ATTACH1"));
        assert.deepEqual(opened, ["zotero://select/library/items/ATTACH1"]);
        assert.equal(body.children.length, 0);
    });
});

test("a second click on the same citation link closes the card", async () => {
    await withDom(async ({ body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.equal(body.children.length, 1);
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        assert.equal(plugin.citationCard, null);
        assert.equal(body.children[0].removed, true);
    });
});

test("Escape closes the card and removes its listeners", async () => {
    await withDom(async ({ listeners }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        const keyListener = listeners.find((entry) => entry.type === "keydown");
        assert.ok(keyListener);
        keyListener.handler({ key: "Escape", preventDefault() {} });
        assert.equal(plugin.citationCard, null);
        assert.equal(listeners.some((entry) => entry.type === "keydown"), false);
    });
});

test("a click outside the card closes it", async () => {
    await withDom(async ({ listeners }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        const clickListener = listeners.find((entry) => entry.type === "click");
        assert.ok(clickListener);
        clickListener.handler({ target: { closest: () => null } });
        assert.equal(plugin.citationCard, null);
    });
});

test("the card open button launches Zotero and closes the card", async () => {
    await withDom(async ({ opened }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        const actions = plugin.citationCard.element.children.at(-1);
        assert.equal(actions.children.length, 3);
        actions.children[0].handlers.click();
        assert.equal(opened.length, 1);
        assert.equal(plugin.citationCard, null);
    });
});

test("the card edit and locate buttons queue the citation actions", async () => {
    await withDom(async () => {
        const plugin = makePlugin();
        const queued = [];
        plugin.enqueue = (operation) => { queued.push(operation); };
        plugin.handleZoteroLinkClick(linkEvent(CITATION));
        const actions = plugin.citationCard.element.children.at(-1);
        actions.children[1].handlers.click();
        actions.children[2].handlers.click();
        assert.equal(queued.length, 2);
        assert.equal(plugin.citationCard, null);
    });
});

test("non-zotero links are left to the host", async () => {
    await withDom(async ({ opened, body }) => {
        const plugin = makePlugin();
        plugin.handleZoteroLinkClick(linkEvent("https://example.com"));
        assert.deepEqual(opened, []);
        assert.equal(body.children.length, 0);
    });
});

test("middle clicks are ignored", async () => {
    await withDom(async ({ opened }) => {
        const plugin = makePlugin();
        const event = linkEvent(CITATION);
        event.button = 1;
        plugin.handleZoteroLinkClick(event);
        assert.deepEqual(opened, []);
    });
});
