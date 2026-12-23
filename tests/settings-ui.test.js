const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

function withSimpleDocument(run) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement: (tag) => ({ tagName: String(tag).toUpperCase(), className: "", textContent: "", children: [], append(...items) { this.children.push(...items); } })
    };
    return run().finally(() => { globalThis.document = previous; });
}

const ALL_KEYS = [
    "notebook", "rootName", "authorLimit",
    "autoImport", "syncMode", "librarySyncInterval", "noteSyncInterval", "workflowQueueEnabled",
    "readingSyncEnabled", "readingStartPercent", "readingDonePercent",
    "citationStyle", "citationForm", "bibliographyHeading", "citeKeyFormat", "defaultPaperTags", "noteTemplate", "homeTemplate",
    "pdf2zhPath", "translationBackend", "translationServerUrl", "translationServerEngine", "translationServerService", "translationServerModel", "translationServerReasoningEffort", "translationServerApiUrl", "translationServerSecretName",
    "translationSource", "translationTarget", "translationConcurrency", "translationDualConcurrency", "translationSecretNames"
];

test("settings schema exposes six workflow tabs and every existing setting", () => {
    const plugin = makePlugin();
    const tabs = plugin.settingsTabs();
    assert.deepEqual(tabs.map((tab) => tab.id), ["basic", "sync", "writing", "translation", "related", "advanced"]);
    const keys = tabs.flatMap((tab) => tab.fields.map((field) => field.key).filter(Boolean));
    for (const key of ALL_KEYS) assert.ok(keys.includes(key), `missing ${key}`);
});

test("tab selection preserves draft and performs no persistence", () => {
    const plugin = makePlugin();
    let writes = 0;
    plugin.saveData = async () => { writes++; };
    plugin.settingsDraft = { ...plugin.settings, rootName: "Unsaved" };
    plugin.selectSettingsTab("translation");
    assert.equal(plugin.activeSettingsTab, "translation");
    assert.equal(plugin.settingsDraft.rootName, "Unsaved");
    assert.equal(writes, 0);
});

test("saveSettingsDraft normalizes all settings including dual concurrency", async () => {
    const plugin = makePlugin();
    const saved = [];
    plugin.saveData = async (name, value) => saved.push({ name, value });
    plugin.settingsDraft = Object.fromEntries(ALL_KEYS.map((key) => [key, plugin.settings[key]]));
    Object.assign(plugin.settingsDraft, {
        notebook: "notebook",
        rootName: "Zotero",
        translationDualConcurrency: "128",
        translationConcurrency: "2"
    });
    await plugin.saveSettingsDraft();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "settings.json");
    assert.equal(saved[0].value.translationDualConcurrency, 128);
    assert.equal(saved[0].value.translationConcurrency, 2);
    assert.deepEqual(saved[0].value.translationSecretNames, []);
});

test("binding inspection runs only on demand and reports recoverable issues", async () => {
    const plugin = makePlugin();
    const item = remoteItem("PAPER001");
    plugin.library.items = [item];
    plugin.bindings[plugin.bindingKey(item.key)] = { itemKey: item.key, parentDocId: "paper", noteDocId: "missing" };
    let inspections = 0;
    plugin.inspectBindingDocuments = async () => {
        inspections++;
        return { boundParentExists: true, boundNoteExists: false, parentDocId: "paper", noteDocId: "", parentPath: "/Zotero/Paper", notePath: "/Zotero/Paper/Note", recoveryMode: "note" };
    };
    assert.equal(inspections, 0);
    const issues = await plugin.inspectBindingIssues();
    assert.equal(inspections, 1);
    assert.deepEqual(issues.map((issue) => issue.itemKey), ["PAPER001"]);
});


test("writing template hints wrap placeholders as unbreakable spans", async () => {
    await withSimpleDocument(async () => {
        const plugin = makePlugin();
        const container = { children: [], append(...items) { this.children.push(...items); } };
        plugin.appendHintWithPlaceholders(container, "可用占位符：{{title}} {{authors}} {{DOI}}；条件 {{if 字段}}…{{end}}。");
        const placeholders = container.children.filter((child) => String(child.className).includes("__placeholder"));
        assert.deepEqual(placeholders.map((child) => child.textContent), ["{{title}}", "{{authors}}", "{{DOI}}", "{{if 字段}}", "{{end}}"]);
        assert.equal(container.children.map((child) => child.textContent).join(""), "可用占位符：{{title}} {{authors}} {{DOI}}；条件 {{if 字段}}…{{end}}。");
        const css = fs.readFileSync("index.css", "utf8");
        assert.match(css, /\.siyuan-plugin-zotero-notes__placeholder\s*\{[^}]*white-space:\s*nowrap/);
        assert.match(css, /\.siyuan-plugin-zotero-notes__settings-hint\s*\{[^}]*overflow-wrap:\s*break-word/);
        assert.match(css, /\.siyuan-plugin-zotero-notes__settings-hint\s*\{[^}]*word-break:\s*keep-all/);
    });
});

test("checkbox settings use the visible host switch style", async () => {
    const previous = globalThis.document;
    globalThis.document = {
        createElement: (tag) => ({
            tagName: String(tag).toUpperCase(), className: "", textContent: "", children: [], dataset: {}, attributes: {},
            append(...items) { this.children.push(...items); },
            addEventListener() {},
            setAttribute(name, value) { this.attributes[name] = value; }
        })
    };
    try {
        const plugin = makePlugin();
        plugin.settingsDraft = { ...plugin.settings };
        plugin.settingControls = {};
        const field = plugin.createSettingsField({ key: "readingSyncEnabled", label: "自动同步阅读进度", type: "checkbox", hint: "提示" });
        const control = field.children.find((child) => child.dataset && child.dataset.key === "readingSyncEnabled");
        assert.ok(control, "checkbox control missing");
        assert.equal(control.type, "checkbox");
        assert.equal(control.className, "b3-switch");
        assert.equal(control.attributes["aria-label"], "自动同步阅读进度");
        const css = fs.readFileSync("index.css", "utf8");
        assert.match(css, /\.siyuan-plugin-zotero-notes__settings-field input\[type="checkbox"\]\.b3-switch\s*\{[^}]*justify-self:\s*start/);
    } finally {
        globalThis.document = previous;
    }
});

test("onDataChanged does not erase a draft while the settings surface is open", async () => {
    const plugin = makePlugin();
    plugin.settingsSurfaceOpen = true;
    plugin.settingsDraft = { ...plugin.settings, rootName: "Unsaved draft" };
    plugin.loadData = async (name) => name === "settings.json" ? { rootName: "External change" } : null;
    plugin.syncSettingsControls = () => { throw new Error("must not refresh controls while editing"); };
    await plugin.onDataChanged();
    assert.equal(plugin.settingsDraft.rootName, "Unsaved draft");
});
