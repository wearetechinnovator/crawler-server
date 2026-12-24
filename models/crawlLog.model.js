const mongoose = require("mongoose");


const crawlLogSchema = new mongoose.Schema({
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
    website_url: String,
    crawl_status: {
        enum: ['crawled', 'failed'],
        type: String,
    },
}, { timestamps: true });

const crawlLogModel = new mongoose.model("crawl_logs", crawlLogSchema)

module.exports = crawlLogModel;