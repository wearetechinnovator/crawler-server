const { randomUUID } = require("node:crypto");
const { QdrantVectorStore } = require("@langchain/qdrant");

// Qdrant strict mode requires an index for every filter field, including must_not.
const filterFields = ["metadata.propertyId", "metadata.type", "metadata.knowledgeId", "metadata.crawlId"];

async function ensureCrawlIndexes(client, collectionName, schema = {}) {
    const missing = filterFields.filter(field => !schema[field]);
    await Promise.all(missing.map(field => client.createPayloadIndex(collectionName, {
        field_name: field,
        field_schema: "keyword",
        wait: true
    })));
}

async function indexChunks(client, data, chunks, embeddings) {
    const { vectorCollectionName: collectionName, type } = data;
    const propertyId = String(data.propertyId);
    const knowledgeId = String(data.knowledgeId);
    const crawlId = randomUUID();
    const docs = chunks.filter(chunk => chunk.content?.trim()).map(chunk => ({
        pageContent: chunk.content,
        metadata: { ...chunk.meta, propertyId, type, knowledgeId, crawlId }
    }));
    if (!docs.length) throw new Error("No content was extracted");

    if (type === "website") {
        // Repair older collections before writing any replacement points.
        const { payload_schema } = await client.getCollection(collectionName);
        await ensureCrawlIndexes(client, collectionName, payload_schema);
    }

    await QdrantVectorStore.fromDocuments(docs, embeddings, { client, collectionName });
    if (type !== "website") return;

    // Only remove older versions of this source after the new points are stored.
    await client.delete(collectionName, {
        wait: true,
        filter: {
            must: [
                { key: "metadata.propertyId", match: { value: propertyId } },
                { key: "metadata.type", match: { value: type } },
                { key: "metadata.knowledgeId", match: { value: knowledgeId } }
            ],
            must_not: [{ key: "metadata.crawlId", match: { value: crawlId } }]
        }
    });
}

module.exports = { ensureCrawlIndexes, indexChunks };
