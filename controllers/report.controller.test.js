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

test("dashboard card counts chat sessions, not messages", async () => {
    const originals = {
        webhookFind: webhookLogModel.find,
        propertyCountDocuments: propertyModel.countDocuments,
        conversationAggregate: conversationModel.aggregate,
        crawlFind: crawlLogModel.find,
        crawlFindOne: crawlLogModel.findOne
    };
    const userId = "64b000000000000000000001";
    const propertyId = "64b000000000000000000002";
    let conversationPipeline;

    webhookLogModel.find = async () => [];
    propertyModel.countDocuments = async () => 1;
    conversationModel.aggregate = async (pipeline) => {
        conversationPipeline = pipeline;
        return [{ totalConversations: 3 }];
    };
    crawlLogModel.find = async () => [];
    crawlLogModel.findOne = () => ({ sort: async () => null });

    try {
        const res = createResponse();
        await ReportController.dashboardTotalCards({
            data: { id: userId },
            query: { propertyId }
        }, res);

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.conversation, 3);
        assert.ok(conversationPipeline.some(stage => stage.$count === "totalConversations"));
        assert.ok(!conversationPipeline.some(stage => stage.$unwind === "$messages"));
    } finally {
        webhookLogModel.find = originals.webhookFind;
        propertyModel.countDocuments = originals.propertyCountDocuments;
        conversationModel.aggregate = originals.conversationAggregate;
        crawlLogModel.find = originals.crawlFind;
        crawlLogModel.findOne = originals.crawlFindOne;
    }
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
        { _id: secondPropertyId }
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
            [secondPropertyId]: 2
        });
        assert.ok(conversationPipeline.some(stage => stage.$group?.count?.$sum === 1));
    } finally {
        propertyModel.find = originals.propertyFind;
        conversationModel.aggregate = originals.conversationAggregate;
    }
});
