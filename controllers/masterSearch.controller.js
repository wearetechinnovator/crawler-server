const ownedProperty = require("../utils/ownedProperty");
const masterSearchModel = require('../models/masterSearch.model');
const ApiError = require("../utils/ApiError");
const checkWidgetApiKey = require("../utils/checkWidgetApiKey");
const { HuggingFaceTransformersEmbeddings } = require("@langchain/community/embeddings/huggingface_transformers");
const { QdrantVectorStore } = require("@langchain/qdrant");
const Qdrantclient = require("../db/qdrant");
const userModel = require("../models/user.model");
const { ChatGroq } = require("@langchain/groq");

function normalizeClassName(value) {
    if (value == null) return value;
    if (typeof value !== "string" || (value.trim() && !/^\.?[^.#\s]+$/.test(value.trim()))) {
        throw new ApiError(400, "Enter one class name per field, such as search-button.");
    }
    return value.trim().replace(/^\./, "");
}

class MasterSearchController {
    static async add(req, res) {
        const { property_id, is_master_search_enable } = req.body;
        const data = req.data; // from auth middleware 

        if (!property_id || is_master_search_enable === undefined || is_master_search_enable === null) {
            throw new ApiError(400, 'required fields are empty!');
        }

        // Check property exist or not;
        await ownedProperty(property_id, data.id);

        // Check already exist or not base on this, update or create new record;
        const isSearchConfig = await masterSearchModel.findOne({ property_id });
        let isModify;

        if (isSearchConfig) {
            isModify = await masterSearchModel.updateOne({ property_id }, {
                $set: {
                    is_master_search_enable
                }
            })
        } else {
            isModify = await masterSearchModel.create({
                property_id,
                is_master_search_enable
            })
        }

        if (isSearchConfig && isModify.modifiedCount === 0) {
            throw new ApiError(500, "Search configuration not update, something went wrong!")
        }

        if (!isSearchConfig && !isModify) {
            throw new ApiError(500, "Search configuration not update, something went wrong!")
        }

        return res.status(200).json({ msg: "Master serach enabled successfully" });
    }

    static async update(req, res) {
        const {
            property_id, trigger_class, default_search_field_class, is_floating_searach,
            window_type, suggest_questions
        } = req.body;
        const data = req.data; // from auth middleware 

        if (!property_id) {
            throw new ApiError(400, 'required fields are empty!');
        }

        if (suggest_questions !== undefined && (!Array.isArray(suggest_questions) ||
            suggest_questions.some(q => typeof q !== "string"))) {
            throw new ApiError(400, "suggest_questions must be an array of strings");
        }

        // Check property exist or not;
        await ownedProperty(property_id, data.id);

        // Update configuration;
        const updateConfig = await masterSearchModel.updateOne({ property_id }, {
            $set: {
                trigger_class: normalizeClassName(trigger_class),
                default_search_field_class: normalizeClassName(default_search_field_class),
                is_floating_searach,
                window_type,
                suggest_questions: suggest_questions?.map(q => q.trim()).filter(Boolean)
            }
        })

        if (updateConfig.matchedCount === 0) {
            throw new ApiError(404, "Search configuration not found.")
        }

        return res.status(200).json({ msg: "Search configuration save successfully" });
    }

    static async getConfig(req, res) {
        const { property_id } = req.params;
        const data = req.data; // from auth middleware 

        // Check property exist or not;
        await ownedProperty(property_id, data.id);

        // Get data
        const configData = await masterSearchModel.findOne({ property_id });

        if (!configData) {
            return res.status(404).json({ data: {}, msg: "Configuration not found!" })
        }

        return res.status(200).json({ data: configData })
    }

    static async getConfigForWidget(req, res) {
        const { apiKey } = req.params;

        if (!apiKey) throw new ApiError(401, "Invalid API key");

        const property = await checkWidgetApiKey(apiKey);

        // Get data
        const configData = await masterSearchModel.findOne({ property_id: property._id }).select("-user_id");

        if (!configData) {
            return res.status(404).json({ data: {}, msg: "Configuration not found!" })
        }

        return res.status(200).json({ data: configData })

    }

    static async handleWidgetSearch(req, res) {
        const { apiKey, query } = req.body;

        if (!apiKey) throw new ApiError(401, "Invalid API key");

        const groqKey = process.env.GROQ_API_KEY;
        const property = await checkWidgetApiKey(apiKey);
        const userData = await userModel.findOne({ _id: property.user_id });
        const notfoundText = "Our website doesn't seem to cover that topic yet. Feel free to contact us directly — we'd love to help."

        const embeddings = new HuggingFaceTransformersEmbeddings({
            model: "Xenova/all-MiniLM-L6-v2",
            pretrainedOptions: { dtype: "fp32" }
        });

        const vectorStore = await QdrantVectorStore.fromExistingCollection(
            embeddings,
            { client: Qdrantclient, collectionName: property.vector_collection_name || userData.vector_collection_name }
        );


        const results = await vectorStore.similaritySearch(query, 100, {
            must: [
                {
                    key: "metadata.propertyId",
                    match: { value: property._id.toString() }
                }
            ]
        });

        const resultsForSummery = await vectorStore.similaritySearch(query, 10, {
            must: [
                {
                    key: "metadata.propertyId",
                    match: { value: property._id.toString() }
                }
            ]
        });

        const context = resultsForSummery.map((doc) => doc.pageContent).join("\n\n");

        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: groqKey,
        });

        const response = await llm.invoke([
            {
                role: "system",
                content: `
                    Generate a brief, accurate, and relevant summary based on the user's query.

                    Rules:
                    - Use only the information provided in the context.
                    - Do not use external knowledge or make assumptions.
                    - Focus on information relevant to the user's query.
                    - Keep the summary concise, within 2–3 sentences.
                    - Avoid repetition and unnecessary details.
                    - Do not mention the context or source of information.
                    - Do not include introductory phrases such as "Based on the context".
                    - If no relevant information is available, respond with "${notfoundText}"
                    - Return only the summary, without headings or explanations.

                    Context:
                    ${context}
                `
            },
            {
                role: "user",
                content: query
            }
        ]);


        const data = results.reduce((acc, v, _) => {
            let obj = {};
            obj.id = v.id
            obj.content = v.pageContent;
            obj.title = v.metadata.title;
            obj.url = v.metadata.url;

            acc.push(obj);
            return acc;
        }, [])

        return res.status(200).json({ 
            data: response.content.trim() === notfoundText.trim() ? [] : data,
            summery: response.content
        });

    }
}

module.exports = MasterSearchController;
