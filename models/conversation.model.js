const mongoose = require("mongoose");


const conversationSchema = new mongoose.Schema({
    user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true
    },
    chat_id: {
        type: String,
        index: true
    },
    ip_address: String,
    user_request_status: {
        type: String,
        enum: ['pending', 'requested', 'cancelled'],
        default: 'pending'
    },
    user_request_time: Date,
    agent_request_status: {
        type: String,
        enum: ["pending", "accepted", "rejected"],
        default: "pending"
    },
    messages: [
        {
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
    { user_id: 1, property_id: 1, chat_id: 1 },
    {
        unique: true,
        partialFilterExpression: { chat_id: { $type: "string" } }
    }
);

const conversationModel = mongoose.model('conversation', conversationSchema);

module.exports = conversationModel;