const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const Constant = require("../utils/Constant");
const { propertyVerification } = require("../service/websiteVerification");
const crawlLogModel = require("../models/crawlLog.model");
const { default: mongoose } = require("mongoose");
const propertySettingModel = require("../models/propertySetting.model")



class PropertyController {
    static async addProperty(req, res) {
        const { name, business_type, custom_type } = req.body;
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
            custom_type
        });

        if (!property) {
            throw new ApiError(500, "Property creation failed");
        }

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
                                createdAt: -1
                            }
                        },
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
                $unwind: "$last_crawl"
            },
            {
                $project: {
                    secure_key: 0,
                    public_key: 0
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

        const updateProperty = await propertyModel.updateOne({ _id: id, user_id: data.id }, {
            $set: {
                is_del: true
            }
        });

        if (updateProperty.modifiedCount === 0) {
            throw new ApiError(500, "Property deletion failed");
        }

        return res.status(200).json({
            msg: "Property deleted successfully"
        });
    }

    static async updateProperty(req, res) {
        const { name, business_type, id } = req.body;
        const data = req.data; // from auth middleware;

        if (!name || !id || !business_type) {
            throw new ApiError(400, "Fill the all requires.");
        }

        const updateProperty = await propertyModel.updateOne({ _id: id, user_id: data.id }, {
            $set: {
                name: name,
                business_type
            }
        })

        if (updateProperty.modifiedCount === 0) {
            throw new ApiError(500, "Property not update");
        }

        return res.status(200).json({ msg: 'Property update successfully' });
    }

    static async rotateApiKey(req, res) {
        const { propertyId } = req.body;

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.");
        }

        // Generate new public key for bot
        const public_key = crypto.randomBytes(20).toString('hex');

        const updateProperty = await propertyModel.updateOne({ _id: propertyId }, {
            $set: {
                public_key
            }
        })

        if (updateProperty.modifiedCount === 0) {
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
        const {
            propertyId,
            behaves_with_human, response_creativity, response_length,
            language, knowledge_strictness, custom_system_prompt, tone_of_voice
        } = req.body;
        const data = req.data; // from auth middleware 

        // if ([behaves_with_human, response_creativity, response_length,
        //     language, knowledge_strictness, custom_system_prompt, tone_of_voice].some(f => !f || f === "")) {
        //     throw new ApiError(400, "fill the all fields");
        // }

        const update = await propertySettingModel.updateOne({ user_id: data.id, property_id: propertyId }, {
            $set: {
                behaves_with_human, response_creativity, response_length,
                language, knowledge_strictness, custom_system_prompt, tone_of_voice
            }
        }, { upsert: true })

        if (update.modifiedCount === 0) {
            throw new ApiError(500, "Setting not update");
        }

        return res.status(200).json({ msg: "Property Setting update successfully" })
    }

    static async getPropertySetting(req, res) {
        const { propertyId } = req.params;
        const data = req.data;

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.")
        }

        const getData = await propertySettingModel.findOne({
            user_id: data.id,
            property_id: propertyId
        })

        res.status(200).json({ data: getData });
    }

}


module.exports = PropertyController;