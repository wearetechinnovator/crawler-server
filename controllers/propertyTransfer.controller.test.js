const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const controller = require("./property.controller");
const Transfer = require("../models/propertyTransfer.model");
const Property = require("../models/property.model");
const User = require("../models/user.model");
const Source = require("../models/knowledgeSource.model");
const Widget = require("../models/widgetSettings.model");
const WidgetController = require("./widget.controller");
const Hook = require("../models/webhook.model");
const Hooks = require("./webhook.controller");
const Agent = require("../models/agents.model");
const Agents = require("./agent.controller");
const ownedProperty = require("../utils/ownedProperty");
const checkWidgetApiKey = require("../utils/checkWidgetApiKey");

const reply = { status: status => ({ json: body => ({ status, ...body }) }) };
const request = (id, body) => ({ data: { id: String(id) }, body });
const act = (id, request_id, action) =>
    controller.handlePropertyTransferAction(request(id, { request_id, action }), reply);

test("transfer inputs are validated before accessing the database", async () => {
    const id = new mongoose.Types.ObjectId();
    for (const action of [undefined, false, true, 2, "invalid", "01", {}, []]) {
        await assert.rejects(act(id, id, action), { status: 400 });
    }
    await assert.rejects(act(id, "bad-id", 0), { status: 400 });
    for (const email of ["", "invalid", {}, ["user@example.com"]]) {
        await assert.rejects(controller.propertyTransferRequest(request(id, { email, property_id: id }), reply), { status: 400 });
    }
});

