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

test("webhook submission reports unsuccessful deliveries and sends one bearer prefix", async t => {
    const hookId = "64b000000000000000000002";
    const hook = {
        _id: hookId, webhook_url: "https://8.8.8.8/submit", http_method: "post",
        payload_format: "json", authentication_type: "bearer_token", secret_token: "Bearer example",
        payload: [{ field_name: "name", type: "text", is_required: "yes" }]
    };
    t.mock.method(propertyModel, "findOne", () => ({ select: async () => ({ _id: "property" }) }));
    t.mock.method(webhookModel, "findOne", () => ({ lean: async () => hook }));
    const request = t.mock.method(require("axios"), "request", async () => ({ status: 503 }));
    const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
    const req = { body: { hookId, apiKey: "test", result: { name: "Visitor" } } };
    await WebHookController.callWebhook(req, res);
    assert.equal(res.code, 502);
    assert.ok(res.body.err);
    assert.equal(request.mock.calls[0].arguments[0].headers.Authorization, "Bearer example");
    request.mock.mockImplementation(async () => ({ status: 204 }));
    await WebHookController.callWebhook(req, res);
    assert.equal(res.code, 200);
    assert.ok(res.body.msg);
    request.mock.mockImplementation(async () => { throw Object.assign(new Error(), { code: "ETIMEDOUT" }); });
    await WebHookController.callWebhook(req, res);
    assert.equal(res.code, 504);
});
