const test = require("node:test");
const assert = require("node:assert/strict");
const { makePlugin } = require("./helpers/load-plugin.js");

test("normalizeSettings fills the related-paper defaults", () => {
    const plugin = makePlugin();
    const settings = plugin.normalizeSettings({});
    assert.equal(settings.relatedMaxCandidates, 5);
    assert.equal(settings.relatedSimilarityThreshold, 2);
    assert.equal(settings.relatedWriteBack, false);
    assert.equal(settings.citationLinkBehavior, "card");
});

test("normalizeSettings clamps the related-paper limits into range", () => {
    const plugin = makePlugin();
    const low = plugin.normalizeSettings({ relatedMaxCandidates: 0, relatedSimilarityThreshold: -3 });
    assert.equal(low.relatedMaxCandidates, 1);
    assert.equal(low.relatedSimilarityThreshold, 1);
    const high = plugin.normalizeSettings({ relatedMaxCandidates: 999, relatedSimilarityThreshold: 999 });
    assert.equal(high.relatedMaxCandidates, 50);
    assert.equal(high.relatedSimilarityThreshold, 20);
});

test("normalizeSettings falls back for unusable related-paper limits", () => {
    const plugin = makePlugin();
    const settings = plugin.normalizeSettings({ relatedMaxCandidates: "abc", relatedSimilarityThreshold: null });
    assert.equal(settings.relatedMaxCandidates, 5);
    assert.equal(settings.relatedSimilarityThreshold, 2);
});

test("normalizeSettings accepts numeric strings and coerces the write-back switch", () => {
    const plugin = makePlugin();
    const settings = plugin.normalizeSettings({ relatedMaxCandidates: "7", relatedSimilarityThreshold: "3", relatedWriteBack: "yes" });
    assert.equal(settings.relatedMaxCandidates, 7);
    assert.equal(settings.relatedSimilarityThreshold, 3);
    assert.equal(settings.relatedWriteBack, true);
    assert.equal(plugin.normalizeSettings({ relatedWriteBack: 0 }).relatedWriteBack, false);
});

test("normalizeSettings keeps a known citation link behavior and rejects unknown ones", () => {
    const plugin = makePlugin();
    assert.equal(plugin.normalizeSettings({ citationLinkBehavior: "ctrl" }).citationLinkBehavior, "ctrl");
    assert.equal(plugin.normalizeSettings({ citationLinkBehavior: "always" }).citationLinkBehavior, "always");
    assert.equal(plugin.normalizeSettings({ citationLinkBehavior: "nope" }).citationLinkBehavior, "card");
});
