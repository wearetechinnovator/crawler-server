const { randomUUID } = require("node:crypto");
const { setImmediate } = require("node:timers/promises");

const EMBED_BATCH_SIZE = 4;
const UPLOAD_BATCH_SIZE = 32;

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

function sourceConditions(propertyId, type, knowledgeId) {
    return [
        { key: "metadata.propertyId", match: { any: [String(propertyId), `pending:${propertyId}`] } },
        { key: "metadata.type", match: { value: type } },
        { key: "metadata.knowledgeId", match: { value: String(knowledgeId) } }
    ];
}

async function indexChunks(client, data, chunks, embeddings, onProgress = () => { }) {
    const { vectorCollectionName: collectionName, type } = data;
    const propertyId = String(data.propertyId);
    const knowledgeId = String(data.knowledgeId);
    const crawlId = randomUUID();
    const docs = chunks.filter(chunk => chunk.content?.trim());
    if (!docs.length) throw new Error("No content was extracted");

    const staged = docs.length > UPLOAD_BATCH_SIZE;
    if (type === "website" || staged) {
        // Repair older collections before writing any replacement points.
        const { payload_schema } = await client.getCollection(collectionName);
        await ensureCrawlIndexes(client, collectionName, payload_schema);
    }

    // Queries filter on the real property ID. Keep incomplete uploads out of search,
    // including when a SIGKILL prevents the worker from running any cleanup.
    const uploadProperty = staged ? `pending:${propertyId}` : propertyId;
    const must = sourceConditions(propertyId, type, knowledgeId);
    const current = { key: "metadata.crawlId", match: { value: crawlId } };
    onProgress(0, docs.length);
    for (let start = 0; start < docs.length; start += UPLOAD_BATCH_SIZE) {
        const end = Math.min(start + UPLOAD_BATCH_SIZE, docs.length);
        const points = [];
        // The embeddings library runs its own batches concurrently. Pass only one
        // small batch at a time and let BullMQ renew its lock between calls.
        for (let i = start; i < end; i += EMBED_BATCH_SIZE) {
            const batch = docs.slice(i, Math.min(i + EMBED_BATCH_SIZE, end));
            const vectors = await embeddings.embedDocuments(batch.map(chunk => chunk.content));

            if (vectors.length !== batch.length) 
                throw new Error("Incomplete embedding batch");

            batch.forEach((chunk, index) => points.push({
                id: randomUUID(),
                vector: vectors[index],
                payload: {
                    content: chunk.content,
                    metadata: { ...chunk.meta, propertyId: uploadProperty, type, knowledgeId, crawlId }
                }
            }));
            
            await setImmediate();
        }
        await client.upsert(collectionName, { points, wait: true });
        onProgress(end, docs.length);
    }

    if (staged) {
        await client.setPayload(collectionName, {
            wait: true, key: "metadata", payload: { propertyId }, filter: { must: [...must, current] }
        });
        const { count } = await client.count(collectionName, {
            exact: true,
            filter: { must: [{ key: "metadata.propertyId", match: { value: propertyId } }, current] }
        });
        if (count !== docs.length) {
            throw new Error(`Qdrant published ${count} of ${docs.length} chunks`);
        }
    }
    if (type !== "website") return;

    // Only remove older versions of this source after the new points are stored.
    await client.delete(collectionName, {
        wait: true,
        filter: { must, must_not: [current] }
    });
}

module.exports = { ensureCrawlIndexes, indexChunks, sourceConditions };
