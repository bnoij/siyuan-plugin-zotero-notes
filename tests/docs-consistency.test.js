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

test("every screenshot referenced by the manual exists on disk", () => {
    const manual = fs.readFileSync(path.join(root, "docs", "manual", "README.md"), "utf8");
    const refs = [...manual.matchAll(/\]\((shots\/[^)]+)\)/g)].map((match) => match[1]);
    assert.ok(refs.length > 0, "manual references no screenshots");
    const missing = refs.filter((ref) => !fs.existsSync(path.join(root, "docs", "manual", ref)));
    assert.deepEqual(missing, [], "manual references missing screenshots");
});

test("the manual references every end-to-end walkthrough screenshot", () => {
    const manual = fs.readFileSync(path.join(root, "docs", "manual", "README.md"), "utf8");
    const referenced = new Set([...manual.matchAll(/\]\((shots\/[^)]+)\)/g)].map((match) => path.basename(match[1])));
    const expected = Array.from({ length: 13 }, (_, index) => `m8-${String(index + 1).padStart(2, "0")}-`);
    const missing = expected.filter((prefix) => ![...referenced].some((name) => name.startsWith(prefix)));
    assert.deepEqual(missing, [], "manual does not reference every m8-01..m8-13 walkthrough screenshot");
});

test("no two screenshots referenced by the manual are the same file", () => {
    const crypto = require("node:crypto");
    const manual = fs.readFileSync(path.join(root, "docs", "manual", "README.md"), "utf8");
    const refs = [...new Set([...manual.matchAll(/\]\((shots\/[^)]+)\)/g)].map((match) => match[1]))];
    const byHash = {};
    refs.forEach((ref) => {
        const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "docs", "manual", ref))).digest("hex");
        (byHash[hash] = byHash[hash] || []).push(ref);
    });
    const duplicates = Object.values(byHash).filter((group) => group.length > 1);
    assert.deepEqual(duplicates, [], "manual references byte-identical screenshots as if they were different evidence");
});

test("the entry matrix and the goal ledger exist", () => {
    for (const relative of ["docs/entry-matrix.md", "docs/goal-2026-12-round-07.zh_CN.md", "docs/development-lessons.zh_CN.md"]) {
        assert.ok(fs.existsSync(path.join(root, relative)), `missing ${relative}`);
    }
});
