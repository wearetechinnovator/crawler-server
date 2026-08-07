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
        const propertyData = {}


        if (crawlStatus) {
            propertyData.is_crawled = "crawled";
            propertyData.total_endpoints = data.count;

            logData.crawl_status = "crawled";
        } else {
            propertyData.is_crawled = "failed";
            logData.crawl_status = "failed";
        }

        await propertyModel.updateOne({ _id: data.propertyId }, { $set: propertyData });

        await crawlLogModel.create(logData);

        await knowledgeSourceModel.updateOne({ _id: data.knowledgeSourceModel }, {
            $set: { is_crawled: "crawled" }
        })

    } catch (er) {
        console.log("[*]Chat Save Error: ", err)
    }
})