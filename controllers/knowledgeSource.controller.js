const crypto = require('crypto');
const knowledgeSourceModel = require("../models/knowledgeSource.model");
const ApiError = require("../utils/ApiError");
const Qdrantclient = require("../db/qdrant");
const userModel = require("../models/user.model");
const { default: mongoose } = require("mongoose");
const ownedProperty = require("../utils/ownedProperty");
const { VERIFICATION_FILE } = require("../utils/Constant");
const { websiteVerification } = require('../service/websiteVerification');



class KnowledgeSourceController {
    static async addKnowledge(req, res) {
        const { propertyId, type, name } = req.body;
        const data = req.data; // from auth middleware

        if (!propertyId || !type || !name) {
            throw new ApiError(400, "required fields are empty");
        }

        await ownedProperty(propertyId, data.id);
        if (typeof name !== "string" || !name.trim() || !knowledgeSourceModel.schema.path("type").enumValues.includes(type)) {
            throw new ApiError(400, "Invalid source name or type");
        }
        let secure_key = null;
        let sourceName = name.trim();
        if (type === "website") {
            let url;
            try {
                url = new URL(sourceName);
            } catch {
                throw new ApiError(400, "Invalid website URL");
            }
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
                throw new ApiError(400, "Invalid website URL");
            }
            sourceName = url.origin;
            const existing = await knowledgeSourceModel.exists({
                user_id: data.id, property_id: propertyId, type, name: sourceName
            });
            if (existing) throw new ApiError(409, "Website already exists.");
            secure_key = crypto.randomBytes(24).toString("hex");
        }

        const insert = await knowledgeSourceModel.create({
            user_id: data.id,
            property_id: propertyId,
            name: sourceName,
            type,
            secure_key
        })

        if (!insert) {
            throw new ApiError(500, "Failed to add website to the knowledge base.");
        }

        return res.status(201).json({ data: insert, msg: "knowledge add successfully" })
    }

    static async getSource(req, res) {
        const { propertyId } = req.query;
        const data = req.data; // from auth middleware

        await ownedProperty(propertyId, data.id);
        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 10);
        const skip = (page - 1) * limit;
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 ||
            limit > 300 || !Number.isSafeInteger(skip)) {
            throw new ApiError(400, "Invalid page or limit");
        }
        const filter = { property_id: propertyId, user_id: data.id };
        const [sources, total] = await Promise.all([
            knowledgeSourceModel.find(filter).sort({ _id: -1 }).skip(skip).limit(limit),
            knowledgeSourceModel.countDocuments(filter)
        ]);
        return res.status(200).json({ data: sources, total });
    }

    static async deleteSource(req, res) {
        const { sourceId, propertyId } = req.body;
        const data = req.data; // from auth middleware

        await ownedProperty(propertyId, data.id);
        if (!mongoose.isObjectIdOrHexString(sourceId)) throw new ApiError(400, "Invalid source ID");
        const filter = { _id: sourceId, user_id: data.id, property_id: propertyId };
        const source = await knowledgeSourceModel.findOne(filter);
        if (!source) throw new ApiError(404, "Knowledge source not found");
        if (source.is_crawled === "crawling") throw new ApiError(409, "A crawl is in progress");
        const userData = await userModel.findById(data.id);
        if (!userData) throw new ApiError(404, "User not found");
        await Qdrantclient.delete(userData.vector_collection_name, {
            wait: true,
            filter: {
                must: [
                    { key: "metadata.propertyId", match: { value: String(propertyId) } },
                    { key: "metadata.type", match: { value: source.type } },
                    { key: "metadata.knowledgeId", match: { value: String(sourceId) } }
                ]
            }
        });

        const deleted = await knowledgeSourceModel.deleteOne({ ...filter, is_crawled: { $ne: "crawling" } });
        if (!deleted.deletedCount) throw new ApiError(409, "Source changed. Please refresh.");

        return res.status(200).json({ msg: "Knowledge Source delete successfully" });

    }

    static async downloadVerificationFile(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid source ID");
        const knowledgeSource = await knowledgeSourceModel.findOne({
            _id: id, user_id: data.id, type: "website"
        });


        if (!knowledgeSource) {
            throw new ApiError(404, "knowledgeSource not found");
        }

        await ownedProperty(knowledgeSource.property_id, data.id);
        return res.attachment(VERIFICATION_FILE).json({ secure_key: knowledgeSource.secure_key });
    }

    static async checkVerification(req, res) {
        const { sourceId } = req.body;
        const data = req.data; // from auth middleware; 

        if (!mongoose.isObjectIdOrHexString(sourceId)) {
            throw new ApiError(400, "Invalid source ID");
        }

        const knowledgeSource = await knowledgeSourceModel.findOne({
            user_id: data.id, type: "website",
            _id: sourceId
        });

        if (!knowledgeSource) {
            throw new ApiError(404, "Knowledge not found");
        }

        await ownedProperty(knowledgeSource.property_id, data.id);
        const isVerify = await websiteVerification(knowledgeSource);

        if (!isVerify) {
            throw new ApiError(422, "Website verification failed. Check the verification file.");
        }

        // Change verify status
        await knowledgeSourceModel.updateOne({ _id: sourceId, user_id: data.id }, {
            $set: {
                is_verified: true
            }
        })

        return res.status(200).json({ msg: "Verification successfully complete." })
    }
}

module.exports = KnowledgeSourceController;