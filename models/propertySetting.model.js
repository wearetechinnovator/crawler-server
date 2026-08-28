const mongoose = require('mongoose');


const propertySettingSchema = new mongoose.Schema({
    user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true,
        index: true
    },
    behaves_with_human: {
        type: String,
        default: 'helpful_assistant'
    },
    response_creativity: {
        type: String,
        default: 'balanced'
    },
    response_length: {
        type: String,
        default: 'detailed'
    },
    language: {
        type: String,
        default: 'auto'
    },
    knowledge_strictness: {
        type: Boolean,
        default: true
    },
    custom_system_prompt: String,
    tone_of_voice: {
        type: String,
        default: 'professional'
    },
    behavior_equalizer: String,
}, { timestamps: true });

const propertySettingModel = new mongoose.model("property_settings", propertySettingSchema);

module.exports = propertySettingModel;