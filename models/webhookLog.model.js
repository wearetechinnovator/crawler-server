const mongoose = require('mongoose');

const webhookLogSchema = new mongoose.Schema({
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true,
        index: true
    },
    webhook_id:{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'webhooks',
        required: true,
        index: true
    },
    status: Boolean,
    status_code: Number,
    response: String
}, { timestamps: true });

const webhookLogModel = new mongoose.model("webhook_log", webhookLogSchema);

module.exports = webhookLogModel;