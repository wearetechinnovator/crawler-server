const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");
const conversationModel = require("../models/conversation.model");
const { default: mongoose } = require("mongoose");
const crawlLogModel = require("../models/crawlLog.model");
const webhookLogModel = require("../models/webhookLog.model")


class ReportController {
    static async dashboardTotalCards(req, res) {
        const data = req.data; // from auth middleware;
        const { propertyId } = req.query;


        // Get all logs
        const hookLogs = await webhookLogModel.find({
            user_id: new mongoose.Types.ObjectId(data.id),
            property_id: new mongoose.Types.ObjectId(propertyId)
        })


        let { totalDelivery, successDelivery, failDelivery } = hookLogs.reduce((acc, i) => {
            if (i.status) acc.successDelivery += 1;
            if (!i.status) acc.failDelivery += 1;
            acc.totalDelivery += 1;

            return acc;
        }, { totalDelivery: 0, successDelivery: 0, failDelivery: 0 })

        const successPercentage = totalDelivery
            ? Math.round((successDelivery / totalDelivery) * 100)
            : 0;



        // Get Active Properties; &
        // Get total conversations across all property;
        const [properties, conversationMessageCount] = await Promise.all([
            await propertyModel.countDocuments({
                user_id: new mongoose.Types.ObjectId(data.id),
                is_del: false,
            }),

            await conversationModel.aggregate([
                {
                    $match: {
                        user_id: new mongoose.Types.ObjectId(data.id),
                        property_id: new mongoose.Types.ObjectId(propertyId)
                    }
                },
                {
                    $unwind: "$messages"
                },
                {
                    $count: "totalMessages"
                }
            ])
        ])

        // Get Total Crawl;
        const crawlLog = await crawlLogModel.find({
            user_id: new mongoose.Types.ObjectId(data.id),
            property_id: new mongoose.Types.ObjectId(propertyId)
        })

        const lastCrawl = await crawlLogModel.findOne({
            user_id: data.id,
            property_id: new mongoose.Types.ObjectId(propertyId)
        }).sort({ createdAt: -1 });

        let lastCrawlAgo = null;

        if (lastCrawl) {
            const diff = Date.now() - new Date(lastCrawl.createdAt).getTime();

            const minutes = Math.floor(diff / (1000 * 60));
            const hours = Math.floor(diff / (1000 * 60 * 60));
            const days = Math.floor(diff / (1000 * 60 * 60 * 24));

            if (days > 0) {
                lastCrawlAgo = `${days} day${days > 1 ? "s" : ""} ago`;
            } else if (hours > 0) {
                lastCrawlAgo = `${hours} hour${hours > 1 ? "s" : ""} ago`;
            } else {
                lastCrawlAgo = `${minutes} minute${minutes > 1 ? "s" : ""} ago`;
            }
        }



        return res.status(200).json({
            activeProperty: properties,
            conversation: conversationMessageCount[0]?.totalMessages || 0,
            webhookSuccessRate: successPercentage,
            totalWebhookDelivery: totalDelivery,
            successDelivery: successDelivery,
            failDelivery: failDelivery,
            totalCrawl: crawlLog.length || 0,
            lastCrawlTime: lastCrawlAgo
        })

    }

    static async popularQuries(req, res) {
        const data = req.data; // from auth middleware;

        const properties = await propertyModel.find({
            is_del: false,
            is_verified: true,
            user_id: new mongoose.Types.ObjectId(data.id)
        });

        const propertiesIds = properties.map(p => p._id);

        const popularQuiry = await conversationModel.aggregate([
            {
                $match: {
                    property_id: {
                        $in: propertiesIds
                    },
                    "messages.role": "user",
                    "messages.content": {
                        $nin: ["", null]
                    }
                }
            },
            {
                $unwind: "$messages"
            },
            {
                $match: {
                    "messages.role": "user"
                }
            },
            {
                $group: {
                    _id: {
                        $toLower: {
                            $trim: {
                                input: "$messages.content"
                            }
                        }
                    },
                    count: {
                        $sum: 1
                    }
                }
            },
            {
                $sort: {
                    count: -1
                }
            },
            {
                $limit: 10
            }
        ])

        res.status(200).json({ data: popularQuiry })
    }

    static async conversationTrande(req, res) {
        const { date } = req.query;
        const data = req.data //from auth middleware;

        const properties = await propertyModel.find({
            is_del: false,
            is_verified: true,
            user_id: new mongoose.Types.ObjectId(data.id)
        });

        const propertiesIds = properties.map(p => p._id);

        const getConversations = await conversationModel.find({
            user_id: data.id,
            property_id: {
                $in: propertiesIds
            }
        });

        const trandeData = getConversations.reduce((acc, i) => {
            acc[i.property_id] = i.messages.length;
            return acc;
        }, {})


        return res.status(200).json({ data: trandeData })

    }
}

module.exports = ReportController;