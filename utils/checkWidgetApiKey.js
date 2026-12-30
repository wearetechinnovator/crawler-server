const propertyModel = require("../models/property.model");
const ApiError = require("./ApiError");

module.exports = async function checkWidgetApiKey(apiKey) {
    if (typeof apiKey !== "string" || !apiKey.trim()) throw new ApiError(400, "Invalid API key");
    
    const property = await propertyModel.findOne({
        public_key: apiKey,
        is_del: false,
    }).select("+vector_collection_name");

    if (!property) {
        throw new ApiError(400, "Invalid property requested!");
    }

    return property;
};
