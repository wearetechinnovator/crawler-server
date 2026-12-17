const test = require("node:test");
const assert = require("node:assert/strict");
const { ensureCrawlIndexes, indexChunks } = require("../service/crawlIndex");

const data = { vectorCollectionName: "test", propertyId: "p1", knowledgeId: "s1", type: "website" };
const chunks = [{ content: "Training courses", meta: { url: "https://example.org" } }];
const embeddings = { embedDocuments: async texts => texts.map(() => [1, 0]) };

function fakeClient() {
    const schema = {};
    const calls = [];
    return {
        schema, calls,
        async getCollection() { return { payload_schema: schema }; },
        async createPayloadIndex(name, options) {
            assert.equal(name, "test");
            assert.equal(options.wait, true);
            assert.equal(options.field_schema, "keyword");
            schema[options.field_name] = { data_type: options.field_schema };
            calls.push(options.field_name);
        },
        async upsert(name, { points, wait }) {
            assert.equal(name, "test");
            assert.equal(wait, true);
            this.points = points;
            this.total = (this.total || 0) + points.length;
            calls.push("upsert");
        },
        async setPayload(name, options) {
            assert.equal(name, "test");
            assert.equal(options.wait, true);
            this.publish = options;
            calls.push("publish");
        },
        async count(name, { filter, exact }) {
            assert.equal(name, "test");
            assert.equal(exact, true);
            assert.deepEqual(filter.must, [
                { key: "metadata.propertyId", match: { value: "p1" } },
                { key: "metadata.crawlId", match: { value: this.points[0].payload.metadata.crawlId } }
            ]);
            calls.push("count");
            return { count: this.total };
        },
        async delete(name, { filter, wait }) {
            assert.equal(name, "test");
            assert.equal(wait, true);
            for (const { key } of [...filter.must, ...filter.must_not]) {
                assert.ok(schema[key], "Missing index for " + key);
            }
            this.filter = filter;
            calls.push("delete");
        }
    };
}

test("new collections index every website cleanup field", async () => {
    const client = fakeClient();
    await ensureCrawlIndexes(client, "test");
    assert.deepEqual(client.calls, ["metadata.propertyId", "metadata.type", "metadata.knowledgeId", "metadata.crawlId"]);
});

test("legacy collection gets its missing index before writing, then only older points of this source are removed", async () => {
    const client = fakeClient();
    for (const field of ["propertyId", "type", "knowledgeId"]) {
        client.schema["metadata." + field] = { data_type: "keyword" };
    }
    await indexChunks(client, data, chunks, embeddings);
    assert.deepEqual(client.calls, ["metadata.crawlId", "upsert", "delete"]);
    const { crawlId } = client.points[0].payload.metadata;
    assert.ok(crawlId);
    assert.deepEqual(client.filter, {
        must: [
            { key: "metadata.propertyId", match: { any: ["p1", "pending:p1"] } },
            { key: "metadata.type", match: { value: "website" } },
            { key: "metadata.knowledgeId", match: { value: "s1" } }
        ],
        must_not: [{ key: "metadata.crawlId", match: { value: crawlId } }]
    });
    client.calls.length = 0;
    await indexChunks(client, data, chunks, embeddings);
    assert.deepEqual(client.calls, ["upsert", "delete"]);
    assert.notEqual(client.points[0].payload.metadata.crawlId, crawlId);
});

test("687 chunks are embedded sequentially and published only after all 22 uploads", async () => {
    const client = fakeClient();
    await ensureCrawlIndexes(client, "test");
    client.calls.length = 0;
    const input = Array.from({ length: 687 }, (_, i) => ({ content: "Text " + i, meta: { chunkIndex: i } }));
    const progress = [];
    const ids = new Set();
    let active = false;
    let generation;
    let uploaded = 0;
    const model = {
        async embedDocuments(texts) {
            assert.equal(active, false);
            assert.ok(texts.length > 0 && texts.length <= 4);
            active = true;
            await new Promise(resolve => setImmediate(resolve));
            active = false;
            return texts.map(text => [Number(text.split(" ")[1]), 1]);
        }
    };
    const upsert = client.upsert.bind(client);
    client.upsert = async (name, options) => {
        assert.ok(options.points.length <= 32);
        for (const { id, vector, payload } of options.points) {
            generation ??= payload.metadata.crawlId;
            assert.equal(payload.metadata.crawlId, generation);
            assert.equal(payload.metadata.propertyId, "pending:p1");
            assert.equal(payload.metadata.chunkIndex, uploaded);
            assert.equal(payload.content, input[uploaded].content);
            assert.deepEqual(vector, [uploaded, 1]);
            ids.add(id);
            uploaded++;
        }
        await upsert(name, options);
    };
    await indexChunks(client, data, input, model, (done, total) => {
        assert.equal(done, uploaded);
        assert.equal(total, 687);
        progress.push(done);
    });
    assert.equal(ids.size, 687);
    assert.equal(progress.at(-1), 687);
    assert.deepEqual(client.calls, [...Array(22).fill("upsert"), "publish", "count", "delete"]);
    assert.equal(client.publish.key, "metadata");
    assert.deepEqual(client.publish.payload, { propertyId: "p1" });
    const current = { key: "metadata.crawlId", match: { value: generation } };
    assert.deepEqual(client.publish.filter.must, [...client.filter.must, current]);
    assert.deepEqual(client.filter.must_not, [current]);
});

test("a later upload error leaves partial batches hidden and the old crawl searchable", async () => {
    const client = fakeClient();
    await ensureCrawlIndexes(client, "test");
    client.calls.length = 0;
    const upsert = client.upsert.bind(client);
    client.upsert = async (...args) => {
        if (client.points) throw new Error("connection lost");
        await upsert(...args);
    };
    await assert.rejects(indexChunks(client, data, Array(65).fill(chunks[0]), embeddings), /connection lost/);
    assert.ok(client.points.every(p => p.payload.metadata.propertyId === "pending:p1"));
    assert.deepEqual(client.calls, ["upsert"]);
});

test("missing published vectors prevent cleanup of the old crawl", async () => {
    const client = fakeClient();
    client.count = async () => ({ count: 32 });
    await assert.rejects(indexChunks(client, data, Array(33).fill(chunks[0]), embeddings), /published 32 of 33/);
    assert.ok(!client.calls.includes("delete"));
});

test("index or upload failure preserves previously indexed points", async () => {
    const client = fakeClient();
    await ensureCrawlIndexes(client, "test");
    delete client.schema["metadata.crawlId"];
    client.calls.length = 0;
    const createIndex = client.createPayloadIndex;
    client.createPayloadIndex = async () => { throw new Error("index failed"); };
    await assert.rejects(indexChunks(client, data, chunks, embeddings), /index failed/);
    assert.deepEqual(client.calls, []);
    client.createPayloadIndex = createIndex;
    client.upsert = async () => { throw new Error("upload failed"); };
    await assert.rejects(indexChunks(client, data, chunks, embeddings), /upload failed/);
    assert.deepEqual(client.calls, ["metadata.crawlId"]);
});