// Each run uses its own database on a local standalone MongoDB server.
test("property invitations and resumable handover", { skip: !process.env.TRANSFER_TEST_MONGO_PORT }, async t => {
    const db = "transfer_test_" + randomUUID();
    const port = Number(process.env.TRANSFER_TEST_MONGO_PORT);
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${db}?directConnection=true`, { serverSelectionTimeoutMS: 5000 });
    t.after(async () => {
        if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    await Promise.all(mongoose.modelNames().map(name => mongoose.model(name).init()));
    const [a, b, c] = await User.create(["Alice", "Bob", "Carol"].map(name => ({
        name, email: name + "@example.com", vector_collection_name: "index-" + name
    })));
    const site = await Property.create({ name: "Shop", user_id: a._id, public_key: randomUUID() });
    const other = await Property.create({ name: "Blog", user_id: a._id });
    const invite = (from, email, property = site) => controller.propertyTransferRequest(
        request(from.id, { email, property_id: property.id }), reply
    );
    const list = async user => (await controller.getPropertyTransferRequest(request(user.id), reply)).data;

    await assert.rejects(invite(a, a.email), { status: 400 });
    await assert.rejects(invite(b, c.email), { status: 404 });
    await assert.rejects(invite(a, "unknown@example.com"), { status: 404 });
    const first = (await invite(a, "  BOB@example.com ")).data;
    await assert.rejects(invite(a, b.email), { status: 409 });
    assert.equal((await list(b))[0].senderEmail, a.email);
    assert.equal((await list(b))[0].propertyName, site.name);
    assert.deepEqual(await list(c), []);
    await assert.rejects(act(c.id, first.id, 1), { status: 404 });
    assert.equal((await act(b.id, first.id, 0)).data.status, "declined");
    await assert.rejects(act(b.id, first.id, "1"), { status: 404 });

    const deleted = (await invite(a, b.email, other)).data;
    await Property.updateOne({ _id: other._id }, { is_del: true });
    assert.deepEqual(await list(b), []);
    await assert.rejects(act(b.id, deleted.id, 1), { status: 409 });

    const toBob = (await invite(a, b.email)).data;
    const toCarol = (await invite(a, c.email)).data;
    await User.updateOne({ _id: a._id }, { selected_property: site.id });
    const scope = { property_id: site._id };
    const source = await Source.create({ ...scope, type: "website", is_crawled: "crawling" });
    await assert.rejects(act(b.id, toBob.id, 1), { status: 409 });
    await Source.updateOne({ _id: source._id }, { is_crawled: "crawled" });

    const widget = await Widget.create({ ...scope, bot_name: "Shop help" });
    const hook = await Hook.create({ ...scope, webhook_name: "Orders" });
    const agent = await Agent.create({ ...scope, name: "Sam" });
    const before = await Source.collection.findOne(scope);
    const fail = t.mock.method(User, "updateOne", async () => { throw new Error("interrupted"); });
    await assert.rejects(act(b.id, toBob.id, 1), { status: 503 });
    fail.mock.restore();
    assert.ok(await Property.exists({ _id: site._id, user_id: b._id }));
    assert.deepEqual(await Source.collection.findOne(scope), before);
    assert.equal((await list(b))[0].status, "processing");
    assert.deepEqual(await list(c), []);
    await assert.rejects(act(b.id, toBob.id, 0), { status: 404 });
    await assert.rejects(act(c.id, toCarol.id, 1), { status: 409 });
    await assert.rejects(controller.deleteProperty({ params: { id: site.id }, data: { id: a.id } }, reply), { status: 404 });

    const results = await Promise.allSettled([act(b.id, toBob.id, "1"), act(b.id, toBob.id, 1)]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.ok(await Property.exists({ _id: site._id, user_id: b._id }));
    assert.deepEqual(await Widget.collection.findOne(scope), widget.toObject());
    const admin = (user, id) => ({ data: { id: user.id }, params: { propertyId: site.id, id } });
    await assert.rejects(WidgetController.getSetting(admin(a), reply), { status: 404 });
    await assert.rejects(Hooks.deleteHook(admin(a, hook.id), reply), { status: 404 });
    await assert.rejects(Agents.removeAgent(admin(a, agent.id), reply), { status: 404 });
    assert.equal((await WidgetController.getSetting(admin(b), reply)).data.bot_name, "Shop help");
    assert.equal((await Hooks.getSingleHook(admin(b, hook.id), reply)).data.webhook_name, "Orders");
    assert.equal((await Agents.getAgent(admin(b, agent.id), reply)).data.name, "Sam");
    assert.equal((await User.findById(a.id)).selected_property, undefined);
    assert.equal(await Transfer.countDocuments({ property_id: site._id, status: "cancelled" }), 1);
    await assert.rejects(act(b.id, toBob.id, "0"), { status: 404 });
    await assert.rejects(ownedProperty(site.id, a.id), { status: 404 });
    const index = await ownedProperty(site.id, b.id, { vector_collection_name: 1 });
    assert.equal(index.vector_collection_name, a.vector_collection_name);
    assert.equal((await checkWidgetApiKey(site.public_key)).vector_collection_name, a.vector_collection_name);
    assert.equal((await Property.findById(site.id)).vector_collection_name, undefined);
    const followUp = (await invite(b, c.email)).data;
    const failedFinish = t.mock.method(Transfer, "updateOne", async () => {
        failedFinish.mock.restore();
        throw new Error("interrupted after owner change");
    });
    await assert.rejects(act(c.id, followUp.id, 1), { status: 503 });
    assert.ok(await Property.exists({ _id: site._id, user_id: c._id }));
    assert.equal((await list(c))[0].status, "processing");
    await act(c.id, followUp.id, 1);
    assert.equal((await Transfer.findById(followUp.id)).status, "accepted");
    assert.equal((await checkWidgetApiKey(site.public_key)).vector_collection_name, a.vector_collection_name);

    const backToA = (await invite(c, a.email)).data;
    const backToB = (await invite(c, b.email)).data;
    const competing = await Promise.allSettled([act(a.id, backToA.id, 1), act(b.id, backToB.id, 1)]);
    assert.equal(competing.filter(r => r.status === "fulfilled").length, 1);
    const winner = competing[0].status === "fulfilled" ? a : b;
    assert.ok(await Property.exists({ _id: site._id, user_id: winner._id }));
    assert.deepEqual(await Source.collection.findOne(scope), before);

    // Simulate a server exit after claiming an invitation, before moving any records.
    const interrupted = (await invite(winner, c.email)).data;
    await Transfer.updateOne({ _id: interrupted._id }, {
        $set: { status: "processing", lease_until: new Date(Date.now() + 120_000) }
    });
    await assert.rejects(act(c.id, interrupted.id, 1), { status: 409 });
    await Transfer.updateOne({ _id: interrupted._id }, { $set: { lease_until: new Date(0) } });
    await act(c.id, interrupted.id, 1);
    assert.ok(await Property.exists({ _id: site._id, user_id: c._id }));
    assert.equal(await Transfer.countDocuments({ status: "processing" }), 0);
});
