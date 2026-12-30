const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const User = require("../models/user.model");
const Property = require("../models/property.model");
const Source = require("../models/knowledgeSource.model");
const Widget = require("./widget.controller");
const Properties = require("./property.controller");
const { DEFAULT_CRAWL_PAGES } = require("../utils/crawlPageLimit");
const recordCrawl = require("../events/crawlLog.listner");
const reply = { status() { return this; }, json(value) { return value; } };

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

test("admin settings and knowledge sources stay scoped to the active property", {
    skip: !process.env.CHAT_TEST_MONGO_PORT
}, async t => {
    const name = "quanto_workspace_test_" + randomUUID();
    const stub = (id, value) => {
        const key = require.resolve(id);
        const old = require.cache[key];
        require.cache[key] = { exports: value, loaded: true };
        t.after(() => {
            if (old) require.cache[key] = old;
            else delete require.cache[key];
        });
    };
    const removeVectors = t.mock.fn(async () => {});
    const enqueue = t.mock.fn(async () => { throw new Error("queue offline"); });
    stub("../db/qdrant", { delete: removeVectors });
    stub("../queues/crawl.queue", { addJob: enqueue });
    const Accounts = require("./user.controller");
    const Knowledge = require("./knowledgeSource.controller");
    const Web = require("./webService.controller");
    t.after(async () => {
        if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    const port = Number(process.env.CHAT_TEST_MONGO_PORT);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535 && port !== 27017);
    await mongoose.connect("mongodb://127.0.0.1:" + port + "/" + name, { serverSelectionTimeoutMS: 3000 });
    const owner = await User.create({ name: "Owner", phone: 1234567890 });
    const other = new mongoose.Types.ObjectId();
    const property = await Property.create({ user_id: owner._id, public_key: randomUUID() });
    const propertyId = String(property._id);
    const data = { id: String(owner._id) };
    const request = body => ({ data, body: { propertyId, ...body } });
    const foreign = { data: { id: String(other) }, body: { propertyId } };

    await t.test("invalid selections and cross-account profile reads are rejected", async () => {
        await assert.rejects(Accounts.switchProperty(foreign, reply), { status: 404 });
        await assert.rejects(Accounts.getUser({ data, params: { id: String(other) } }, reply), { status: 404 });
        await Accounts.switchProperty(request({}), reply);
        assert.equal((await User.findById(owner._id)).selected_property, propertyId);
    });

    await t.test("defaults, repeated saves, invalid replacements and explicit logo removal", async () => {
        const defaults = await Widget.getSettingForWidget({ params: { apiKey: property.public_key } }, reply);
        assert.ok(defaults.data.initial_message);
        assert.equal(defaults.data.user_id, undefined);
        await assert.rejects(Widget.updateSetting(foreign, reply), { status: 404 });
        const update = changes => Widget.updateSetting(request(changes), reply);
        await update({ remove_logo: true });
        const { header_logo } = await update({ header_logo: png });
        const location = path.join(__dirname, "../uploads", header_logo);
        assert.equal((await update({ bot_name: "Help" })).header_logo, header_logo);
        assert.equal((await update({ header_logo })).header_logo, header_logo);
        await assert.rejects(update({ header_logo: "invalid" }), { status: 422 });
        await fs.access(location);
        await update({ remove_logo: true });
        await assert.rejects(fs.access(location), { code: "ENOENT" });
        await Properties.updatePropertySetting(request({ language: "English" }), reply);
        await Properties.updatePropertySetting(request({ language: "English" }), reply);
    });

    await t.test("website creation rejects invalid page limits before saving", async () => {
        const name = "https://limit.example.org";
        for (const max_page of ["", " ", null, 0, "0", -1, "2.5", 1.5, "abc", true, [1], Number.MAX_SAFE_INTEGER + 1]) {
            await assert.rejects(Knowledge.addKnowledge(request({ name, type: "website", max_page }), reply),
                { status: 400 });
        }
        assert.equal(await Source.countDocuments({ property_id: propertyId }), 0);
    });

    await t.test("URLs, pagination, deletion and queue failures", async () => {
        const add = name => Knowledge.addKnowledge(request({ name, type: "website" }), reply);
        await assert.rejects(add("bad url"), { status: 400 });
        const { data: site } = await Knowledge.addKnowledge(request({
            name: "https://example.org/path", type: "website", max_page: "7"
        }), reply);
        assert.equal(site.max_page, 7);
        const sourceId = String(site._id);
        await assert.rejects(add("https://example.org/other"), { status: 409 });
        const { data: defaultSite } = await add("https://example.net");
        assert.equal(defaultSite.max_page, DEFAULT_CRAWL_PAGES);
        const list = await Knowledge.getSource({ data, query: { propertyId, page: 2, limit: 1 } }, reply);
        assert.equal(list.total, 2);
        assert.equal(String(list.data[0]._id), sourceId);
        await assert.rejects(Knowledge.deleteSource({ ...foreign, body: { propertyId, sourceId } }, reply), { status: 404 });
        await assert.rejects(Web.crawl(request({ sourceId }), reply), { status: 401 });
        await Source.updateOne({ _id: sourceId }, { is_verified: true });
        const status = data => Web.crawlStatus({ data, query: { propertyId }, params: { sourceId } }, reply);
        await assert.rejects(status(foreign.data), { status: 404 });
        // A previously saved invalid limit must not leave the source stuck in "crawling".
        await Source.updateOne({ _id: sourceId }, { max_page: 0 });
        await assert.rejects(Web.crawl(request({ sourceId }), reply), { status: 400 });
        assert.equal(enqueue.mock.callCount(), 0);
        assert.equal((await status(data)).data.is_crawled, "pending");
        await Source.updateOne({ _id: sourceId }, { max_page: 7 });
        await assert.rejects(Web.crawl(request({ sourceId, maxPages: 99 }), reply), { status: 503 });
        assert.equal(enqueue.mock.calls[0].arguments[0].maxPages, 7);
        assert.equal((await Source.findById(sourceId)).is_crawled, "failed");
        enqueue.mock.mockImplementation(async () => {});
        const attempts = await Promise.allSettled([Web.crawl(request({ sourceId }), reply), Web.crawl(request({ sourceId }), reply)]);
        assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
        assert.equal(enqueue.mock.calls[1].arguments[0].maxPages, 7);
        assert.equal(attempts.find(r => r.status === "rejected").reason.status, 409);
        await assert.rejects(Knowledge.deleteSource(request({ sourceId }), reply), { status: 409 });
        assert.equal(removeVectors.mock.callCount(), 0);
        assert.equal((await status(data)).data.is_crawled, "crawling");
        await recordCrawl(true, { userId: data.id, propertyId, knowledgeId: sourceId, crawledUrl: ["url"] });
        assert.equal((await status(data)).data.is_crawled, "crawled");
        await recordCrawl(false, { userId: data.id, propertyId, knowledgeId: sourceId, crawledUrl: [] });
        const failed = await Source.findById(sourceId).lean();
        assert.equal(failed.is_crawled, "failed");
        assert.deepEqual(failed.crawled_url, ["url"]);
        await Knowledge.deleteSource(request({ sourceId, type: "pdf" }), reply);
        assert.equal(removeVectors.mock.calls[0].arguments[1].filter.must[1].match.value, "website");
        assert.equal(await Source.findById(sourceId), null);
    });

    await t.test("source changes and conversation reads follow the current property owner", async () => {
        const source = await Source.create({ property_id: property._id, type: "website", max_page: 8 });
        const body = { propertyId, source_id: source.id, max_page: 11 };
        const read = id => Web.getConversation({ data: { id }, params: { propertyId }, query: {} }, reply);
        await assert.rejects(Knowledge.updatKnowledgeInfo({ ...foreign, body }, reply), { status: 404 });
        await assert.rejects(read(foreign.data.id), { status: 404 });
        await Knowledge.updatKnowledgeInfo({ data, body }, reply);
        await recordCrawl(true, { propertyId, knowledgeId: source.id, type: "website", crawledUrl: ["url"] });
        const saved = await Source.collection.findOne({ _id: source._id });
        assert.equal(saved.max_page, 11);
        assert.equal(saved.is_crawled, "crawled");
        assert.equal(saved.user_id, undefined);
        assert.equal((await read(data.id)).total, 0);
    });

    await t.test("malformed chat history is rejected before model calls", async () => {
        const req = request({ query: "Hi", chatId: "test", history: "invalid", apiKey: property.public_key });
        req.headers = {};
        req.socket = {};
        await assert.rejects(Web.query(req, reply), { status: 400 });
        await assert.rejects(Web.queryBot(req, reply), { status: 400 });
    });
});
