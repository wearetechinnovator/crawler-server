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




const worker = new Worker("crawler", async (job) => {
    const data = job.data;
    const io = getIO();
    let success = false;
    let totalCount = null;

    try {
        // Crawl the website
        const crawler = new Crawler({
            startUrl: data.url,
            maxPages: data.maxPages || 100,
            concurrency: 5,
            chunkSize: 1500,
            chunkOverlap: 300,
            propertyId: data.propertyId
        });

        const { chunks, count } = await crawler.start();
        totalCount = count;

        /*Convert chunks to documents*/
        const docs = chunks.map((chunk) => ({
            pageContent: chunk.content,
            metadata: {
                ...chunk.meta,
                propertyId: data.propertyId.toString(),
            }
        }));

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        // Delete Previous Record;
        await Qdrantclient.delete(
            data.vectorCollectionName,
            {
                filter: {
                    must: [
                        {
                            key: "metadata.propertyId",
                            match: {
                                value: data.propertyId
                            }
                        }
                    ]
                }
            }
        );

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
                count: totalCount
            }
        })

        io.to(`property:${data.propertyId}`).emit("crawl_complete", {
            status: success, id: data.propertyId
        });
    }

}, { connection: redis })



worker.on('completed', job => {
    console.log(`${job.id} has completed!`);
});

worker.on('failed', (job, err) => {
    console.log(`${job.id} has failed with ${err.message}`);
});