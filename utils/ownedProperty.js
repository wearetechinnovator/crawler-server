const { isObjectIdOrHexString } = require("mongoose");
const propertyModel = require("../models/property.model");
const ApiError = require("./ApiError");

async function ownedProperty(propertyId, userId, projection) {
    if (!isObjectIdOrHexString(propertyId) || !isObjectIdOrHexString(userId)) {
        throw new ApiError(400, "Invalid property or user ID");
    }
    
    const filter = { _id: propertyId, user_id: userId, is_del: false };
    const property = projection
        ? await propertyModel.findOne(filter, projection).lean()
        : await propertyModel.exists(filter);

    if (!property) throw new ApiError(404, "Property not found");
    
    return property;
}

// Endpoints taking only a resource ID must still restrict it to active properties.
ownedProperty.scope = async function (userId, propertyId) {
    if (propertyId) return (await ownedProperty(propertyId, userId))._id;
    if (!isObjectIdOrHexString(userId)) throw new ApiError(400, "Invalid user ID");
    return { $in: await propertyModel.distinct("_id", { user_id: userId, is_del: false }) };
};

module.exports = ownedProperty;
