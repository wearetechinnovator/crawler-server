const { Worker } = require("bullmq");
const redis = require("../db/redis"); // Redis Connection;
const Qdrantclient = require("../db/qdrant");
const { QdrantClient } = require("@qdrant/js-client-rest");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Crawler = require("../service/Crawler.service");
const propertyModel = require("../models/property.model");
const { getIO } = require("../socket/socket");
const eventEmitter = require('../events/event');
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
                propertyId: data.propertyId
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
        const docs = finalChunks.map((chunk) => ({
            pageContent: chunk.content,
            metadata: {
                ...chunk.meta,
                propertyId: data.propertyId.toString(),
                type: data.type,
                knowledgeId: data.knowledgeId
            }
        }));

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        // Delete Previous Record;
        if (data.type === "website") {
            await Qdrantclient.delete(
                data.vectorCollectionName,
                {
                    filter: {
                        must: [
                            {
                                key: "metadata.knowledgeId",
                                match: {
                                    value: data.knowledgeId,
                                    type: 'website'
                                }
                            }
                        ]
                    }
                }
            );
        }


        /*Store into Qdrant*/
        await QdrantVectorStore.fromDocuments(
            docs,
            embeddings,
            {
                client: Qdrantclient,
                collectionName: data.vectorCollectionName
            }
        );

        success = true;
    } catch (err) {
        success = false;
        throw err;

    } finally {
        eventEmitter.emit("crawlStatus-log", {
            crawlStatus: success,
            data: {
                userId: data.userId,
                propertyId: data.propertyId,
                url: data.url,
                count: totalCount,
                type: data.type,
                knowledgeId: data.knowledgeId,
                crawledUrl
            }
        })

        io.to(`property:${data.propertyId}`).emit("crawl_complete", {
            status: success, id: data.knowledgeId
        });


        if (["pdf", "txt", "manual", "excel"].includes(data.type)) {
            await deleteFile(data.filePath)
        }

    }

}, { connection: redis })



worker.on('completed', job => {
    console.log(`${job.id} has completed!`);
});

worker.on('failed', (job, err) => {
    console.log(`${job.id} has failed with ${err.message}`);
});