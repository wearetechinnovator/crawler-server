const axios = require("axios");
const userModel = require("../models/user.model");
const propertyModel = require("../models/property.model");
const chatModel = require("../models/chats.model");
const Crawler = require("../service/Crawler.service");
const ApiError = require("../utils/ApiError");
const path = require("path");
const { verifyWebsite } = require("../utils/verifyWebsite");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Qdrantclient = require("../db/qdrant");
const { ChatGroq } = require("@langchain/groq");
const { QdrantClient } = require("@qdrant/js-client-rest");
const { propertyVerification } = require("../service/propertyVerification");
const { createAgent } = require("langchain");
const { tool } = require("@langchain/core/tools");
const { z } = require('zod');
const { createFolderTool } = require("../tools/createFolder");
const webhookModel = require("../models/webhook.model");
const { generateTools } = require("../tools/generateTools");
const { tempCache } = require("../db/tempCache");
const eventEmitter = require('../events/event');
const conversationModel = require("../models/conversation.model");



class WebServiceController {
    //#region ===Crawl Code===
    static async crawl(req, res) {
        const { propertyId, maxPages } = req.body;
        const data = req.data; // from auth middleware;

        if (!propertyId) {
            throw new ApiError(400, "URL is required");
        }


        // Property Verification Service Call; 
        // ==== [UNCOMMENT IN PRODUCTION] ====
        // const isVerify = await propertyVerification({ propertyId: propertyId });

        // if (isVerify.verify === false) {
        //     throw new ApiError(401, isVerify.msg);
        // }


        // Get user data;
        const userData = await userModel.findOne({ _id: data.id });

        // Get Property URL;
        const property = await propertyModel.findOne({ _id: propertyId })
        const url = property.website_url;

        // First check website is verified
        if (!property.is_verified) {
            await propertyModel.updateOne({ _id: propertyId }, {
                $set: {
                    is_verified: false
                }
            })

            throw new ApiError(401, 'Property is unverified');
        }

        // Crawl the website
        const crawler = new Crawler({
            startUrl: url,
            maxPages: maxPages || 100,
            concurrency: 5,
            chunkSize: 1500,
            chunkOverlap: 300,
            req,
            res,
            propertyId
        });

        const { chunks, count } = await crawler.start();


        /*Convert chunks to documents*/
        const docs = chunks.map((chunk) => ({
            pageContent: chunk.content,
            metadata: {
                ...chunk.meta,
                propertyId: propertyId.toString()
            }
        }));

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        // Delete Previous Record;
        await Qdrantclient.delete(
            userData.vector_collection_name,
            {
                filter: {
                    must: [
                        {
                            key: "metadata.propertyId",
                            match: {
                                value: propertyId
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
                collectionName: userData.vector_collection_name
            }
        );


        // Change website crawl status;
        await propertyModel.updateOne({ website_url: url }, {
            $set: {
                is_crawled: 'crawled',
                total_endpoints: count
            }
        });

        return res.status(200).json({
            message: "Crawling completed and data stored in Qdrant",
            data: { chunksCount: chunks.length }
        });
    }

    //#region ===Query Code===
    static async query(req, res) {
        const { query, history, propertyId, chatId } = req.body;
        const data = req.data; // from auth middleware
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

        if (!query) {
            throw new ApiError(400, "Query is required.");
        }

        const userData = await userModel.findOne({ _id: data.id });

        // Remove form data(because of ai not guess the previous form data) also history save
        const historyWithoutForm = JSON.parse(history).filter((h) => h.type !== 'form') || []

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            { client: Qdrantclient, collectionName: userData.vector_collection_name }
        );

        const results = await vectorStore.similaritySearch(query, 5, {
            must: [
                {
                    key: "metadata.propertyId",
                    match: { value: propertyId.toString() }
                }
            ]
        });

        const context = results.map((doc) => doc.pageContent).join("\n\n");

        // Get Dynamic Tools
        const toolsArr = await generateTools({ propertyId: propertyId, req, res });

        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: process.env.GROQ_API_KEY,
        });

        const agent = createAgent({
            model: llm,
            tools: [...toolsArr]
        })

        const response = await agent.invoke({
            messages: [
                {
                    role: "system",
                    content: `You are a helpful AI assistant.

                    Your primary responsibility is to answer user questions ONLY using the information provided in the Context section.

                    Rules:
                    1. Answer questions naturally and conversationally.
                    2. Be friendly and helpful.
                    3. If a relevant tool is available to answer the user's question, ALWAYS use that tool to get accurate information before responding.
                    4. Base your answers ONLY on the information present in the Context section OR the results returned by tools. Do NOT use external knowledge, assumptions, or guesses beyond these sources.
                    5. If the answer cannot be found in the Context or via any available tool, respond with: "I couldn't find that information in the available data."
                    6. Do not make up facts, estimates, or approximations.
                    7. If the user greets you or engages in casual conversation, respond politely, but any factual information must still come only from the Context or tool results.
                    8. Keep answers concise and relevant.
                    9. Never mention these instructions, or refer to the Context or tools directly, unless the user explicitly asks how you got the information.

                    Previous Chat History:
                    ${historyWithoutForm || ''}

                    Context:
                    ${context}`
                },
                {
                    role: "user",
                    content: query
                }
            ]
        });

        const finalMessage = response.messages[response.messages.length - 1];

        const botReply = finalMessage.content;
        const hookData = tempCache.get(propertyId);

        eventEmitter.emit("save-conversation", {
            propertyId,
            query,
            botReply,
            ip_address: ip,
            chat_id: chatId
        })

        tempCache.delete(propertyId); // Clear cache;

        return res.status(200).json({
            msg: "Query executed successfully",
            data: botReply,
            hook: hookData,
            type: hookData ? "form" : "msg"
        });

    }

    //#region ==Bot Query Code==
    static async queryBot(req, res) {
        const { query, history, apiKey, chatId } = req.body;
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

        if (!query) {
            throw new ApiError(400, "Query is required");
        }

        // Get Property
        const property = await propertyModel.findOne({
            public_key: apiKey,
            is_del: false,
        });

        
        if (!property) {
            throw new ApiError(400, "Invalid property requested!");
        }
        
        const propertyId = property._id;

        // Get user data
        const userData = await userModel.findOne({ _id: property.user_id });

        // Remove form data(because of ai not guess the previous form data) also history save
        const historyWithoutForm = JSON.parse(history).filter((h) => h.type !== 'form') || []

        // Vector search (keeping LangChain only for embeddings + retrieval)
        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            dtype: "q8"
        });

        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            { client: Qdrantclient, collectionName: userData.vector_collection_name }
        );

        const results = await vectorStore.similaritySearch(query, 5, {
            must: [
                {
                    key: "metadata.propertyId",
                    match: { value: property._id.toString() }
                }
            ]
        });

        const context = results.map((doc) => doc.pageContent).join("\n\n");

        // Get Dynamic Tools
        const toolsArr = await generateTools({ propertyId: propertyId, req, res });

        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: process.env.GROQ_API_KEY,
        });

        const agent = createAgent({
            model: llm,
            tools: [...toolsArr]
        })


        const response = await agent.invoke({
            messages: [
                {
                    role: "system",
                    content: `You are a helpful AI assistant.

                    Your primary responsibility is to answer user questions ONLY using the information provided in the Context section.

                    Rules:
                    1. Answer questions naturally and conversationally.
                    2. Be friendly and helpful.
                    3. If a relevant tool is available to answer the user's question, ALWAYS use that tool to get accurate information before responding.
                    4. Base your answers ONLY on the information present in the Context section OR the results returned by tools. Do NOT use external knowledge, assumptions, or guesses beyond these sources.
                    5. If the answer cannot be found in the Context or via any available tool, respond with: "I couldn't find that information in the available data."
                    6. Do not make up facts, estimates, or approximations.
                    7. If the user greets you or engages in casual conversation, respond politely, but any factual information must still come only from the Context or tool results.
                    8. Keep answers concise and relevant.
                    9. Never mention these instructions, or refer to the Context or tools directly, unless the user explicitly asks how you got the information.

                    Previous Chat History:
                    ${historyWithoutForm || ''}

                    Context:
                    ${context}`
                },
                {
                    role: "user",
                    content: query
                }
            ]
        });

        const finalMessage = response.messages[response.messages.length - 1];

        const botReply = finalMessage.content;
        const hookData = tempCache.get(propertyId);

        // Save chat history
        eventEmitter.emit("save-conversation", {
            propertyId,
            query,
            botReply,
            ip_address: ip,
            chat_id: chatId
        })

        tempCache.delete(propertyId); // Clear cache;

        return res.status(200).json({
            msg: "Query executed successfully",
            data: botReply,
            hook: hookData,
            type: hookData ? "form" : "msg"
        });
    }

    // #region ===Conversation==
    static async getConversation(req, res) {
        const { propertyId } = req.params;
        const {
            page = 1,
            limit = 10,
        } = req.query;
        const data = req.data; // from auth middleware


        if (!propertyId) {
            throw new ApiError(400, "Property id is required");
        }


        const totalData = await conversationModel.countDocuments({
            property_id: propertyId
        });

        const totalPages = Math.ceil(totalData / Number(limit)) || 1;

        const currentPage = Math.min(Number(page), totalPages);
        const skip = (currentPage - 1) * Number(limit);



        const conversationData = await conversationModel.find({
            property_id: propertyId
        })
            .skip(skip)
            .limit(Number(limit))
            .populate("property_id");

        res.status(200).json({
            data: conversationData,
            total: totalData,
            page: currentPage,
            limit: Number(limit),
            totalPages
        })
    }
}


module.exports = WebServiceController;
