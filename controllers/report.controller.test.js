const assert = require("node:assert/strict");
const test = require("node:test");
const conversationModel = require("../models/conversation.model");
const crawlLogModel = require("../models/crawlLog.model");
const propertyModel = require("../models/property.model");
const webhookLogModel = require("../models/webhookLog.model");
const ReportController = require("./report.controller");

const createResponse = () => ({
    statusCode: null,
    body: null,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

test("dashboard counts sessions, excludes preview chats and handles empty logs", async t => {
    const userId = "64b000000000000000000001";
    const propertyId = "64b000000000000000000002";
    const req = { data: { id: userId }, query: { propertyId } };
    const res = createResponse();
    t.mock.method(propertyModel, "exists", async () => ({ _id: propertyId }));
    t.mock.method(propertyModel, "countDocuments", async () => 1);
    const sessions = t.mock.method(conversationModel, "aggregate", async () => [{ totalConversations: 3 }]);
    t.mock.method(webhookLogModel, "aggregate", async () => []);
    t.mock.method(crawlLogModel, "aggregate", async () => []);

    await ReportController.dashboardTotalCards(req, res);
    const [pipeline] = sessions.mock.calls[0].arguments;
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.conversation, 3);
    assert.equal(res.body.totalWebhookDelivery, 0);
    assert.equal(res.body.webhookSuccessRate, 0);
    assert.equal(res.body.totalCrawl, 0);
    assert.equal(res.body.lastCrawlTime, null);
    assert.deepEqual(pipeline[0].$match.chat_id, { $ne: "chat_bot" });
    assert.ok(pipeline.some(stage => stage.$count === "totalConversations"));
    assert.ok(!pipeline.some(stage => stage.$unwind === "$messages"));
    await assert.rejects(ReportController.dashboardTotalCards({ data: req.data, query: {} }, res), { status: 400 });
});

test("conversation chart counts all chat sessions for each property", async () => {
    const originals = {
        propertyFind: propertyModel.find,
        conversationAggregate: conversationModel.aggregate
    };
    const userId = "64b000000000000000000001";
    const firstPropertyId = "64b000000000000000000002";
    const secondPropertyId = "64b000000000000000000003";
    let conversationPipeline;

    propertyModel.find = async () => [
        { _id: firstPropertyId },
        { _id: secondPropertyId },
        { _id: "empty" }
    ];
    conversationModel.aggregate = async (pipeline) => {
        conversationPipeline = pipeline;
        return [
            { _id: { toString: () => firstPropertyId }, count: 4 },
            { _id: { toString: () => secondPropertyId }, count: 2 }
        ];
    };

    try {
        const res = createResponse();
        await ReportController.conversationTrande({
            data: { id: userId },
            query: {}
        }, res);

        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.data, {
            [firstPropertyId]: 4,
            [secondPropertyId]: 2,
            empty: 0
        });
        assert.ok(conversationPipeline.some(stage => stage.$group?.count?.$sum === 1));
    } finally {
        propertyModel.find = originals.propertyFind;
        conversationModel.aggregate = originals.conversationAggregate;
    }
});

test("dashboard reports agree across properties, retired hooks, and historical logs", {
    skip: !process.env.CHAT_TEST_MONGO_PORT
}, async t => {
    const mongoose = require("mongoose");
    const { randomUUID } = require("node:crypto");
    const Properties = require("./property.controller");
    const Webhooks = require("./webhook.controller");
    const Hook = require("../models/webhook.model");
    const dbName = "quanto_reports_test_" + randomUUID();
    t.after(async () => {
        if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    const port = Number(process.env.CHAT_TEST_MONGO_PORT);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535 && port !== 27017);
    await mongoose.connect("mongodb://127.0.0.1:" + port + "/" + dbName, { serverSelectionTimeoutMS: 3000 });

    const user_id = new mongoose.Types.ObjectId();
    const foreign = new mongoose.Types.ObjectId();
    const [a, b, deleted, other] = await propertyModel.create([
        { user_id, name: "Shop" }, { user_id, name: "Blog" },
        { user_id, is_del: true }, { user_id: foreign }
    ]);
    const data = { id: String(user_id) };
    const request = property => ({ data, query: { propertyId: String(property._id) } });
    const res = createResponse();
    const filter = { property_id: a._id };
    const [live, retired] = await Hook.create([
        { ...filter, webhook_name: "Orders" },
        { ...filter, webhook_name: "Orders", is_del: true }
    ]);
    const log = { ...filter, webhook_id: live._id, status: true };
    await webhookLogModel.create([
        { ...log, createdAt: new Date("2025-06-30") },
        { ...log, webhook_id: retired._id, createdAt: new Date("2025-01-01") },
        { ...log, status: false, createdAt: new Date("2025-02-01") },
        { ...log, property_id: deleted._id },
        { ...log, property_id: other._id }
    ]);
    await crawlLogModel.create([
        { ...filter, crawl_status: "crawled", createdAt: new Date("2025-01-01") },
        { ...filter, crawl_status: "failed", createdAt: new Date(Date.now() - 7200000) },
        { ...filter, property_id: other._id, crawl_status: "crawled" }
    ]);
    const messages = [
        { role: "user", content: "Price?" }, { role: "user", content: " PRICE? " },
        { role: "user", content: "Hello!" }, { role: "bot", content: "Reply" }
    ];
    await conversationModel.create([
        { ...filter, chat_id: "session", messages },
        { ...filter, chat_id: "chat_bot", messages },
        { ...filter, property_id: other._id, chat_id: "foreign", messages },
        { ...filter, property_id: deleted._id, chat_id: "deleted", messages }
    ]);

    await ReportController.dashboardTotalCards(request(a), res);
    assert.deepEqual(res.body, {
        activeProperty: 2, totalCrawl: 2, lastCrawlTime: "2 hours ago", conversation: 1,
        totalWebhookDelivery: 3, successDelivery: 2, failDelivery: 1, webhookSuccessRate: 67
    });
    await ReportController.dashboardTotalCards(request(b), res);
    assert.equal(res.body.conversation, 0);
    assert.equal(res.body.totalWebhookDelivery, 0);
    assert.equal(res.body.lastCrawlTime, null);
    await ReportController.conversationTrande({ data }, res);
    assert.deepEqual(res.body.data, { [a._id]: 1, [b._id]: 0 });
    await ReportController.popularQuries(request(a), res);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].count, 2);
    await ReportController.popularQuries(request(b), res);
    assert.deepEqual(res.body.data, []);
    await assert.rejects(ReportController.popularQuries(request(other), res), { status: 404 });
    await assert.rejects(ReportController.dashboardTotalCards(request(deleted), res), { status: 404 });

    await Properties.getAllProperties({ data }, res);
    assert.equal(res.body.data.find(p => p.name === "Shop").last_crawl.lastCrawl.crawl_status, "failed");
    assert.equal(res.body.data.find(p => p.name === "Blog").last_crawl, undefined);
    await ReportController.webhookDeliveries({ data }, res);
    assert.equal(res.body.data.reduce((sum, row) => sum + row.deliveryCount, 0), 3);
    assert.ok(res.body.data.every(row => row.webhook_name === "Orders" && String(row.property_id) === String(a._id)));
    await Webhooks.getAllLog(request(a), res);
    assert.equal(res.body.data.length, 3);
    assert.equal(res.body.data[0].createdAt.toISOString().slice(0, 10), "2025-06-30");
    assert.equal(res.body.data[0].webhook_id.webhook_name, "Orders");
    await Webhooks.getAllLog(request(b), res);
    assert.deepEqual(res.body.data, []);
});
