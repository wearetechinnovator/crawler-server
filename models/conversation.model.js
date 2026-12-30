const mongoose = require("mongoose");


const conversationSchema = new mongoose.Schema({
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true,
        index: true
    },
    chat_id: {
        type: String,
        index: true
    },
    liveQueueId: mongoose.Schema.Types.ObjectId,
    ip_address: String,
    messages: [
        {
            queueId: mongoose.Schema.Types.ObjectId,
            role: {
                type: String,
                enum: ["user", "bot", "agent"]
            },
            content: String,
            createdAt: {
                type: Date,
                default: Date.now
            }
        }
    ]
}, { timestamps: true });

conversationSchema.index(
    { property_id: 1, chat_id: 1 },
    {
        unique: true,
        partialFilterExpression: { chat_id: { $type: "string" } }
    }
);

const conversationModel = mongoose.model('conversation', conversationSchema);

module.exports = conversationModel;