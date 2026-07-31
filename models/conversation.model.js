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
    chat_id: String,
    ip_address: String,
    messages: [
        {
            role: {
                type: String,
                enum: ["user", "bot"]
            },
            content: String,
            createdAt: {
                type: Date,
                default: Date.now
            }
        }
    ]
}, { timestamps: true });


const conversationModel = mongoose.model('conversation', conversationSchema);

module.exports = conversationModel;