const ownedProperty = require("../utils/ownedProperty");
const masterSearchModel = require('../models/masterSearch.model');
const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");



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
                user_id: data.id,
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
            property_id, trigger_id, default_search_field_id, is_floating_searach,
            window_type
        } = req.body;
        const data = req.data; // from auth middleware 

        if (!property_id) {
            throw new ApiError(400, 'required fields are empty!');
        }

        // Check property exist or not;
        await ownedProperty(property_id, data.id);

        // Update configuration;
        const updateConfig = await masterSearchModel.updateOne({ property_id }, {
            $set: {
                trigger_id, default_search_field_id, is_floating_searach, window_type
            }
        })

        if (updateConfig.modifiedCount === 0) {
            throw new ApiError(500, "Search configuration not update, something went wrong!")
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

        if (!apiKey) {
            throw new ApiError(401, "Invalid API key");
        }

        const property = await propertyModel.findOne({
            public_key: apiKey,
            is_del: false,
        });

        if (!property) {
            throw new ApiError(400, "Invalid property requested!");
        }

        // Get data
        const configData = await masterSearchModel.findOne({ property_id: property._id });

        if (!configData) {
            return res.status(404).json({ data: {}, msg: "Configuration not found!" })
        }

        return res.status(200).json({ data: configData })

    }
}

module.exports = MasterSearchController;