const assert = require("node:assert/strict");
const test = require("node:test");
const propertyModel = require("../models/property.model");
const webhookModel = require("../models/webhook.model");
const leadInboxModel = require("../models/leadInbox.model");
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

const webhookLogModel = require("../models/webhookLog.model");
const userId = "64b000000000000000000001";
const propertyId = "64b000000000000000000002";
const hookId = "64b000000000000000000003";
const response = () => ({
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; }
});

test("inbox forms can be created and edited without an external endpoint or mapping", async t => {
    t.mock.method(propertyModel, "exists", async () => ({ _id: propertyId }));
    t.mock.method(webhookModel, "findOne", async () => ({ property_id: propertyId }));
    t.mock.method(webhookModel, "exists", async () => false);
    const create = t.mock.method(webhookModel, "create", async data => data);
    const update = t.mock.method(webhookModel, "updateOne", async () => ({ matchedCount: 1 }));
    const req = {
        data: { id: userId },
        body: {
            id: hookId, propertyId, webhook_name: "Contact", description: "Contact form",
            data_destination: "inbox", is_mapped: true, authentication_type: "signature",
            payload: [{ field_name: "name", field_label: "Name", placeholder: "Your name" }]
        }
    };
    await WebHookController.addHook(req, response());
    await WebHookController.updateHook(req, response());
    for (const settings of [create.mock.calls[0].arguments[0], update.mock.calls[0].arguments[1].$set]) {
        assert.equal(settings.data_destination, "inbox");
        assert.equal(settings.webhook_url, "");
        assert.equal(settings.is_mapped, false);
    }
});

test("inbox submissions validate fields, preserve file metadata and never attempt external delivery", async t => {
    const hook = {
        _id: hookId, data_destination: "inbox", webhook_url: "https://8.8.8.8/test",
        http_method: "post", payload_format: "json",
        payload: [
            { field_name: "name", field_label: "Name", type: "text", is_required: "yes" },
            { field_name: "days", type: "checkbox", set_of_value: ["Mon\nTue"] },
            { field_name: "photo", type: "file", file_type: "png" }
        ]
    };
    t.mock.method(propertyModel, "findOne", () => ({ select: async () => ({ _id: propertyId }) }));
    t.mock.method(webhookModel, "findOne", () => ({ lean: async () => hook }));
    const save = t.mock.method(leadInboxModel, "create", async () => ({}));
    const request = t.mock.method(require("axios"), "request", async () => ({ status: 200 }));
    const submit = async result => {
        const res = response();
        await WebHookController.callWebhook({
            body: { apiKey: "test", hookId, data_destination: "extranal", property_id: userId, result }
        }, res);
        return res;
    };
    assert.equal((await submit({})).code, 422);
    assert.equal((await submit({ name: "Visitor", days: ["Wed"] })).code, 422);
    assert.equal(save.mock.callCount(), 0);
    const fields = {
        name: "Visitor", days: ["Mon", "Tue"],
        photo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        photo_name: "test.png", photo_mimetype: "image/png", photo_ext: "png"
    };
    const res = await submit({ ...fields, unconfigured: "ignore" });
    assert.equal(res.code, 200);
    assert.ok(res.body.msg);
    assert.equal(save.mock.callCount(), 1);
    assert.deepEqual(save.mock.calls[0].arguments[0], {
        property_id: propertyId, webhook_id: hookId, lead_data: JSON.stringify(fields)
    });

    save.mock.mockImplementation(async () => { throw new Error("Database unavailable"); });
    const failure = await submit({ name: "Visitor" });
    assert.equal(failure.code, 500);
    assert.ok(failure.body.err);
    assert.equal(request.mock.callCount(), 0);

    hook.data_destination = "extranal";
    const external = response();
    await WebHookController.callWebhook({
        body: { apiKey: "test", hookId, data_destination: "inbox", result: { name: "Visitor" } }
    }, external);
    assert.equal(external.code, 200);
    assert.equal(request.mock.callCount(), 1);
    assert.equal(save.mock.callCount(), 2);
});

test("add and edit reject broken payload, header, URL and mapping settings", async t => {
    t.mock.method(propertyModel, "exists", async () => ({ _id: propertyId }));
    t.mock.method(webhookModel, "findOne", async () => ({ property_id: propertyId }));
    const field = { field_name: "slot", field_label: "Slot", placeholder: "When?", type: "time" };
    const body = {
        id: hookId, propertyId, webhook_name: "Booking", description: "Book a slot",
        webhook_url: "https://example.com", payload: [field]
    };
    for (const invalid of [
        { payload: [field, field] },
        { payload: [{ ...field, min_time: "18:00", max_time: "09:00" }] },
        { header: [{ header_name: "X-Test", header_value: " " }] },
        { webhook_url: "http://example.com" },
        { is_mapped: true, user_raw_payload: "{}", mapped_json: "null" }
    ]) {
        const req = { data: { id: userId }, body: { ...body, ...invalid } };
        await assert.rejects(WebHookController.addHook(req, response()), { status: 400 });
        await assert.rejects(WebHookController.updateHook(req, response()), { status: 400 });
    }
});

