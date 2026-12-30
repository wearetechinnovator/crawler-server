const { Queue, Worker } = require("bullmq");
const redis = require("../db/redis"); // Redis Connection;
const Qdrantclient = require("../db/qdrant");
const { indexChunks } = require("../service/crawlIndex");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Crawler = require("../service/Crawler.service");
const { getIO } = require("../socket/socket");
const recordCrawl = require("../events/crawlLog.listner");
const { recoverStalledCrawl } = require("../service/stalledCrawl");
const { extractPdf } = require("../utils/extractPdf");
const { extractExcel, rowsToBatchedDocuments } = require("../utils/extractExcel");
const { readFile, deleteFile } = require('../utils/fileio');
const { RecursiveCharacterTextSplitter } = require("@langchain/textsplitters");

// Reuse the same model across jobs instead of allocating another ONNX session.
const embeddings = new HuggingFaceTransformersEmbeddings({
    model: "Xenova/all-MiniLM-L6-v2",
    pretrainedOptions: {
        dtype: "fp32",
        session_options: { intraOpNumThreads: 2, enableCpuMemArena: false }
    }
});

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
                maxPages: data.maxPages,
                concurrency: 5,
                chunkSize: 1500,
                chunkOverlap: 300,
                crawlRoom: data.propertyId + ":" + data.userId,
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

        await indexChunks(Qdrantclient, data, finalChunks, embeddings, (uploaded, total) => {
            const rss = Math.round(process.memoryUsage().rss / 1024 / 1024);
            console.log(`[crawl ${job.id}] Qdrant uploaded ${uploaded}/${total} chunks, RSS ${rss} MiB`);
        });

        success = true;
    } finally {
        try {
            await recordCrawl(success, { ...data, count: totalCount, crawledUrl });
            
            io.to(`property:${data.propertyId}:${data.userId}`).emit("crawl_complete", {
                status: success, id: data.knowledgeId
            });
        } finally {
            if (data.filePath) await deleteFile(data.filePath);
        }
    }
}, { connection: redis });

// A killed worker cannot run its finally block. Reconcile terminal failures
// left by the previous process, including jobs that failed before this deploy.
worker.once("ready", async () => {
    const queue = new Queue("crawler", { connection: redis });
    try {
        for (const job of await queue.getFailed(0, 99)) {
            await recoverStalledCrawl(job, getIO());
        }
    } catch (err) {
        console.error("Could not reconcile stalled crawls", err.message);
    } finally {
        await queue.close();
    }
});

worker.on("error", err => console.error("Crawler worker error", err.message));
worker.on("stalled", id => console.warn(`[crawl ${id}] worker lock lost`));

worker.on('completed', job => {
    console.log(`${job.id} has completed!`);
});

worker.on('failed', (job, err) => {
    console.error(`${job?.id} has failed with ${err.data?.status?.error || err.message}`);
    recoverStalledCrawl(job, getIO()).catch(error => console.error("Could not record stalled crawl", error.message));
});
