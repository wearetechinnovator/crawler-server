const { isObjectIdOrHexString } = require("mongoose");
const { deleteFile } = require("../utils/fileio");
const ownedProperty = require("../utils/ownedProperty");
const userModel = require("../models/user.model");
const propertyModel = require("../models/property.model");
const conversationModel = require("../models/conversation.model");
const knowledgeSourceModel = require("../models/knowledgeSource.model");
const ApiError = require("../utils/ApiError");
const { QdrantVectorStore } = require("@langchain/qdrant");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const Qdrantclient = require("../db/qdrant");
const { ChatGroq } = require("@langchain/groq");
const { createAgent } = require("langchain");
const { generateTools } = require("../tools/generateTools");
const { saveExchange } = require("../service/liveChat");
const { getIO } = require("../socket/socket");
const { addJob } = require("../queues/crawl.queue");
const { isValidPageLimit } = require("../utils/crawlPageLimit");
const { saveFile } = require("../utils/saveFile");
const generatePrompt = require("../utils/generatePrompt");


const toPublicHookForm = (hook) => hook ? ({
    _id: String(hook._id),
    payload: hook.payload,
    form_flow: hook.form_flow
}) : null;


function parseHistory(history) {
    try {
        const items = Array.isArray(history) ? history : JSON.parse(history || "[]");
        if (!Array.isArray(items)) throw new Error();
        return items.filter(item => item && typeof item === "object" && item.type !== "form");
    } catch {
        throw new ApiError(400, "Invalid chat history");
    }
}

class WebServiceController {
    static async crawlStatus(req, res) {
        const { propertyId } = req.query;
        const { sourceId } = req.params;

        await ownedProperty(propertyId, req.data.id);

        if (!isObjectIdOrHexString(sourceId))
            throw new ApiError(400, "Invalid source ID");

        const source = await knowledgeSourceModel.findOne({
            _id: sourceId, property_id: propertyId
        }).select("is_crawled name");

        if (!source)
            throw new ApiError(404, "Knowledge source not found");

        return res.status(200).json({ data: source });
    }

    static async crawl(req, res) {
        const { propertyId, type = "website", sourceId, manualContent } = req.body;
        const userId = req.data.id;

        const property = await ownedProperty(propertyId, userId, { vector_collection_name: 1 });

        const user = await userModel.findById(userId);
        if (!user)
            throw new ApiError(404, "User not found");

        const job = {
            userId, propertyId, type,
            vectorCollectionName: property.vector_collection_name || user.vector_collection_name
        };

        let source;

        if (type === "website") {
            if (!isObjectIdOrHexString(sourceId)) throw new ApiError(400, "Invalid source ID");

            const filter = { _id: sourceId, property_id: propertyId, type };
            const website = await knowledgeSourceModel.findOne(filter);

            if (!website)
                throw new ApiError(404, "Website not found");

            if (!website.is_verified)
                throw new ApiError(401, "Website is unverified");

            if (!isValidPageLimit(website.max_page))
                throw new ApiError(400, "Invalid saved page limit. Max pages must be a whole number of at least 1.");

            source = await knowledgeSourceModel.findOneAndUpdate(
                { ...filter, is_verified: true, is_crawled: { $ne: "crawling" } },
                { $set: { is_crawled: "crawling" } },
                { returnDocument: "after" }
            );

            if (!source)
                throw new ApiError(409, "Website crawl already in progress");

            job.url = source.name;
            job.maxPages = website.max_page;
        } else if (["pdf", "txt", "manual", "excel"].includes(type)) {
            const formats = { excel: ["xlsx", "csv", "xls"], pdf: ["pdf"], txt: ["txt"] };
            let { base64FileData, fileName } = req.body;

            if (type === "manual") {
                if (typeof manualContent !== "string" || !manualContent.trim()) {
                    throw new ApiError(400, "Text is required");
                }

                base64FileData = "data:text/plain;base64," + Buffer.from(manualContent).toString("base64");
                fileName = fileName || "Manual text";
            }

            if (typeof fileName !== "string" || !fileName.trim()) {
                throw new ApiError(400, "File name is required");
            }

            const file = await saveFile(base64FileData, type, formats[type], fileName);

            if (!file.success)
                throw new ApiError(422, file.err);

            job.filePath = file.file;

            try {
                source = await knowledgeSourceModel.create({
                    property_id: propertyId,
                    type, name: fileName, is_crawled: "crawling"
                });
            } catch (error) {
                await deleteFile(job.filePath);
                throw error;
            }
        } else {
            throw new ApiError(400, "Unsupported knowledge source");
        }

        try {
            await addJob({ ...job, knowledgeId: String(source._id) });
        } catch {
            if (job.filePath) await deleteFile(job.filePath);

            await knowledgeSourceModel.updateOne(
                { _id: source._id, is_crawled: "crawling" }, { $set: { is_crawled: "failed" } }
            );

            throw new ApiError(503, "Could not schedule the crawl. Please try again.");
        }

        return res.status(200).json({ message: "Crawling has started.", data: source });
    }

