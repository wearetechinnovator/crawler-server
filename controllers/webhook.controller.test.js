const assert = require("node:assert/strict");
const test = require("node:test");
const propertyModel = require("../models/property.model");
const webhookModel = require("../models/webhook.model");
const WebHookController = require("./webhook.controller");

test("public webhook submission resolves the stored hook in the API-key property", async () => {
    const originalPropertyFindOne = propertyModel.findOne;
    const originalWebhookFindOne = webhookModel.findOne;
    const propertyId = "64b000000000000000000001";
    let propertyFilter;
    let webhookFilter;

    propertyModel.findOne = (filter) => {
        propertyFilter = filter;
        return {
            select: async () => ({ _id: propertyId })
        };
    };
    webhookModel.findOne = (filter) => {
        webhookFilter = filter;
        return {
            lean: async () => null
        };
    };

    try {
        const res = {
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
        };

        await WebHookController.callWebhook({
            body: {
                apiKey: "public-widget-key",
                hookId: "64b000000000000000000002",
                hook: { webhook_url: "https://caller-controlled.example" },
                result: { name: "Visitor" }
            }
        }, res);

        assert.deepEqual(propertyFilter, {
            public_key: "public-widget-key",
            is_del: false
        });
        assert.deepEqual(webhookFilter, {
            _id: "64b000000000000000000002",
            property_id: propertyId,
            status: "true",
            is_del: false
        });
        assert.equal(res.statusCode, 404);
        assert.deepEqual(res.body, { err: "Webhook is unavailable" });
    } finally {
        propertyModel.findOne = originalPropertyFindOne;
        webhookModel.findOne = originalWebhookFindOne;
    }
});
