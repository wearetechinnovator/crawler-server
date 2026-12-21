const ownedProperty = require("../utils/ownedProperty");
const webhookModel = require("../models/webhook.model");
const propertyModel = require("../models/property.model");
const userModel = require("../models/user.model");
const conversationModel = require("../models/conversation.model");
const { default: mongoose } = require("mongoose");
const crawlLogModel = require("../models/crawlLog.model");
const webhookLogModel = require("../models/webhookLog.model");
const { generateEmbedding } = require("../utils/generateEmbeding");


class ReportController {
    static async dashboardTotalCards(req, res) {
        const userId = new mongoose.Types.ObjectId(req.data.id);
        const property = await ownedProperty(req.query.propertyId, req.data.id);
        const filter = { user_id: userId, property_id: property._id };

        const [activeProperty, conversations, deliveries, crawls] = await Promise.all([
            propertyModel.countDocuments({ user_id: userId, is_del: false }),
            conversationModel.aggregate([
                { $match: { ...filter, chat_id: { $ne: "chat_bot" } } },
                { $count: "totalConversations" }
            ]),
            webhookLogModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: null,
                        total: { $sum: 1 },
                        success: { $sum: { $cond: ["$status", 1, 0] } }
                    }
                }
            ]),
            crawlLogModel.aggregate([
                { $match: filter },
                { $group: { _id: null, total: { $sum: 1 }, latest: { $max: "$createdAt" } } }
            ])
        ]);

        const { total = 0, success = 0 } = deliveries[0] || {};
        const latest = crawls[0]?.latest;
        let lastCrawlTime = null;
        if (latest) {
            const minutes = Math.floor((Date.now() - latest.getTime()) / 60000);
            const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
            const value = Math.floor(minutes / (unit === "day" ? 1440 : unit === "hour" ? 60 : 1));
            lastCrawlTime = minutes < 1 ? "just now" : `${value} ${unit}${value === 1 ? "" : "s"} ago`;
        }

        return res.status(200).json({
            activeProperty,
            conversation: conversations[0]?.totalConversations || 0,
            webhookSuccessRate: total ? Math.round(success * 100 / total) : 0,
            totalWebhookDelivery: total,
            successDelivery: success,
            failDelivery: total - success,
            totalCrawl: crawls[0]?.total || 0,
            lastCrawlTime
        });
    }

    static async webhookDeliveries(req, res) {
        const user_id = new mongoose.Types.ObjectId(req.data.id);
        const properties = await propertyModel.distinct("_id", { user_id, is_del: false });

        // Use the property recorded at delivery time, including deliveries of retired hooks.
        const totals = await webhookLogModel.aggregate([
            { $match: { user_id, property_id: { $in: properties } } },
            {
                $group: {
                    _id: { property: "$property_id", hook: "$webhook_id" },
                    count: { $sum: 1 }
                }
            }
        ]);
        const hooks = await webhookModel.find({
            user_id, _id: { $in: totals.map(row => row._id.hook) }
        }).select("webhook_name").lean();
        const names = new Map(hooks.map(hook => [String(hook._id), hook.webhook_name]));

        const data = totals.map(({ _id, count }) => ({
            property_id: _id.property,
            webhook_name: names.get(String(_id.hook)) || "Unknown webhook",
            deliveryCount: count
        }));
        return res.status(200).json({ data });
    }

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

        const user_id = new mongoose.Types.ObjectId(req.data.id);
        let propertyId;
        if (req.query.propertyId !== undefined) {
            const property = await ownedProperty(req.query.propertyId, req.data.id);
            propertyId = property._id;
        } else {
            const user = await userModel.findById(user_id).select("selected_property");
            const properties = await propertyModel.distinct("_id", { user_id, is_del: false });
            propertyId = properties.find(id => String(id) === user?.selected_property) || properties[0];
            if (!propertyId) return res.status(200).json({ data: [] });
        }

        const messages = await conversationModel.aggregate([
            { $match: { user_id, property_id: propertyId, chat_id: { $ne: "chat_bot" } } },
            { $unwind: "$messages" },
            { $match: { "messages.role": "user", "messages.content": { $type: "string" } } },
            { $project: { content: { $trim: { input: "$messages.content" } } } },
            { $group: { _id: "$content", count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } }
        ]);

        // Count repeated questions once per occurrence, but embed each distinct text only once.
        const questions = new Map();
        for (const { _id: content, count } of messages) {
            if (!content || /^(hi+|hello+|hey+|thanks|thank you|ok+|bye+)[.!?]*$/i.test(content)) continue;
            const key = content.toLowerCase().replace(/\s+/g, " ");
            const item = questions.get(key) || { question: content, count: 0, queries: [] };
            item.count += count;
            item.queries.push(content);
            questions.set(key, item);
        }

        const ranked = [...questions.values()].sort((a, b) => b.count - a.count);
        if (ranked.length < 2) return res.status(200).json({ data: ranked });

        const groups = [];
        for (const item of ranked) {
            let embedding;
            try {
                embedding = await generateEmbedding(item.question);
            } catch (error) {
                console.warn("Query grouping unavailable:", error.message);
                return res.status(200).json({ data: ranked, grouping: "exact" });
            }

            let best = null, bestScore = 0;
            for (const group of groups) {
                const score = cosineSimilarity(embedding, group.embedding);
                if (score > bestScore) {
                    best = group;
                    bestScore = score;
                }
            }

            if (best && bestScore >= 0.70) {
                const total = best.count + item.count;
                best.embedding = best.embedding.map((v, i) =>
                    (v * best.count + embedding[i] * item.count) / total
                );
                best.count = total;
                best.queries.push(...item.queries);
            } else {
                groups.push({ ...item, queries: [...item.queries], embedding });
            }
        }

        const result = groups.sort((a, b) => b.count - a.count)
            .map(({ question, queries, count }) => ({ question, queries, count }));
        return res.status(200).json({ data: result });
    }

    static async conversationTrande(req, res) {
        const data = req.data //from auth middleware;

        const properties = await propertyModel.find({
            is_del: false,
            user_id: new mongoose.Types.ObjectId(data.id)
        });

        const propertiesIds = properties.map(p => p._id);

        const conversationCounts = await conversationModel.aggregate([
            {
                $match: {
                    user_id: new mongoose.Types.ObjectId(data.id),
                    property_id: { $in: propertiesIds },
                    chat_id: { $ne: "chat_bot" }
                }
            },
            {
                $group: {
                    _id: "$property_id",
                    count: { $sum: 1 }
                }
            }
        ]);

        const counts = new Map(conversationCounts.map(row => [String(row._id), row.count]));
        const dataByProperty = Object.fromEntries(properties.map(p => [p._id, counts.get(String(p._id)) || 0]));
        return res.status(200).json({ data: dataByProperty });

    }
}

module.exports = ReportController;
