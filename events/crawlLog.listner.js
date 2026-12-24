const crawlLogModel = require("../models/crawlLog.model");
const knowledgeSourceModel = require("../models/knowledgeSource.model");

module.exports = async function recordCrawl(success, data, stalledJobTimestamp) {
    const status = success ? "crawled" : "failed";
    const changes = { is_crawled: status };

    if (success) {
        changes.last_crawl = new Date();
        changes.crawled_url = data.crawledUrl;
    }

    const filter = {
        _id: data.knowledgeId, user_id: data.userId, property_id: data.propertyId
    };

    if (stalledJobTimestamp !== undefined) {
        // The source is marked crawling before enqueue. Never overwrite a
        // completed crawl or a later retry while replaying a failure event.
        filter.is_crawled = "crawling";
        filter.updatedAt = { $lte: new Date(stalledJobTimestamp) };
    }

    const result = await knowledgeSourceModel.updateOne(filter, { $set: changes });

    if (!result.matchedCount) return false;

    try {
        await crawlLogModel.create({
            user_id: data.userId, property_id: data.propertyId, website_url: data.url,
            type: data.type, crawl_status: status
        });
    } catch (error) {
        console.error("Failed to record crawl log", error.message);
    }
    
    return true;
};
