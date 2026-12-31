const crypto = require('crypto');
const knowledgeSourceModel = require("../models/knowledgeSource.model");
const ApiError = require("../utils/ApiError");
const Qdrantclient = require("../db/qdrant");
const userModel = require("../models/user.model");
const { default: mongoose } = require("mongoose");
const ownedProperty = require("../utils/ownedProperty");
const { VERIFICATION_FILE } = require("../utils/Constant");
const { websiteVerification } = require('../service/websiteVerification');
const { sourceConditions } = require("../service/crawlIndex");
const { isValidPageLimit } = require("../utils/crawlPageLimit");
const propertyModel = require('../models/property.model');



class KnowledgeSourceController {
    static async addKnowledge(req, res) {
        const { propertyId, type, name, max_page } = req.body;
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
        let maxPages;

        if (type === "website") {
            if (max_page !== undefined) {
                // Older clients send the number input as a string.
                maxPages = typeof max_page === "string" && /^\d+$/.test(max_page) ? Number(max_page) : max_page;
                if (!isValidPageLimit(maxPages)) {
                    throw new ApiError(400, "Max pages must be a whole number of at least 1.");
                }
            }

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
                property_id: propertyId, type, name: sourceName
            });

            if (existing) throw new ApiError(409, "Website already exists.");

            secure_key = crypto.randomBytes(24).toString("hex");

            
            // Save origin in property allowed_origins;
            try {
                await propertyModel.updateOne(
                    { _id: propertyId },
                    { $addToSet: { allowed_origins: sourceName } }
                );
            }catch(err){
                console.log("During Knowledge source create origin not set in property");
            }   
        }

        const insert = await knowledgeSourceModel.create({
            property_id: propertyId,
            name: sourceName,
            type,
            secure_key,
            max_page: maxPages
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

        const filter = { property_id: propertyId };

        const [sources, total] = await Promise.all([
            knowledgeSourceModel.find(filter).sort({ _id: -1 }).skip(skip).limit(limit),
            knowledgeSourceModel.countDocuments(filter)
        ]);

        return res.status(200).json({ data: sources, total });
    }

    static async deleteSource(req, res) {
        const { sourceId, propertyId } = req.body;
        const data = req.data; // from auth middleware

        const property = await ownedProperty(propertyId, data.id, { vector_collection_name: 1 });

        if (!mongoose.isObjectIdOrHexString(sourceId))
            throw new ApiError(400, "Invalid source ID");

        const filter = { _id: sourceId, property_id: propertyId };

        const source = await knowledgeSourceModel.findOne(filter);
        if (!source)
            throw new ApiError(404, "Knowledge source not found");

        if (source.is_crawled === "crawling")
            throw new ApiError(409, "A crawl is in progress");

        const userData = await userModel.findById(data.id);
        if (!userData)
            throw new ApiError(404, "User not found");

        await Qdrantclient.delete(property.vector_collection_name || userData.vector_collection_name, {
            wait: true,
            filter: { must: sourceConditions(propertyId, source.type, sourceId) }
        });

        const deleted = await knowledgeSourceModel.deleteOne({ ...filter, is_crawled: { $ne: "crawling" } });
        if (!deleted.deletedCount)
            throw new ApiError(409, "Source changed. Please refresh.");

        return res.status(200).json({ msg: "Knowledge Source delete successfully" });

    }

    static async downloadVerificationFile(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid source ID");
        const knowledgeSource = await knowledgeSourceModel.findOne({
            _id: id, type: "website", property_id: await ownedProperty.scope(data.id)
        });


        if (!knowledgeSource) {
            throw new ApiError(404, "knowledgeSource not found");
        }

        return res.attachment(VERIFICATION_FILE).json({ secure_key: knowledgeSource.secure_key });
    }

    static async checkVerification(req, res) {
        const { sourceId } = req.body;
        const data = req.data; // from auth middleware; 

        if (!mongoose.isObjectIdOrHexString(sourceId)) {
            throw new ApiError(400, "Invalid source ID");
        }

        const knowledgeSource = await knowledgeSourceModel.findOne({
            type: "website", property_id: await ownedProperty.scope(data.id),
            _id: sourceId
        });

        if (!knowledgeSource) {
            throw new ApiError(404, "Knowledge not found");
        }

        const isVerify = await websiteVerification(knowledgeSource);

        if (!isVerify) {
            throw new ApiError(422, "Website verification failed. Check the verification file.");
        }

        // Verification may have taken long enough for ownership to change.
        await ownedProperty(knowledgeSource.property_id, data.id);
        await knowledgeSourceModel.updateOne({ _id: sourceId, property_id: knowledgeSource.property_id }, {
            $set: {
                is_verified: true
            }
        })

        return res.status(200).json({ msg: "Verification successfully complete." })
    }

    static async updatKnowledgeInfo(req, res) {
        const { propertyId, source_id, max_page } = req.body;

        if ([propertyId, source_id, max_page].some(f => !f || f === "")) {
            return res.status(400).json({ err: "Required fields are empty!" });
        }

        await ownedProperty(propertyId, req.data.id);
        if (!mongoose.isObjectIdOrHexString(source_id)) throw new ApiError(400, "Invalid source ID");
        const updateKnowledge = await knowledgeSourceModel.updateOne({ _id: source_id, property_id: propertyId }, {
            $set: {
                max_page
            }
        })

        if (updateKnowledge.modifiedCount === 0) {
            throw new ApiError(404, "Knowledge source not update, something went wrong!")
        }

        return res.status(200).json({ msg: "Knowledge sourace update successfully" });
    }
}

module.exports = KnowledgeSourceController;
