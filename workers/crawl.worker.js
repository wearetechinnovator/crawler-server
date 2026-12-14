const { Worker } = require("bullmq");
const redis = require("../db/redis"); // Redis Connection;
const Qdrantclient = require("../db/qdrant");
const { randomUUID } = require("node:crypto");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Crawler = require("../service/Crawler.service");
const { getIO } = require("../socket/socket");
const recordCrawl = require("../events/crawlLog.listner");
const { extractPdf } = require("../utils/extractPdf");
const { extractExcel, rowsToBatchedDocuments } = require("../utils/extractExcel");
const { readFile, deleteFile } = require('../utils/fileio');
const { RecursiveCharacterTextSplitter } = require("@langchain/textsplitters");




const worker = new Worker("crawler", async (job) => {
    const splitter = new RecursiveCharacterTextSplitter({
        chunkSize: 1000,
        chunkOverlap: 200,
    });

    const data = job.data;
    const io = getIO();
    let success = false;
    let totalCount = null;
    let finalChunks = [];
    let crawledUrl = [];

    try {
        if (data.type === "website") {
            // Crawl the website
            const crawler = new Crawler({
                startUrl: data.url,
                maxPages: data.maxPages || 100,
                concurrency: 5,
                chunkSize: 1500,
                chunkOverlap: 300,
                propertyId: data.propertyId,
                sourceId: data.knowledgeId
            });

            const { chunks, count, urls } = await crawler.start();

            finalChunks = chunks;
            totalCount = count;
            crawledUrl = urls;
        }
        else if (data.type === "pdf") {
            const pdfText = await extractPdf(data.filePath);

            const chunks = await splitter.createDocuments([pdfText]);

            finalChunks = chunks.map(chunk => ({
                content: chunk.pageContent,
                meta: {}
            }));
        }
        else if (data.type === "excel" || data.type === "csv") {
            const allData = await extractExcel(data.filePath);

            const documents = rowsToBatchedDocuments(allData);

            finalChunks = documents.map(doc => ({
                content: doc.pageContent,
                meta: doc.metadata
            }));
        }
        else if (data.type === "txt" || data.type === "manual") {
            const textData = await readFile(data.filePath);

            const chunks = await splitter.createDocuments([textData]);

            finalChunks = chunks.map(chunk => ({
                content: chunk.pageContent,
                meta: {}
            }));
        }

        /*Convert chunks to documents*/
        const crawlId = randomUUID();
        const docs = finalChunks.filter(chunk => chunk.content?.trim()).map((chunk) => ({
            pageContent: chunk.content,
            metadata: {
                ...chunk.meta,
                propertyId: data.propertyId.toString(),
                type: data.type,
                knowledgeId: String(data.knowledgeId),
                crawlId
            }
        }));

        if (!docs.length) throw new Error("No content was extracted");
        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        // Keep the previous crawl available until the replacement is indexed.
        await QdrantVectorStore.fromDocuments(docs, embeddings, {
            client: Qdrantclient,
            collectionName: data.vectorCollectionName
        });

        if (data.type === "website") {
            await Qdrantclient.delete(data.vectorCollectionName, {
                filter: {
                    must: [
                        { key: "metadata.propertyId", match: { value: String(data.propertyId) } },
                        { key: "metadata.type", match: { value: "website" } },
                        { key: "metadata.knowledgeId", match: { value: String(data.knowledgeId) } }
                    ],
                    must_not: [{ key: "metadata.crawlId", match: { value: crawlId } }]
                }
            });
        }

        success = true;
    } finally {
        try {
            await recordCrawl(success, { ...data, count: totalCount, crawledUrl });
            io.to(`property:${data.propertyId}`).emit("crawl_complete", {
                status: success, id: data.knowledgeId
            });
        } finally {
            if (data.filePath) await deleteFile(data.filePath);
        }

    }

}, { connection: redis })



worker.on('completed', job => {
    console.log(`${job.id} has completed!`);
});

worker.on('failed', (job, err) => {
    console.log(`${job?.id} has failed with ${err.message}`);
});