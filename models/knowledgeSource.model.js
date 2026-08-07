const mongoose = require("mongoose");


const knowledgeSourceSchema = new mongoose.Schema({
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
    type: {
        type: String,
        enum: ['website', 'pdf', 'txt', 'manual']
    },
    name: String,
    last_crawl: Date,
    is_crawled: {
        enum: ['pending', 'crawling', 'crawled', 'failed'],
        type: String,
        default: 'pending'
    },
}, { timestamps: true })


const knowledgeSourceModel = new mongoose.model("knowledge_source", knowledgeSourceSchema);
module.exports = knowledgeSourceModel;