    static async query(req, res) {
        const { query, history, propertyId, chatId } = req.body;
        const data = req.data; // from auth middleware

        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

        let groqKey = process.env.GROQ_API_KEY;

        if (typeof query !== "string" || !query.trim()) {
            throw new ApiError(400, "Query is required.");
        }

        if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 128) {
            throw new ApiError(400, "A valid chat ID is required.");
        }

        const property = await ownedProperty(propertyId, data.id, { vector_collection_name: 1 });
        const userData = await userModel.findOne({ _id: data.id });

        // Remove form data(because of ai not guess the previous form data) also history save
        const historyWithoutForm = parseHistory(history);

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            pretrainedOptions: { dtype: "fp32" }
        });

        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            { client: Qdrantclient, collectionName: property.vector_collection_name || userData.vector_collection_name }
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

        try {
            // Get Dynamic Tools
            const handoff = {};
            const toolsArr = await generateTools({ propertyId, handoff });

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
                            ${JSON.stringify(historyWithoutForm)}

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

            const hookData = handoff.hook;
            const { botReply, liveChat } = await saveExchange(getIO(), {
                propertyId, chatId, query, botReply: finalMessage.content, ip,
                requestAgent: handoff.requested && !hookData
            });

            const contactInfo = handoff?.contactInfo;

            return res.status(200).json({
                msg: "Query executed successfully",
                data: botReply,
                hook: toPublicHookForm(hookData),
                type: hookData ? "form" : "msg",
                handoff: liveChat,
                chat_with: liveChat ? "agent" : "bot",
                contactInfo
            });

        } catch (err) {
            console.log(err);
            if (err?.status === 400) {
                return res.status(200).json({
                    msg: "Query executed successfully",
                    data: "I'm sorry, but I couldn't find the requested information in the currently available data. The information provided does not contain enough relevant details to give you an accurate and reliable answer. Please provide additional information or update the available data, and I'll be happy to assist you further.",
                    hook: null,
                    type: "msg"
                });
            }

            if (err?.status === 429) {
                return res.status(429).json({ err: "Rate Limit Exceeded, Please wait some time" })
            }
        }
    }

    // For public widget (chatbot)
    static async queryBot(req, res) {
        const { query, history, apiKey, chatId } = req.body;

        if (typeof apiKey !== "string" || !apiKey.trim()) throw new ApiError(400, "Invalid API key");

        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
        let groqKey = process.env.GROQ_API_KEY

        if (typeof query !== "string" || !query.trim()) {
            throw new ApiError(400, "Query is required");
        }

        if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 128) {
            throw new ApiError(400, "A valid chat ID is required.");
        }

        const property = await propertyModel.findOne({
            public_key: apiKey,
            is_del: false,
        }).select("+vector_collection_name");

        if (!property) {
            throw new ApiError(400, "Invalid property requested!");
        }

        const propertyId = property._id;

        // Get user data
        const userData = await userModel.findOne({ _id: property.user_id });

        // Remove form data(because of ai not guess the previous form data) also history save
        const historyWithoutForm = parseHistory(history);


        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            pretrainedOptions: { dtype: "fp32" }
        });


        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            { client: Qdrantclient, collectionName: property.vector_collection_name || userData.vector_collection_name }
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

        try {
            // Get Dynamic Tools
            const handoff = {};
            const toolsArr = await generateTools({ propertyId, handoff });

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
                            ${JSON.stringify(historyWithoutForm)}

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

            const hookData = handoff.hook;
            const { botReply, liveChat } = await saveExchange(getIO(), {
                propertyId, chatId, query, botReply: finalMessage.content, ip,
                requestAgent: handoff.requested && !hookData
            });

            const contactInfo = handoff?.contactInfo;

            return res.status(200).json({
                msg: "Query executed successfully",
                data: botReply,
                hook: toPublicHookForm(hookData),
                type: hookData ? "form" : "msg",
                handoff: liveChat,
                chat_with: liveChat ? "agent" : "bot",
                contactInfo
            });

        } catch (err) {
            console.log(err);
            if (err?.status === 429) {
                return res.status(429).json({ err: "Rate Limit Exceeded, Please wait some time" })
            }

            else if (err?.status === 400) {
                return res.status(200).json({
                    msg: "Query executed successfully",
                    data: "I'm sorry, but I couldn't find the requested information in the currently available data. The information provided does not contain enough relevant details to give you an accurate and reliable answer. Please provide additional information or update the available data, and I'll be happy to assist you further.",
                    hook: null,
                    type: "msg"
                });
            }
            throw err;
        }
    }

    static async queryPublicApi(req, res) {
        const { query, history, apiKey, chatId } = req.body;

        if (typeof apiKey !== "string" || !apiKey.trim()) throw new ApiError(400, "Invalid API key");

        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
        let groqKey = process.env.GROQ_API_KEY

        if (typeof query !== "string" || !query.trim()) {
            throw new ApiError(400, "Query is required");
        }

        if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 128) {
            throw new ApiError(400, "A valid chat ID is required.");
        }

        const property = await propertyModel.findOne({
            public_key: apiKey,
            is_del: false,
        }).select("+vector_collection_name");

        if (!property) {
            throw new ApiError(400, "Invalid property requested!");
        }

        const propertyId = property._id;

        // Get user data
        const userData = await userModel.findOne({ _id: property.user_id });

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            pretrainedOptions: { dtype: "fp32" }
        });


        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            {
                client: Qdrantclient,
                collectionName: property.vector_collection_name || userData.vector_collection_name
            }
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

        try {
            const llm = new ChatGroq({
                model: "openai/gpt-oss-20b",
                apiKey: groqKey,
            });

            const systemPrompt = await generatePrompt(propertyId);

            const response = await llm.invoke({
                messages: [
                    {
                        role: "system",
                        content: ` ${systemPrompt}

                            Previous Chat History:
                            ${JSON.stringify(history)}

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

            const { botReply } = await saveExchange(getIO(), {
                propertyId, chatId, query, botReply: finalMessage.content, ip,
            });

            return res.status(200).json({
                data: {
                    query,
                    message: botReply,
                }
            });

        } catch (err) {
            console.log(err);
            if (err?.status === 429) {
                return res.status(429).json({ err: "Rate Limit Exceeded, Please wait some time" })
            }

            else if (err?.status === 400) {
                return res.status(200).json({
                    msg: "Query executed successfully",
                    data: "I'm sorry, but I couldn't find the requested information in the currently available data. The information provided does not contain enough relevant details to give you an accurate and reliable answer. Please provide additional information or update the available data, and I'll be happy to assist you further.",
                    hook: null,
                    type: "msg"
                });
            }
            throw err;
        }
    }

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

        await ownedProperty(propertyId, data.id);
        const conversationFilter = {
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
            .sort({ _id: -1 })
            .populate("property_id");

        return res.status(200).json({
            data: conversationData,
            total: totalData,
            page: currentPage,
            limit: Number(limit),
            totalPages
        })
    }
}


module.exports = WebServiceController;
