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
const customEqualizerModel = require("../models/customEqualizer.model");
const propertyTransferModel = require("../models/propertyTransfer.model");
const { z } = require("zod");
const acceptPropertyTransfer = require("../service/acceptPropertyTransfer");



const transferEmail = z.string().trim().max(254).email().toLowerCase();
const domainList = z.array(z.string().trim().min(1));

function parseDomains(value) {
    const result = domainList.safeParse(value);
    if (!result.success) throw new ApiError(400, "Allowed domains must be a list of non-empty strings.");
    return result.data;
}

class PropertyController {
    static async addProperty(req, res) {
        const {
            name, business_type, custom_type, property_phone,
            property_whatsapp, property_email, allowed_origins = []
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
            name, business_type, secure_key, public_key,
            custom_type, property_phone, property_whatsapp, property_email,
            allowed_origins: parseDomains(allowed_origins)
        });

        if (!property) {
            throw new ApiError(500, "Property creation failed");
        }

        // Create Default Property setting;
        await propertySettingModel.create({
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
                    vector_collection_name: 0,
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
            name, business_type, id, property_phone,
            property_whatsapp, property_email, allowed_origins
        } = req.body;
        const data = req.data; // from auth middleware;

        const updateGeneral = allowed_origins === undefined || name !== undefined || business_type !== undefined;
        if (!id || (updateGeneral && (!name || !business_type))) {
            throw new ApiError(400, "Fill the all requires.");
        }

        const changes = updateGeneral ? {
            name, business_type, property_phone,
            property_whatsapp, property_email
        } : {};

        if (allowed_origins !== undefined) {
            changes.allowed_origins = parseDomains(allowed_origins);
        }

        const updateProperty = await propertyModel.updateOne(
            { _id: id, user_id: data.id, is_del: false },
            { $set: changes }
        )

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
        await propertySettingModel.updateOne({ property_id: propertyId }, {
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

    static async addCustomEqualizer(req, res) {
        const {
            propertyId, equalizer_name, behaves_with_human,
            response_creativity, response_length
        } = req.body;
        const data = req.data;

        if ([propertyId, equalizer_name, behaves_with_human,
            response_creativity, response_length].some(f => typeof f !== "string" || !f.trim())) {
            throw new ApiError(400, "Required fields are empty!");
        }

        if (!['helpful_assistant', 'friendly_advisor', 'professional_consultant', 'customer_support_agent',
            'expert_specialist', 'sales_assistant', 'strict_knowledge_assistant'].includes(behaves_with_human)
            || !['precise', 'balanced', 'creative'].includes(response_creativity)
            || !['concise', 'short', 'medium', 'detailed', 'very_detailed'].includes(response_length)) {
            throw new ApiError(400, "Invalid equalizer settings");
        }

        await ownedProperty(propertyId, data.id);

        try {
            const equalizer = await customEqualizerModel.create({
                property_id: propertyId,
                equalizer_name, behaves_with_human,
                response_creativity, response_length
            });
            return res.status(200).json({ msg: "Equalizer saved successfully", data: equalizer });
        } catch (error) {
            if (error.code === 11000) throw new ApiError(409, "This name already exists");
            throw error;
        }
    }

    static async deleteCustomEqualizer(req, res) {
        const { propertyId, id } = req.body;
        const data = req.data; // from auth middleware 

        if ([propertyId, id].some(f => !f || f === "")) {
            throw new ApiError(400, "Required fields are empty!");
        }

        await ownedProperty(propertyId, data.id);

        // Check exist or not
        const isExist = await customEqualizerModel.findOne({
            property_id: propertyId,
            _id: new mongoose.Types.ObjectId(id)
        });

        if (!isExist) throw new ApiError(404, "Data not found")

        // Delete record
        const deleteRecord = await customEqualizerModel.deleteOne({ _id: id, property_id: propertyId });
        if (deleteRecord.deletedCount == 0)
            throw new ApiError(500, "Equalizer not deleted, Something went wrong!");

        return res.status(200).json({ msg: "Custom equalizer delete successfully" })
    }

    static async getAllCustomEqualizer(req, res) {
        const { propertyId } = req.params;
        const data = req.data;

        if (!propertyId) throw new ApiError(400, "Property id is required.");

        await ownedProperty(propertyId, data.id);

        const equalizerList = await customEqualizerModel.find({
            property_id: propertyId
        }).lean();

        return res.status(200).json({ data: equalizerList });
    }

    static async propertyTransferRequest(req, res) {
        const { email, property_id } = req.body;
        const sender = req.data.id;
        const parsed = transferEmail.safeParse(email);

        if (!parsed.success)
            throw new ApiError(400, "Enter a valid recipient email.");

        await ownedProperty(property_id, sender);

        const recipients = await userModel.find({ email: parsed.data })
            .collation({ locale: "en", strength: 2 }).select("_id").limit(2);

        if (!recipients.length)
            throw new ApiError(404, "Recipient account not found.");

        if (recipients.length > 1)
            throw new ApiError(409, "Recipient email matches multiple accounts.");

        const receiver = recipients[0]._id;

        if (receiver.equals(sender))
            throw new ApiError(400, "You already own this property.");

        const invitation = { property_id, sender_user_id: sender, receiver_user_id: receiver };

        try {
            const request = await propertyTransferModel.create(invitation);
            return res.status(201).json({ msg: "Invitation sent.", data: request });
        } catch (error) {
            if (error.code === 11000) throw new ApiError(409, "This user already has a pending invitation.");
            throw error;
        }
    }

    static async getPropertyTransferRequest(req, res) {
        const requests = await propertyTransferModel.find({
            receiver_user_id: req.data.id, status: { $in: ["pending", "processing"] }
        })
            .populate("property_id", "name user_id is_del")
            .populate("sender_user_id", "name email")
            .sort({ createdAt: -1 })
            .lean();

        const invitations = requests
            .filter(({ status, sender_user_id: sender, property_id: property }) => {
                if (!sender || !property || property.is_del || sender._id.equals(req.data.id)) return false;
                return property.user_id.equals(sender._id)
                    || (status === "processing" && property.user_id.equals(req.data.id));
            })
            .map(({ _id, property_id, sender_user_id, status, createdAt }) => ({
                _id, status, createdAt,
                property_id: property_id._id,
                propertyName: property_id.name,
                sender_user_id: sender_user_id._id,
                senderName: sender_user_id.name,
                senderEmail: sender_user_id.email
            }));

        return res.status(200).json({ data: invitations });
    }

    static async handlePropertyTransferAction(req, res) {
        const { action, request_id } = req.body;

        if (![0, 1, "0", "1"].includes(action) || !mongoose.isObjectIdOrHexString(request_id)) {
            throw new ApiError(400, "Provide a valid request ID and action (0 to decline, 1 to accept).");
        }

        const invitation = {
            _id: request_id,
            receiver_user_id: req.data.id
        };

        const status = Number(action) === 1 ? "accepted" : "declined";

        if (status === "accepted") {
            await acceptPropertyTransfer(invitation);
        } else {
            const result = await propertyTransferModel.updateOne(
                { ...invitation, status: "pending" },
                { $set: { status } }
            );

            if (!result.matchedCount) {
                throw new ApiError(404, "Pending invitation not found.");
            }
        }

        return res.status(200).json({ msg: `Invitation ${status}.`, data: { request_id, status } });
    }

}


module.exports = PropertyController;
