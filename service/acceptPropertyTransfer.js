const ApiError = require("../utils/ApiError");
const User = require("../models/user.model");
const Property = require("../models/property.model");
const Transfer = require("../models/propertyTransfer.model");
const Source = require("../models/knowledgeSource.model");

// A crashed worker can be replaced after this period. A handled failure releases
// its lease immediately, without allowing a different recipient to take over.
const LEASE_MS = 120_000;

async function claim(invitation) {
    try {
        const request = await Transfer.findOneAndUpdate({
            ...invitation,
            $or: [
                { status: "pending" },
                { status: "processing", lease_until: { $lte: new Date() } }
            ]
        }, {
            $set: { status: "processing", lease_until: new Date(Date.now() + LEASE_MS) },
            $inc: { __v: 1 }
        }, { returnDocument: "after" });
        if (!request) throw new ApiError(409, "Invitation is already being processed.");
        return request;
    } catch (error) {
        if (error.code === 11000) throw new ApiError(409, "Another transfer is in progress for this property.");
        throw error;
    }
}

async function finish(claimed, status) {
    const result = await Transfer.updateOne(claimed, {
        $set: { status },
        $unset: { lease_until: 1 }
    });
    if (!result.matchedCount) throw new ApiError(409, "Another attempt is processing this invitation.");
}

module.exports = async function acceptPropertyTransfer(invitation) {
    const request = await Transfer.findOne({ ...invitation, status: { $in: ["pending", "processing"] } });
    if (!request) throw new ApiError(404, "Pending invitation not found.");

    const { sender_user_id: sender, receiver_user_id: receiver, property_id: propertyId } = request;
    if (sender.equals(receiver)) throw new ApiError(409, "You already own this property.");

    const owner = await User.findById(sender).select("vector_collection_name");
    if (!owner || !await User.exists({ _id: receiver })) {
        throw new ApiError(409, "Both accounts must exist to transfer ownership.");
    }
    if (request.status === "pending" && await Source.exists({ property_id: propertyId, is_crawled: "crawling" })) {
        throw new ApiError(409, "Wait until the active crawl finishes, then accept again.");
    }

    const attempt = await claim({ ...invitation, __v: request.__v });
    const claimed = { _id: attempt._id, status: "processing", __v: attempt.__v };
    try {
        // One conditional write changes ownership of every property-scoped resource.
        const result = await Property.updateOne(
            { _id: propertyId, user_id: sender, is_del: false },
            [{ $set: {
                user_id: receiver,
                vector_collection_name: { $ifNull: ["$vector_collection_name", { $literal: owner.vector_collection_name ?? null }] }
            } }],
            { updatePipeline: true }
        );
        // Only the same processing invitation can resume after an interrupted cleanup.
        if (!result.matchedCount && !(request.status === "processing" &&
            await Property.exists({ _id: propertyId, user_id: receiver }))) {
            await finish(claimed, "cancelled");
            throw new ApiError(409, "This property is no longer available for transfer.");
        }

        await User.updateOne(
            { _id: sender, selected_property: String(propertyId) },
            { $unset: { selected_property: 1 } }
        );
        await Transfer.updateMany(
            { property_id: propertyId, sender_user_id: sender, status: "pending" },
            { $set: { status: "cancelled" } }
        );

        await finish(claimed, "accepted");
    } catch (error) {
        await Transfer.updateOne(claimed, { $set: { lease_until: new Date(0) } });
        if (error instanceof ApiError) throw error;
        throw new ApiError(503, "Transfer interrupted. Accept this invitation again to resume.");
    }
};
