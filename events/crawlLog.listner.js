const crawlLogModel = require("../models/crawlLog.model");
const knowledgeSourceModel = require("../models/knowledgeSource.model");

module.exports = async function recordCrawl(success, data) {
    const status = success ? "crawled" : "failed";
    const changes = { is_crawled: status };
    if (success) {
        changes.last_crawl = new Date();
        changes.crawled_url = data.crawledUrl;
    }
    await knowledgeSourceModel.updateOne({
        _id: data.knowledgeId, user_id: data.userId, property_id: data.propertyId
    }, { $set: changes });
    try {
        await crawlLogModel.create({
            user_id: data.userId, property_id: data.propertyId, website_url: data.url,
            type: data.type, crawl_status: status
        });
    } catch (error) {
        console.error("Failed to record crawl log", error.message);
    }
};
