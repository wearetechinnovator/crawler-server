const mongoose = require("mongoose");

const agentSchema = new mongoose.Schema({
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
    name: String,
    email: String,
    phone: String,
    password: String,
    address: String,
    agent_status: {
        type: String, 
        enum: ['online', 'offline'],
        default: 'online'
    },
    status: {
        type: Boolean,
        default: true // `active` or `inactive`
    }
},{timestamps: true})

const agentModel = new mongoose.model('agent', agentSchema);

module.exports = agentModel;