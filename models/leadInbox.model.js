const mongoose = require('mongoose');

const leadInboxSchema = new mongoose.Schema({
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true,
        index: true
    },
    webhook_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'webhooks',
        required: true,
        index: true
    },
    lead_data: String
}, { timestamps: true });

const leadInboxModel = new mongoose.model('lead_inbox', leadInboxSchema);

module.exports = leadInboxModel;