const eventEmitter = require('./event');
const propertyModel = require("../models/property.model");
const crawlLogModel = require("../models/crawlLog.model");
const knowledgeSourceModel = require("../models/knowledgeSource.model");


eventEmitter.on("crawlStatus-log", async ({ crawlStatus, data }) => {
    try {
        const logData = {
            user_id: data.userId,
            property_id: data.propertyId,
            website_url: data.url,
            type: data.type
        }

        if (crawlStatus) {
            logData.crawl_status = "crawled";
        } else {
            logData.crawl_status = "failed";
        }

        // Create Log;
        await crawlLogModel.create(logData);

        // Update Knowledge Source Status and store all crawled URLs;
        await knowledgeSourceModel.updateOne({ _id: data.knowledgeId }, {
            $set: { is_crawled: logData.crawl_status, crawled_url: data.crawledUrl }
        })

    } catch (err) {
        console.log("[*]Chat Save Error: ", err)
    }
})