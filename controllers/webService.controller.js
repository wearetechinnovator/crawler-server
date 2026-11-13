const axios = require("axios");
const userModel = require("../models/user.model");
const webhookModel = require("../models/webhook.model");
const propertyModel = require("../models/property.model");
const conversationModel = require("../models/conversation.model");
const knowledgeSourceModel = require("../models/knowledgeSource.model");
const Crawler = require("../service/Crawler.service");
const ApiError = require("../utils/ApiError");
const path = require("path");
const { verifyWebsite } = require("../utils/verifyWebsite");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Qdrantclient = require("../db/qdrant");
const { ChatGroq } = require("@langchain/groq");
const { QdrantClient } = require("@qdrant/js-client-rest");
const { propertyVerification } = require("../service/websiteVerification");
const { createAgent } = require("langchain");
const { tool } = require("@langchain/core/tools");
const { z } = require('zod');
const { createFolderTool } = require("../tools/createFolder");
const { generateTools } = require("../tools/generateTools");
const { tempCache } = require("../db/tempCache");
const eventEmitter = require('../events/event');
const { addJob } = require("../queues/crawl.queue");
const { saveFile } = require("../utils/saveFile");
const Constant = require("../utils/Constant");
const generatePrompt = require("../utils/generatePrompt");
const { getGroqKey, updateGroqKey } = require("../utils/getQroqKey");
const {getSpeach, getSpeach2, getSpeach3, getSpeach4} = require("../service/textToSpeach");


const toPublicHookForm = (hook) => hook ? ({
    _id: String(hook._id),
    payload: hook.payload,
    form_flow: hook.form_flow
}) : null;


class WebServiceController {
    //#region ===Crawl Code===
    static async crawl(req, res) {
        let {
            propertyId, maxPages,
            type = "website", // type: website | pdf | txt | manual
            base64FileData, fileName,
            manualContent,
            reCrawl,
            sourceId // if type is website crawl using sourceId
        } = req.body;
        const data = req.data; // from auth middleware;

        if (!propertyId) {
            throw new ApiError(400, "URL is required");
        }


        // Property Verification Service Call; 
        // ***** [UNCOMMENT IN PRODUCTION] *****🏁
        // const isVerify = await propertyVerification({ propertyId: propertyId });

        // if (isVerify.verify === false) {
        //     throw new ApiError(401, isVerify.msg);
        // }


        // Get user data;
        const userData = await userModel.findOne({ _id: data.id });

        // Get Property URL;
        const property = await propertyModel.findOne({ _id: propertyId })
        const knowledgeSource = await knowledgeSourceModel.findOne({
            user_id: data.id,
            _id: sourceId
        })

        // Check alredy crawling mean onprocess or not;
        if (knowledgeSource && knowledgeSource.is_crawled === "crawling") {
            throw new ApiError(
                409,
                "Website crawling is in progress. Please try again after completion."
            );
        }

        let jobData;

        if (type === "website") {
            // First check website is verified
            if (!knowledgeSource.is_verified) {
                await knowledgeSourceModel.updateOne({ _id: sourceId }, {
                    $set: {
                        is_verified: false
                    }
                })

                throw new ApiError(401, 'Website is unverified');
            }

            const url = knowledgeSource.name;

            jobData = {
                url: url,
                maxPages: maxPages,
                userId: data.id,
                propertyId: propertyId,
                vectorCollectionName: userData.vector_collection_name,
                type
            }
        }

        else if (["pdf", "txt", "manual", "excel"].includes(type)) {
            const allowFormat = {
                excel: ["xlsx", "csv", "xls"],
                pdf: ['pdf'],
                txt: ['txt']
            };

            if (type === "manual") {
                const base64 = Buffer.from(manualContent, "utf8").toString("base64");
                base64FileData = `data:text/plain;base64,${base64}`;
            }

            const file = await saveFile(base64FileData, type, allowFormat[type], fileName);
            if (!file.success) {
                throw new ApiError(422, file.err);
            }

            jobData = {
                filePath: file.file,
                userId: data.id,
                propertyId: propertyId,
                vectorCollectionName: userData.vector_collection_name,
                type,
            }
        }


        let insertKnowledgeSource = null;

        if (type !== "website") {
            insertKnowledgeSource = await knowledgeSourceModel.create({
                user_id: data.id,
                property_id: propertyId,
                type: type,
                name: fileName,
                is_crawled: "crawling"
            })
        } else {
            await knowledgeSourceModel.updateOne({ _id: sourceId }, {
                $set: {
                    is_crawled: 'crawling'
                }
            });
        }

        // Add Crawl data in queue;
        await addJob({
            ...jobData,
            knowledgeId: type === 'website' ? sourceId : insertKnowledgeSource?._id
        });

        return res.status(200).json({
            message: "Crawling has started and is currently in progress.",
            data: insertKnowledgeSource // new created knowledge source data;
        });

    }

