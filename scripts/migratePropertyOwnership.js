// Run from server with API and workers stopped. The default mode only inspects data.
const { MongoClient } = require("mongoose").mongo;
const Property = require("../models/property.model");
const Transfer = require("../models/propertyTransfer.model");
const Conversation = require("../models/conversation.model");
const Equalizer = require("../models/customEqualizer.model");

const children = [
    Conversation, Equalizer,
    require("../models/agents.model"),
    require("../models/crawlLog.model"),
    require("../models/knowledgeSource.model"),
    require("../models/masterSearch.model"),
    require("../models/propertySetting.model"),
    require("../models/webhook.model"),
    require("../models/webhookLog.model"),
    require("../models/widgetSettings.model")
];

async function migrate(db, apply = false) {
    const properties = Property.collection.name;
    const legacy = { user_id: { $exists: true } };
    const counts = {};
    const replacements = [];
    if (await db.collection(properties).findOne({ transfer_request_id: { $ne: null } }) ||
        await db.collection(Transfer.collection.name).findOne({ status: "processing" })) {
        throw new Error("Finish interrupted transfers before migrating.");
    }

    // Do all checks before the first write. Never silently reassign conflicting records.
    for (const model of children) {
        const name = model.collection.name;
        const collection = db.collection(name);
        counts[name] = await collection.countDocuments(legacy);
        const invalid = await collection.aggregate([
            { $project: { property_id: 1, user_id: 1 } },
            { $lookup: { from: properties, localField: "property_id", foreignField: "_id", as: "property" } },
            { $set: { owner: { $first: "$property.user_id" } } },
            { $match: { $or: [
                { owner: null },
                { user_id: { $exists: true }, $expr: { $ne: ["$user_id", "$owner"] } }
            ] } },
            { $limit: 1 }
        ]).next();
        if (invalid) throw new Error("Missing property or conflicting owner in " + name + " at " + invalid._id);

        if (model !== Conversation && model !== Equalizer) continue;
        const [key, options] = model.schema.indexes().find(([, opts]) => opts.unique);
        const duplicate = await collection.aggregate([
            { $match: options.partialFilterExpression || {} },
            { $group: {
                _id: Object.fromEntries(Object.keys(key).map(field => [field, "$" + field])),
                count: { $sum: 1 }
            } },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 }
        ], { allowDiskUse: true }).next();
        if (duplicate) throw new Error("Duplicate keys in " + name + " for property " + duplicate._id.property_id);
        replacements.push({ collection, key, options });
    }
    if (!apply) return counts;

    // Build both unique constraints before retiring their old owner-based equivalents.
    for (const { collection, key, options } of replacements) {
        await collection.createIndex(key, options);
    }
    for (const { collection, key } of replacements) {
        const oldKey = JSON.stringify({ user_id: 1, ...key });
        for (const index of await collection.indexes()) {
            if (index.unique && JSON.stringify(index.key) === oldKey) await collection.dropIndex(index.name);
        }
    }
    for (const [name, count] of Object.entries(counts)) {
        if (count) await db.collection(name).updateMany(legacy, { $unset: { user_id: 1 } });
    }
    return counts;
}

async function main() {
    require("dotenv").config();
    const apply = process.argv.includes("--apply");
    if (!process.env.MONGO_URI) throw new Error("Set MONGO_URI first.");
    // Use the native client so a preview cannot trigger Mongoose auto-indexing.
    const client = new MongoClient(process.env.MONGO_URI);
    try {
        const db = client.db();
        console.log(apply ? "Applying migration to" : "Preview only for", db.databaseName);
        console.table(await migrate(db, apply));
    } finally {
        await client.close();
    }
}

if (require.main === module) main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

module.exports = migrate;
