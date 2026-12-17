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
        async getCollections() { return { collections: [{ name: "test" }] }; },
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
            calls.push("upsert");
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
            { key: "metadata.propertyId", match: { value: "p1" } },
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