    //#region ===Query Code===
    static async query(req, res) {
        const { query, history, propertyId, chatId, speak = false } = req.body;
        const data = req.data; // from auth middleware

        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

        // let groqKey = await getGroqKey();
        let groqKey = process.env.GROQ_API_KEY

        if (!query) {
            throw new ApiError(400, "Query is required.");
        }

        if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 128) {
            throw new ApiError(400, "A valid chat ID is required.");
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

        while (true) {
            try {
                // Get Dynamic Tools
                const toolsArr = await generateTools({ propertyId: propertyId, req, res });

                const llm = new ChatGroq({
                    model: "openai/gpt-oss-20b",
                    apiKey: groqKey,
                });

                const agent = createAgent({
                    model: llm,
                    tools: [...toolsArr]
                })

                const systemPrompt = await generatePrompt(propertyId);

                const response = await agent.invoke({
                    messages: [
                        {
                            role: "system",
                            content: ` ${systemPrompt}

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

                // Save Conversation
                eventEmitter.emit("save-conversation", {
                    userId: data.id,
                    propertyId,
                    query,
                    botReply,
                    ip_address: ip,
                    chat_id: chatId
                })

                tempCache.delete(propertyId); // Clear cache;

                let speach = null;

                // if(speak){
                //     speach = await getSpeach3(botReply);
                // }

                return res.status(200).json({
                    msg: "Query executed successfully",
                    data: botReply,
                    hook: toPublicHookForm(hookData),
                    type: hookData ? "form" : "msg",
                    speach: speach?.toString("base64") || null
                });

            } catch (err) {
                console.log(err);
                if (err?.status === 429) {
                    // await updateGroqKey(groqKey);
                    // groqKey = await getGroqKey();

                    // continue;
                }

                else if (err?.status === 400) {
                    return res.status(200).json({
                        msg: "Query executed successfully",
                        data: "I'm sorry, but I couldn't find the requested information in the currently available data. The information provided does not contain enough relevant details to give you an accurate and reliable answer. Please provide additional information or update the available data, and I'll be happy to assist you further.",
                        hook: null,
                        type: "msg"
                    });
                }

                break;
            }
        }

    }

    //#region ==Bot Query Code==
    static async queryBot(req, res) {
        const { query, history, apiKey, chatId } = req.body;
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
        // let groqKey = await getGroqKey();
        let groqKey = process.env.GROQ_API_KEY

        if (!query) {
            throw new ApiError(400, "Query is required");
        }

        if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 128) {
            throw new ApiError(400, "A valid chat ID is required.");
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
        const historyWithoutForm = JSON.parse(history).filter((h) => h.type !== 'form') || [];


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

        while (true) {
            try {
                // Get Dynamic Tools
                const toolsArr = await generateTools({ propertyId: propertyId, req, res });

                const llm = new ChatGroq({
                    model: "openai/gpt-oss-20b",
                    apiKey: groqKey,
                });

                const agent = createAgent({
                    model: llm,
                    tools: [...toolsArr]
                })

                const systemPrompt = await generatePrompt(propertyId);

                const response = await agent.invoke({
                    messages: [
                        {
                            role: "system",
                            content: ` ${systemPrompt}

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
                    userId: userData._id,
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
                    hook: toPublicHookForm(hookData),
                    type: hookData ? "form" : "msg"
                });

            } catch (err) {
                console.log(err);
                if (err?.status === 429) {
                    // await updateGroqKey(groqKey);
                    // groqKey = await getGroqKey();

                    // continue;
                    return res.status(429).json({err: "Rate Limit Exceeded, Please wait some time"})
                }

                else if (err?.status === 400) {
                    return res.status(200).json({
                        msg: "Query executed successfully",
                        data: "I'm sorry, but I couldn't find the requested information in the currently available data. The information provided does not contain enough relevant details to give you an accurate and reliable answer. Please provide additional information or update the available data, and I'll be happy to assist you further.",
                        hook: null,
                        type: "msg"
                    });
                }

                break;
            }
        }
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

        const conversationFilter = {
            user_id: data.id,
            property_id: propertyId,
            chat_id: { $ne: "chat_bot" }
        };

        const totalData = await conversationModel.countDocuments(conversationFilter);

        const totalPages = Math.ceil(totalData / Number(limit)) || 1;

        const currentPage = Math.min(Number(page), totalPages);
        const skip = (currentPage - 1) * Number(limit);



        const conversationData = await conversationModel.find(conversationFilter)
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
