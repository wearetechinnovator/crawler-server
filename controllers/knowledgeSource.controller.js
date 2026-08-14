const crypto = require('crypto');
const knowledgeSourceModel = require("../models/knowledgeSource.model");
const ApiError = require("../utils/ApiError");
const Qdrantclient = require("../db/qdrant");
const userModel = require("../models/user.model");
const { default: mongoose } = require("mongoose");
const propertyModel = require("../models/property.model");
const path = require('path');
const fs = require('fs');
const { websiteVerification } = require('../service/websiteVerification');



class KnowledgeSourceController {
    static async addKnowledge(req, res) {
        const { propertyId, type, name } = req.body;
        const data = req.data; // from auth middleware

        if (!propertyId || !type || !name) {
            throw new ApiError(400, "required fields are empty");
        }

        let secure_key = null;
        let sourceName = name;
        const isExist = await knowledgeSourceModel.findOne({ name })

        if (type === "website") {
            secure_key = crypto.randomBytes(24).toString('hex');
            sourceName = new URL(name).origin;

            if (isExist) {
                throw new ApiError(409, "Website already exist.");
            }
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

        const page = req.query?.page || 1;
        const limit = Number(req.query?.limit) || 10;
        const skip = (Number(page) - 1) * Number(limit);

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.");
        }

        const sourceData1 = await knowledgeSourceModel.aggregate([
            {
                $match: {
                    property_id: new mongoose.Types.ObjectId(propertyId),
                    user_id: new mongoose.Types.ObjectId(data.id)
                }
            },
            {
                $sort: {
                    _id: -1
                }
            },
            {
                $skip: skip
            },
            {
                $limit: limit
            }
        ])


        return res.status(200).json({ data: sourceData1 });
    }

    static async deleteSource(req, res) {
        const { sourceId, propertyId, type } = req.body;
        const data = req.data; // from auth middleware

        if (!propertyId || !sourceId) {
            throw new ApiError(400, "sourceId and proeprtyId is required.");
        }

        const userData = await userModel.findOne({ _id: data.id });

        await Qdrantclient.delete(
            userData.vector_collection_name,
            {
                filter: {
                    must: [
                        {
                            key: "metadata.propertyId",
                            match: {
                                value: String(propertyId)
                            }
                        },
                        {
                            key: "metadata.type",
                            match: {
                                value: type
                            }
                        },
                        {
                            key: "metadata.knowledgeId",
                            match: {
                                value: String(sourceId)
                            }
                        }
                    ]
                }
            }
        );

        await knowledgeSourceModel.deleteOne({ _id: sourceId });

        return res.status(200).json({ msg: "Knowledge Source delete successfully" });

    }

    static async downloadVerificationFile(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id;

        // First check property exists and belongs to the user
        const knowledgeSource = await knowledgeSourceModel.findOne({
            _id: id, user_id: data.id
        });

        console.log(knowledgeSource);

        if (!knowledgeSource) {
            throw new ApiError(404, "knowledgeSource not found");
        }

        // Generate a json file with this verification key
        const fileContent = JSON.stringify({ secure_key: knowledgeSource.secure_key });
        const fileName = `verification_${knowledgeSource._id}.json`;

        const filePath = path.join(__dirname, "..", "temp", fileName);
        fs.writeFileSync(filePath, fileContent);

        // Send the file as response for download;
        res.status(200).download(filePath, fileName, (err) => {
            if (err) {
                console.error("File download error:", err);
                throw new ApiError(500, "File download failed");
            }

            // Delete the verification file;
            fs.unlink(filePath, (err) => {
                if (err) {
                    console.error("File deletion error:", err);
                }
            });
        })

    }

    static async checkVerification(req, res) {
        const { sourceId } = req.body;
        const data = req.data; // from auth middleware; 

        if (!sourceId) {
            throw new ApiError(500, "Source id is required.");
        }

        const knowledgeSource = await knowledgeSourceModel.findOne({
            user_id: data.id,
            _id: sourceId
        });

        if (!knowledgeSource) {
            throw new ApiError(500, "Knowledge not found");
        }

        // Property Verification Service Call;
        const isVerify = await websiteVerification({ sourceId });

        if (isVerify.verify === false) {
            throw new ApiError(401, isVerify.msg);
        }

        // Change verify status
        await knowledgeSourceModel.updateOne({ _id: sourceId }, {
            $set: {
                is_verified: true
            }
        })

        return res.status(200).json({ msg: "Verification successfully complete." })
    }
}

module.exports = KnowledgeSourceController;