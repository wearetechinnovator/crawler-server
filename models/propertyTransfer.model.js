const mongoose = require('mongoose');

const propertyTransferSchema = new mongoose.Schema({
    sender_user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    receiver_user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true
    },
    status: {
        type: String,
        enum: ['pending', 'processing', 'accepted', 'declined', 'cancelled'],
        required: true,
        default: 'pending'
    },
    lease_until: Date
}, { timestamps: true });

propertyTransferSchema.index(
    { property_id: 1, sender_user_id: 1, receiver_user_id: 1 },
    { unique: true, partialFilterExpression: { status: 'pending' } }
);
propertyTransferSchema.index({ receiver_user_id: 1, status: 1, createdAt: -1 });
// Two different recipients cannot process the same property concurrently.
propertyTransferSchema.index(
    { property_id: 1 },
    { unique: true, partialFilterExpression: { status: 'processing' } }
);

const propertyTransferModel = mongoose.model('property_transfer', propertyTransferSchema);

module.exports = propertyTransferModel;
