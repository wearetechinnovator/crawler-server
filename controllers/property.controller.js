const ownedProperty = require("../utils/ownedProperty");
const userModel = require("../models/user.model");
const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");
const crypto = require('crypto');
const Constant = require("../utils/Constant");
const crawlLogModel = require("../models/crawlLog.model");
const { default: mongoose } = require("mongoose");
const propertySettingModel = require("../models/propertySetting.model")
const { ChatGroq } = require("@langchain/groq");



class PropertyController {
    static async addProperty(req, res) {
        const { 
            name, business_type, custom_type,
            property_phone, property_whatsapp, property_email
        } = req.body;
        const data = req.data; // from auth middleware;

        if (!business_type || !name) {
            throw new ApiError(400, "Business type and name are required");
        }

        // Check if the user has already added this property
        const existingProperty = await propertyModel.findOne({
            user_id: data.id,
            name: name,
            is_del: false
        });

        if (existingProperty) {
            throw new ApiError(409, "Property already added");
        }

        // Generate a secure key for the property
        const secure_key = crypto.randomBytes(24).toString('hex');

        // Generate public key for bot
        const public_key = crypto.randomBytes(20).toString('hex');

        const property = await propertyModel.create({
            user_id: data.id,
            name,
            business_type,
            secure_key,
            public_key,
            custom_type,
            property_phone, property_whatsapp, property_email
        });

        if (!property) {
            throw new ApiError(500, "Property creation failed");
        }

        // Create Default Property setting;
        await propertySettingModel.create({
            user_id: data.id,
            property_id: property._id,
            custom_system_prompt: Constant.DEFAULT_PROMPT
        })

        return res.status(201).json({
            msg: "Property added successfully",
            data: property
        });
    }

    static async getProperties(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id; // from url params

        const properties = await propertyModel.findOne({
            user_id: data.id, _id: id, is_del: false
        }, { secure_key: 0 });
        if (!properties) {
            throw new ApiError(404, "Properties not found");
        }

        return res.status(200).json({
            msg: "Properties fetched successfully",
            data: properties
        });
    }

    static async getAllProperties(req, res) {
        const data = req.data; // from auth middleware;

        const properties = await propertyModel.aggregate([
            {
                $match: {
                    user_id: new mongoose.Types.ObjectId(data.id),
                    is_del: false
                }
            },
            {
                $lookup: {
                    from: "crawl_logs",
                    let: {
                        propertyId: "$_id"
                    },
                    pipeline: [
                        {
                            $match: {
                                user_id: new mongoose.Types.ObjectId(data.id),
                                $expr: {
                                    $eq: ["$property_id", "$$propertyId"]
                                }
                            }
                        },
                        {
                            $sort: {
                                createdAt: -1,
                                _id: -1
                            }
                        },
                        { $limit: 1 },
                        {
                            $group: {
                                _id: "$property_id",
                                lastCrawl: { $first: "$$ROOT" }
                            }
                        }
                    ],
                    as: "last_crawl"
                }
            },
            {
                $unwind: {
                    path: "$last_crawl",
                    preserveNullAndEmptyArrays: true
                }
            },
            {
                $set: {
                    custom_system_prompt: {
                        $cond: {
                            if: {
                                $eq: [
                                    {
                                        $trim: {
                                            input: { $ifNull: ["$custom_system_prompt", ""] }
                                        }
                                    },
                                    ""
                                ]
                            },
                            then: Constant.DEFAULT_PROMPT,
                            else: "$custom_system_prompt"
                        }
                    }
                }
            },
            {
                $project: {
                    secure_key: 0,
                }
            }

        ]);

        // const properties = await propertyModel.find({ user_id: data.id, is_del: false }, { secure_key: 0 });
        if (!properties) {
            throw new ApiError(404, "Properties not found");
        }

        return res.status(200).json({
            msg: "Properties fetched successfully",
            data: properties
        });
    }

    static async deleteProperty(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id; // from url params

        const updateProperty = await propertyModel.updateOne({ _id: id, user_id: data.id, is_del: false }, {
            $set: {
                is_del: true
            }
        });

        if (updateProperty.matchedCount === 0) {
            throw new ApiError(404, "Property not found");
        }
        await userModel.updateOne({ _id: data.id, selected_property: id }, { $unset: { selected_property: 1 } });

        return res.status(200).json({
            msg: "Property deleted successfully"
        });
    }

