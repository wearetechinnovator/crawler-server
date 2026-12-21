const mongoose = require("mongoose");
const { DEFAULT_CRAWL_PAGES, isValidPageLimit } = require("../utils/crawlPageLimit");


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
        enum: ['website', 'pdf', 'txt', 'manual', 'excel', 'csv']
    },
    name: String,
    last_crawl: Date,
    crawled_url: [],
    secure_key: String,
    max_page: {
        type: Number,
        default() {
            return this.type === "website" ? DEFAULT_CRAWL_PAGES : undefined;
        },
        validate: { validator: isValidPageLimit, message: "Invalid page limit" }
    },
    is_crawled: {
        enum: ['pending', 'crawling', 'crawled', 'failed'],
        type: String,
        default: 'pending'
    },
    is_verified: {
        type: Boolean,
        default: false
    }
}, { timestamps: true })


const knowledgeSourceModel = new mongoose.model("knowledge_source", knowledgeSourceSchema);

module.exports = knowledgeSourceModel;
