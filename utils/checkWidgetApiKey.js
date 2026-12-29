const { isObjectIdOrHexString } = require("mongoose");
const propertyModel = require("../models/property.model");
const ApiError = require("./ApiError");

module.exports = async function checkWidgetApiKey(apiKey) {
    const property = await propertyModel.findOne({
        public_key: apiKey,
        is_del: false,
    });

    if (!property) {
        throw new ApiError(400, "Invalid property requested!");
    }

    return property;
};