    static async updateProperty(req, res) {
        const { 
            name, business_type, id,
            property_phone, property_whatsapp, property_email
        } = req.body;
        const data = req.data; // from auth middleware;

        if (!name || !id || !business_type) {
            throw new ApiError(400, "Fill the all requires.");
        }

        const updateProperty = await propertyModel.updateOne({ _id: id, user_id: data.id, is_del: false }, {
            $set: {
                name: name,
                business_type,
                property_phone, property_whatsapp, property_email
            }
        })

        if (updateProperty.matchedCount === 0) {
            throw new ApiError(404, "Property not found");
        }

        return res.status(200).json({ msg: 'Property update successfully' });
    }

    static async rotateApiKey(req, res) {
        const { propertyId } = req.body;
        const data = req.data; // from auth middleware;

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.");
        }

        // Generate new public key for bot
        const public_key = crypto.randomBytes(20).toString('hex');

        const updateProperty = await propertyModel.updateOne({ _id: propertyId, user_id: data.id, is_del: false }, {
            $set: {
                public_key
            }
        })

        if (updateProperty.matchedCount === 0) {
            throw new ApiError(500, "Key rotation failed");
        }

        return res.status(200).json({
            msg: 'API Key rotate successfully',
            key: public_key
        });

    }

    static async getLastCrawl(req, res) {
        const data = req.data; // from auth middleware

        // Get properties belonging to user
        const property = await propertyModel.find({ user_id: data.id, is_del: false });
        const propertyId = property.map(p => p._id);

        // Get last crawl per property
        const crawlLog = await crawlLogModel.aggregate([
            {
                $match: {
                    property_id: { $in: propertyId }
                }
            },
            {
                $sort: { createdAt: -1 }
            },
            {
                $group: {
                    _id: "$property_id",
                    lastCrawl: { $first: "$$ROOT" }
                }
            }
        ]);

        return res.status(200).json({ data: crawlLog });
    }

    static async updatePropertySetting(req, res) {
        let {
            propertyId,
            behaves_with_human, response_creativity, response_length,
            language, knowledge_strictness, custom_system_prompt, tone_of_voice, behavior_equalizer
        } = req.body;
        const data = req.data; // from auth middleware 


        if (custom_system_prompt?.trim() === Constant.DEFAULT_PROMPT?.trim()) {
            custom_system_prompt = ""
        }

        await ownedProperty(propertyId, data.id);
        await propertySettingModel.updateOne({ user_id: data.id, property_id: propertyId }, {
            $set: {
                behaves_with_human, response_creativity, response_length,
                language, knowledge_strictness, custom_system_prompt, tone_of_voice, behavior_equalizer
            }
        }, { upsert: true })

        return res.status(200).json({ msg: "Property Setting update successfully" })
    }

    static async getPropertySetting(req, res) {
        const { propertyId } = req.params;
        const data = req.data;

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.")
        }

        await ownedProperty(propertyId, data.id);
        const getData = await propertySettingModel.findOne({
            user_id: data.id,
            property_id: propertyId
        }).lean();

        const modifyData = { ...getData };

        if (modifyData.custom_system_prompt === "" || !modifyData.custom_system_prompt) {
            modifyData.custom_system_prompt = Constant.DEFAULT_PROMPT
        }

        res.status(200).json({ data: modifyData });
    }

    static async polishUserPrompt(req, res) {
        const { propertyId, userPrompt } = req.body;

        if (!propertyId || !userPrompt) {
            throw new ApiError(400, "Property id and user prompt is required.")
        }

        await ownedProperty(propertyId, req.data.id);
        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: process.env.GROQ_API_KEY,
        });

        const response = await llm.invoke([
            {
                role: "system",
                content: `
                    You are an expert prompt editor who specializes in improving user-written prompts and instructions.

                    Your task is to polish the user's prompt so it is clear, professional, grammatically correct, and easy for an AI system to understand and follow.

                    Guidelines:

                    * Preserve the user's original intent, requirements, and important details.
                    * Improve grammar, spelling, clarity, structure, and readability.
                    * Remove unnecessary repetition and ambiguity.
                    * Make instructions more precise when the intended meaning is clear.
                    * Do not add requirements, functionality, constraints, examples, or assumptions that the user did not provide.
                    * Do not change the desired outcome of the prompt.
                    * Keep the user's terminology where appropriate.
                    * Organize the prompt logically when doing so improves clarity.
                    * Do not explain what you changed.
                    * Do not add a preamble or conclusion.
                    * Return only the polished prompt text.
                    `
            },
            {
                role: "user",
                content: userPrompt
            }
        ]);

        res.status(200).json({ data: response.content });

    }

    static async getConstantPrompt(req, res) {
        res.status(200).json({ data: Constant.DEFAULT_PROMPT });
    }

}


module.exports = PropertyController;
