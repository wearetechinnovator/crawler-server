const eventEmitter = require('./event');
const propertyModel = require("../models/property.model");
const crawlLogModel = require("../models/crawlLog.model");


eventEmitter.on("crawlStatus-log", async ({ crawlStatus, data }) => {
    try {
        if (crawlStatus) {
            await propertyModel.updateOne({ website_url: data.url }, {
                $set: {
                    is_crawled: 'crawled',
                    total_endpoints: data.count
                }
            });

            await crawlLogModel.create({
                user_id: data.userId,
                property_id: data.propertyId,
                website_url: data.url,
                crawl_status: "crawled"
            })
        }

        else {
            await propertyModel.updateOne({ website_url: data.url }, {
                $set: {
                    is_crawled: 'failed'
                }
            });

            await crawlLogModel.create({
                user_id: data.userId,
                property_id: data.propertyId,
                website_url: data.url,
                crawl_status: "failed"
            })
        }
    } catch (er) {
        console.log("[*]Chat Save Error: ", err)
    }
})