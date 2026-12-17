const test = require("node:test");
const assert = require("node:assert/strict");
const Source = require("../models/knowledgeSource.model");
const Log = require("../models/crawlLog.model");
const { recoverStalledCrawl } = require("../service/stalledCrawl");

test("terminal stalls clear only the matching in-progress source and notify it once", async t => {
    const job = {
        failedReason: "job stalled more than allowable limit",
        timestamp: Date.now(),
        data: { propertyId: "p", knowledgeId: "s", userId: "u", type: "website" }
    };
    const emit = t.mock.fn();
    const io = { to(room) { assert.equal(room, "property:p"); return { emit }; } };
    const log = t.mock.method(Log, "create", async () => {});
    let state = "crawling";
    let updatedAt = job.timestamp + 1;
    const update = t.mock.method(Source, "updateOne", async (filter, changes) => {
        assert.deepEqual(filter, {
            _id: "s", property_id: "p", user_id: "u", is_crawled: "crawling",
            updatedAt: { $lte: new Date(job.timestamp) }
        });
        if (filter.is_crawled !== state || updatedAt > filter.updatedAt.$lte) return { matchedCount: 0 };
        assert.deepEqual(changes.$set, { is_crawled: "failed" });
        state = changes.$set.is_crawled;
        return { matchedCount: 1 };
    });
    await recoverStalledCrawl({ ...job, failedReason: "ordinary failure" }, io);
    assert.equal(update.mock.callCount(), 0);
    await recoverStalledCrawl(job, io);
    assert.equal(state, "crawling");
    assert.equal(emit.mock.callCount(), 0);
    updatedAt = job.timestamp - 1;
    await recoverStalledCrawl(job, io);
    await recoverStalledCrawl(job, io);
    assert.equal(state, "failed");
    assert.equal(log.mock.callCount(), 1);
    assert.equal(emit.mock.callCount(), 1);
    assert.deepEqual(emit.mock.calls[0].arguments, ["crawl_complete", { status: false, id: "s" }]);
});
