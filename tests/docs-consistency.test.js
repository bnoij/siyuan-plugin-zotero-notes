const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

function fallbackKeys() {
    const source = fs.readFileSync(path.join(root, "index.js"), "utf8");
    const block = /const FALLBACK = \{([\s\S]*?)\n\};/.exec(source);
    assert.ok(block, "FALLBACK block not found in index.js");
    return [...block[1].matchAll(/^\s{4}([A-Za-z0-9_]+):/gm)].map((match) => match[1]);
}

function jsonKeys(name) {
    return Object.keys(JSON.parse(fs.readFileSync(path.join(root, "i18n", name), "utf8")));
}

function read(relative) {
    return fs.readFileSync(path.join(root, relative), "utf8");
}

function markdownFiles(dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...markdownFiles(full));
        else if (entry.name.endsWith(".md")) files.push(full);
    }
    return files;
}

test("the fallback dictionary and both locale files expose the same keys", () => {
    const fallback = fallbackKeys();
    const zh = jsonKeys("zh_CN.json");
    const en = jsonKeys("en.json");
    const missing = (have, want) => want.filter((key) => !have.includes(key));
    assert.deepEqual(missing(zh, fallback), [], "zh_CN.json misses fallback keys");
    assert.deepEqual(missing(en, fallback), [], "en.json misses fallback keys");
    assert.deepEqual(missing(fallback, zh), [], "FALLBACK misses zh_CN.json keys");
    assert.deepEqual(missing(fallback, en), [], "FALLBACK misses en.json keys");
});

test("every locale value is a non-empty string", () => {
    for (const name of ["zh_CN.json", "en.json"]) {
        const entries = Object.entries(JSON.parse(fs.readFileSync(path.join(root, "i18n", name), "utf8")));
        const blank = entries.filter(([, value]) => typeof value !== "string" || value.trim() === "").map(([key]) => key);
        assert.deepEqual(blank, [], `${name} has blank values`);
    }
});

test("the manual keeps its core chapters and no longer references removed screenshots", () => {
    const manual = read("docs/manual/README.md");
    assert.equal(fs.existsSync(path.join(root, "docs", "manual", "shots")), false, "the private screenshot directory must stay out of the repository");
    assert.doesNotMatch(manual, /shots\//, "manual still references removed screenshots");
    assert.doesNotMatch(manual, /!\[[^\]]*\]\(/, "manual still embeds images");
    for (const heading of ["## 1. 准备", "## 2. 第一次使用", "## 4. 写笔记并回传", "## 12. 阅读状态与进度", "## 13. 阅读统计", "## 16. 窄窗口与长内容", "## 17. 关于界面验证"]) {
        assert.ok(manual.includes(heading), `manual misses ${heading}`);
    }
});

test("the manual still lists all thirteen end-to-end walkthrough chains", () => {
    const manual = read("docs/manual/README.md");
    const chains = ["刷新文库", "新建笔记", "回传预览", "插入文献引用", "左键点击引用链接弹出信息卡", "Ctrl+点击跳 Zotero", "导入 PDF 标注", "跳回 PDF 标注", "设置阅读状态与进度", "状态筛选", "统计面板", "导出统计 CSV", "相关文献区"];
    const missing = chains.filter((chain) => !manual.includes(chain));
    assert.deepEqual(missing, [], "manual dropped walkthrough chains");
});

test("every image referenced by the READMEs exists under docs/images", () => {
    for (const name of ["README.md", "README_zh_CN.md"]) {
        const refs = [...read(name).matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1]);
        assert.ok(refs.length > 0, `${name} references no images`);
        const missing = refs.filter((ref) => (ref !== "preview.png" && !ref.startsWith("docs/images/")) || !fs.existsSync(path.join(root, ref)));
        assert.deepEqual(missing, [], `${name} references missing or unexpected images`);
    }
    const assets = fs.readdirSync(path.join(root, "docs", "images"));
    assert.ok(assets.length > 0, "docs/images is empty");
    assert.deepEqual(assets.filter((name) => !/\.jpg$/.test(name)), [], "docs/images contains unexpected file types");
});

test("repository docs contain no host paths, credential hints, or concrete Zotero identifiers", () => {
    const files = [...markdownFiles(path.join(root, "docs")), path.join(root, "README.md"), path.join(root, "README_zh_CN.md"), path.join(root, "CHANGELOG.md")];
    const forbidden = [
        { name: "Windows host path", pattern: /(?:^|[^A-Za-z])[A-Za-z]:[\\/]/m },
        { name: "credential hint", pattern: new RegExp("server" + "\\." + "token" + "|" + "siyuan" + "-use-" + "settings") },
        { name: "SiYuan document ID", pattern: /20\d{12}-[a-z0-9]{7}/m },
        { name: "concrete Zotero item link", pattern: /zotero:\/\/(?:select|open-pdf)\/library\/items\/[A-Z0-9]{8}/m }
    ];
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        for (const rule of forbidden) {
            assert.doesNotMatch(text, rule.pattern, `${path.relative(root, file)} still contains ${rule.name}`);
        }
    }
});

test("the entry matrix and development lessons exist and the goal ledger is gone", () => {
    for (const relative of ["docs/entry-matrix.md", "docs/development-lessons.zh_CN.md"]) {
        assert.ok(fs.existsSync(path.join(root, relative)), `missing ${relative}`);
    }
    assert.equal(fs.existsSync(path.join(root, "docs", "goal-2026-12-round-07.zh_CN.md")), false, "the goal ledger must stay out of the repository");
});
