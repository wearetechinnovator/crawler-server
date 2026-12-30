const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mongo: { MongoClient, ObjectId }, modelNames, model } = require("mongoose");
const migrate = require("../scripts/migratePropertyOwnership");
const Property = require("../models/property.model");
const Conversation = require("../models/conversation.model");
const Equalizer = require("../models/customEqualizer.model");
const Transfer = require("../models/propertyTransfer.model");

test("only properties store ownership, invitations retain the two parties", () => {
    assert.ok(Property.schema.path("user_id"));
    assert.ok(Transfer.schema.path("sender_user_id"));
    assert.ok(Transfer.schema.path("receiver_user_id"));
    for (const name of modelNames()) {
        const schema = model(name).schema;
        if (schema.path("property_id")) assert.equal(schema.path("user_id"), undefined, name);
    }
});

test("ownership migration checks conflicts, preserves data and replaces only old unique indexes", {
    skip: !process.env.TRANSFER_TEST_MONGO_PORT
}, async t => {
    const port = Number(process.env.TRANSFER_TEST_MONGO_PORT);
    const client = new MongoClient("mongodb://127.0.0.1:" + port, { serverSelectionTimeoutMS: 5000 });
    const db = client.db("ownership_test_" + randomUUID());
    t.after(async () => {
        try { await db.dropDatabase(); } finally { await client.close(); }
    });
    const property_id = new ObjectId();
    const user_id = new ObjectId();
    const properties = db.collection(Property.collection.name);
    const chats = db.collection(Conversation.collection.name);
    const presets = db.collection(Equalizer.collection.name);
    await properties.insertOne({ _id: property_id, user_id });
    const chat = { property_id, user_id, chat_id: "session", messages: [{ content: "Hi" }] };
    await chats.insertOne(chat);
    const oldIndex = await chats.createIndex({ user_id: 1, property_id: 1, chat_id: 1 }, {
        unique: true, partialFilterExpression: { chat_id: { $type: "string" } }
    });
    const unrelated = await chats.createIndex({ chat_id: 1 });
    await presets.insertOne({ property_id, user_id: new ObjectId(), equalizer_name: "Friendly" });
    await assert.rejects(migrate(db, true), /conflicting owner/);
    assert.ok(await chats.findOne({ user_id }));
    await presets.updateOne({ property_id }, { $set: { user_id } });
    const preview = await migrate(db);
    assert.equal(preview[chats.collectionName], 1);
    assert.equal(Object.keys(preview).length, 10);
    assert.ok(await chats.findOne({ user_id }));
    assert.ok(await chats.indexExists(oldIndex));
    await chats.insertOne({ property_id, chat_id: "session" });
    await assert.rejects(migrate(db, true), /Duplicate keys/);
    await chats.deleteOne({ user_id: { $exists: false } });
    await migrate(db, true);
    assert.ok(await properties.findOne({ _id: property_id, user_id }));
    assert.equal((await chats.findOne({ property_id })).user_id, undefined);
    assert.deepEqual((await chats.findOne({ property_id })).messages, chat.messages);
    assert.equal(await chats.indexExists(oldIndex), false);
    assert.ok(await chats.indexExists(unrelated));
    await assert.rejects(chats.insertOne({ property_id, chat_id: "session" }), { code: 11000 });
    await assert.rejects(presets.insertOne({ property_id, equalizer_name: "Friendly" }), { code: 11000 });
    await chats.insertMany([{ property_id }, { property_id }]);
    assert.ok(Object.values(await migrate(db, true)).every(count => count === 0));
});
