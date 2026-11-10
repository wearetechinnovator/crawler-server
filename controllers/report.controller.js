const ApiError = require("../utils/ApiError");
const propertyModel = require("../models/property.model");
const userModel = require("../models/user.model");
const conversationModel = require("../models/conversation.model");
const { default: mongoose } = require("mongoose");
const crawlLogModel = require("../models/crawlLog.model");
const webhookLogModel = require("../models/webhookLog.model");
const { generateEmbedding } = require("../utils/generateEmbeding");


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

    // static async popularQuries(req, res) {
    //     const data = req.data; // from auth middleware;

    //     const properties = await propertyModel.find({
    //         is_del: false,
    //         user_id: new mongoose.Types.ObjectId(data.id)
    //     });

    //     const propertiesIds = properties.map(p => p._id);

    //     const popularQuiry = await conversationModel.aggregate([
    //         {
    //             $match: {
    //                 property_id: {
    //                     $in: propertiesIds
    //                 },
    //                 "messages.role": "user",
    //                 "messages.content": {
    //                     $nin: ["", null]
    //                 }
    //             }
    //         },
    //         {
    //             $unwind: "$messages"
    //         },
    //         {
    //             $match: {
    //                 "messages.role": "user"
    //             }
    //         },
    //         {
    //             $group: {
    //                 _id: {
    //                     $toLower: {
    //                         $trim: {
    //                             input: "$messages.content"
    //                         }
    //                     }
    //                 },
    //                 count: {
    //                     $sum: 1
    //                 }
    //             }
    //         },
    //         {
    //             $sort: {
    //                 count: -1
    //             }
    //         },
    //         {
    //             $limit: 10
    //         }
    //     ])

    //     res.status(200).json({ data: popularQuiry })
    // }

    static async popularQuries(req, res) {
        function cosineSimilarity(a, b) {
            let dot = 0, na = 0, nb = 0;
            for (let i = 0; i < a.length; i++) {
                dot += a[i] * b[i];
                na += a[i] * a[i];
                nb += b[i] * b[i];
            }
            return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
        }

        function groupQueries(messages, threshold = 0.70) {
            const groups = [];

            for (const message of messages) {
                let best = null, bestScore = 0;

                // pick the BEST matching group, not the first one
                for (const group of groups) {
                    const score = cosineSimilarity(message.embedding, group.embedding);
                    if (score > bestScore) { bestScore = score; best = group; }
                }

                if (best && bestScore >= threshold) {
                    // move centroid toward the new member
                    best.embedding = best.embedding.map(
                        (v, i) => (v * best.count + message.embedding[i]) / (best.count + 1)
                    );
                    best.count++;
                    best.queries.push(message.content);
                } else {
                    groups.push({
                        question: message.content,
                        embedding: [...message.embedding],
                        count: 1,
                        queries: [message.content]
                    });
                }
            }

            return groups.sort((a, b) => b.count - a.count);
        }
        
        try {
            const data = req.data;

            // 1. Get user's properties;
            const properties = await propertyModel.find({
                is_del: false,
                user_id: new mongoose.Types.ObjectId(data.id)
            }).select("_id");

            if (!properties.length) {
                return res.status(404).json({ message: "No property found", data: [] });
            }

            // 2. Validate selected property
            const userData = await userModel.findById(data.id).select("selected_property");

            const selectedProperty = properties.find(
                p => p._id.toString() === userData?.selected_property?.toString()
            );

            const propertyId = selectedProperty ? selectedProperty._id : properties[0]._id;

            // 3. Get user messages
            const conversations = await conversationModel.aggregate([
                { $match: { property_id: propertyId } },
                { $unwind: "$messages" },
                {
                    $match: {
                        "messages.role": "user",
                        "messages.content": { $type: "string", $nin: ["", null] }
                    }
                },
                {
                    $project: {
                        _id: "$messages._id",
                        conversation_id: "$_id",
                        content: "$messages.content",
                        createdAt: "$messages.createdAt",
                        property_id: "$property_id"
                    }
                }
            ]);

            // 4. Filter unnecessary messages
            const filteredMessages = conversations.filter(message => {
                const content = message.content.trim();
                if (content.length < 5) return false;
                return !/^(hi+|hello+|hey+|thanks|thank you|ok+|bye+)$/i.test(content);
            });

            // 5. Generate embeddings (same input_type for all messages)
            const embeddedMessages = [];
            for (const message of filteredMessages) {
                const embedding = await generateEmbedding(message.content);
                embeddedMessages.push({ ...message, embedding });
            }

            // 6. Group similar queries
            const popularQueries = groupQueries(embeddedMessages, 0.70);

            // 7. Remove embeddings before sending response
            const result = popularQueries.map(({ embedding, ...group }) => ({
                ...group,
                queries: [...new Set(group.queries)]
            }));

            return res.status(200).json({ data: result });

        } catch (error) {
            console.error("Popular Queries Error:", error);
            return res.status(500).json({ message: "Something went wrong" });
        }
    }


    static async conversationTrande(req, res) {
        const { date } = req.query;
        const data = req.data //from auth middleware;

        const properties = await propertyModel.find({
            is_del: false,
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