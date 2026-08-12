const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const Constant = require("../utils/Constant");
const { propertyVerification } = require("../service/propertyVerification");
const crawlLogModel = require("../models/crawlLog.model");


class PropertyController {
    static async addProperty(req, res) {
        const { name, website_url, business_type } = req.body;
        const data = req.data; // from auth middleware;

        if (!website_url || !name) {
            throw new ApiError(400, "Website URL and name are required");
        }

        const url = new URL(website_url);

        // Check if the user has already added this property
        const existingProperty = await propertyModel.findOne({
            user_id: data.id,
            website_url: url.origin,
            is_del: false
        });

        if (existingProperty) {
            throw new ApiError(400, "Property already added");
        }

        // Generate a secure key for the property
        const secure_key = crypto.randomBytes(24).toString('hex');

        // Generate public key for bot
        const public_key = crypto.randomBytes(20).toString('hex');

        const property = await propertyModel.create({
            user_id: data.id,
            name,
            website_url: url.origin,
            business_type,
            secure_key,
            public_key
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

        const properties = await propertyModel.find({ user_id: data.id, is_del: false }, { secure_key: 0 });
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

    static async downloadVerificationFile(req, res) {
        const data = req.data; // from auth middleware;
        const id = req.params.id;

        // First check property exists and belongs to the user
        const property = await propertyModel.findOne({
            _id: id, user_id: data.id, is_del: false
        });
        if (!property) {
            throw new ApiError(404, "Property not found");
        }

        // Generate a json file with this verification key
        const fileContent = JSON.stringify({ secure_key: property.secure_key });
        const fileName = `verification_${property._id}.json`;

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
        const { propery_id } = req.body;

        if (!propery_id) {
            throw new ApiError(500, "Property id is required.");
        }

        const property = await propertyModel.findOne({ _id: propery_id, is_del: false });
        if (!property) {
            throw new ApiError(500, "Property not found");
        }

        // Property Verification Service Call;
        const isVerify = await propertyVerification({ propertyId: propery_id });

        if (isVerify.verify === false) {
            throw new ApiError(401, isVerify.msg);
        }

        // Change verify status
        await propertyModel.updateOne({ _id: propery_id }, {
            $set: {
                is_verified: true
            }
        })

        return res.status(200).json({ msg: "Verification successfully complete." })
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
}


module.exports = PropertyController;