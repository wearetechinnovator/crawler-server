const { isObjectIdOrHexString } = require("mongoose");
const propertyModel = require("../models/property.model");
const ApiError = require("./ApiError");

module.exports = async function ownedProperty(propertyId, userId) {
    if (!isObjectIdOrHexString(propertyId) || !isObjectIdOrHexString(userId)) {
        throw new ApiError(400, "Invalid property or user ID");
    }
    
    const property = await propertyModel.exists({ _id: propertyId, user_id: userId, is_del: false });

    if (!property) throw new ApiError(404, "Property not found");
    
    return property;
};
