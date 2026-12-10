const mongoose = require('mongoose');

const agentChatQueueSchema = new mongoose.Schema({
    agent_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'agent',
        required: true,
        index: true
    },
    conversation_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'conversation',
        required: true
    },
    chat_id: {
        type: String,
        index: true
    },
    join_date: String,
    last_msg: String,
    status: {
        type: String,
        enum: ['pending', 'ongoing', 'resolve'],
        default: 'pending'
    }
}, { timestamps: true });

const agentChatQueueModel = mongoose.model("agent_chat_queue", agentChatQueueSchema);

module.exports = agentChatQueueModel;