test("deleted or unavailable hooks return 404 for edit and repeated delete", async t => {
    const owned = t.mock.method(propertyModel, "distinct", async () => [propertyId]);
    const find = t.mock.method(webhookModel, "findOne", () => ({ lean: async () => null }));
    const update = t.mock.method(webhookModel, "updateOne", async () => ({ modifiedCount: 0 }));
    const req = { params: { id: hookId }, data: { id: userId } };
    await assert.rejects(WebHookController.getSingleHook(req, response()), { status: 404 });
    await assert.rejects(WebHookController.deleteHook(req, response()), { status: 404 });
    assert.deepEqual(owned.mock.calls[0].arguments, ["_id", { user_id: userId, is_del: false }]);
    for (const operation of [find, update]) {
        assert.deepEqual(operation.mock.calls[0].arguments[0], { _id: hookId, property_id: { $in: [propertyId] }, is_del: false });
    }
});

test("webhook report scopes totals by property and handles empty and rounded rates", async t => {
    const owned = t.mock.method(propertyModel, "exists", async () => ({ _id: propertyId }));
    const count = t.mock.method(webhookModel, "countDocuments", async () => 2);
    const totals = t.mock.method(webhookLogModel, "aggregate", async () => []);
    const req = { query: { propertyId }, data: { id: userId } };
    const res = response();
    await WebHookController.webhookReport(req, res);
    assert.deepEqual(count.mock.calls[0].arguments[0], { property_id: propertyId, is_del: false, status: "true" });
    const { $match } = totals.mock.calls[0].arguments[0][0];
    assert.deepEqual(owned.mock.calls[0].arguments[0], { _id: propertyId, user_id: userId, is_del: false });
    assert.equal($match.user_id, undefined);
    assert.equal(String($match.property_id), propertyId);
    assert.deepEqual(res.body, {
        activeHooks: 2, totalDelivery: 0, successDelivery: 0, failDelivery: 0, successPercentage: 0, failPercentage: 0
    });
    totals.mock.mockImplementation(async () => [{ totalDelivery: 16, successDelivery: 10 }]);
    await WebHookController.webhookReport(req, res);
    assert.equal(res.body.failDelivery, 6);
    assert.equal(res.body.successPercentage + res.body.failPercentage, 100);
});

test("delivery handles newline choices, time bounds, array mapping and empty optional form values", async t => {
    const hook = {
        webhook_url: "https://8.8.8.8/test", http_method: "post", payload_format: "json",
        payload: [
            { field_name: "color", type: "select", set_of_value: ["Red\nBlue"] },
            { field_name: "days", type: "checkbox", set_of_value: ["Mon\nTue"] },
            { field_name: "slot", type: "time", min_time: "09:00", max_time: "18:00" },
            { field_name: "notes", type: "text" },
            { field_name: "timestamp", type: "text" }
        ],
        is_mapped: true, user_raw_payload: '{"items":[{"color":null,"days":"","stamp":""}]}',
        mapped_json: JSON.stringify([
            { field_name: "items", type: "array" },
            { field_name: "items[0]", type: "object" },
            { field_name: "items[0].color", map_with: "color" },
            { field_name: "items[0].days", map_with: "days" },
            { field_name: "items[0].stamp", map_with: "timestamp", is_field: true }
        ])
    };
    t.mock.method(propertyModel, "findOne", () => ({ select: async () => ({ _id: propertyId }) }));
    t.mock.method(webhookModel, "findOne", () => ({ lean: async () => hook }));
    const request = t.mock.method(require("axios"), "request", async () => ({ status: 204 }));
    const result = { color: "Blue", days: ["Mon", "Tue"], slot: "09:00", timestamp: "user value" };
    const submit = async values => {
        const res = response();
        await WebHookController.callWebhook({ body: { apiKey: "test", hookId, result: { ...result, ...values } } }, res);
        return res.code;
    };
    assert.equal(await submit({ slot: "08:59" }), 422);
    assert.equal(await submit({ color: "Green" }), 422);
    assert.equal(await submit({ days: ["Mon", "Wed"] }), 422);
    assert.equal(request.mock.callCount(), 0);
    assert.equal(await submit(), 200);
    assert.deepEqual(request.mock.calls[0].arguments[0].data, { items: [{ color: "Blue", days: ["Mon", "Tue"], stamp: "user value" }] });
    hook.payload_format = "form_data";
    hook.is_mapped = false;
    assert.equal(await submit(), 200);
    assert.equal(request.mock.calls[1].arguments[0].data.get("notes"), "");
});
