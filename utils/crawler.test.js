const test = require("node:test");
const assert = require("node:assert/strict");
const Crawler = require("../service/Crawler.service");

test("crawler chunks stop at the end of the page and allow zero overlap", () => {
    const options = { startUrl: "https://example.org", chunkSize: 6 };
    const overlapping = new Crawler({ ...options, chunkOverlap: 2 });
    assert.deepEqual(overlapping.chunkText("abcdefghij").map(c => c.content), ["abcdef", "efghij"]);
    assert.deepEqual(overlapping.chunkText("  ").length, 0);
    const separate = new Crawler({ ...options, chunkOverlap: 0 });
    assert.deepEqual(separate.chunkText("abcdefgh").map(c => c.content), ["abcdef", "gh"]);
    assert.throws(() => new Crawler({ ...options, chunkOverlap: 6 }), RangeError);
});
