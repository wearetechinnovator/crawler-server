const { Worker } = require("bullmq");
const redis = require("../db/redis"); // Redis Connection;
const Qdrantclient = require("../db/qdrant");
const { QdrantClient } = require("@qdrant/js-client-rest");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Crawler = require("../service/Crawler.service");
const propertyModel = require("../models/property.model");
const { getIO } = require("../socket/socket");




const worker = new Worker("crawler", async (job) => {
    const data = job.data;
    const io = getIO();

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


        /*Convert chunks to documents*/
        const docs = chunks.map((chunk) => ({
            pageContent: chunk.content,
            metadata: {
                ...chunk.meta,
                propertyId: data.propertyId.toString()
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
        const vectorStore = await QdrantVectorStore.fromDocuments(
            docs,
            embeddings,
            {
                client: Qdrantclient,
                collectionName: data.vectorCollectionName
            }
        );


        // Change website crawl status;
        await propertyModel.updateOne({ website_url: data.url }, {
            $set: {
                is_crawled: 'crawled',
                total_endpoints: count
            }
        });

        io.to(`property:${data.propertyId}`).emit("crawl_complete", { status: true, id: data.propertyId });
    } catch (err) {
        await propertyModel.updateOne({ website_url: data.url }, {
            $set: {
                is_crawled: 'failed'
            }
        });

        io.to(`property:${data.propertyId}`).emit("crawl_complete", { status: false, id: data.propertyId });

        throw err;
    }

}, { connection: redis })



worker.on('completed', job => {
    console.log(`${job.id} has completed!`);
});

worker.on('failed', (job, err) => {
    console.log(`${job.id} has failed with ${err.message}`);
});