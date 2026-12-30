const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { io } = require("socket.io-client");
const jwt = require("jsonwebtoken");
const { Types } = require("mongoose");
const Property = require("../models/property.model");
const Agent = require("../models/agents.model");
const User = require("../models/user.model");
const Queue = require("../models/agentChatQueue.model");
const Conversation = require("../models/conversation.model");
const { initializeSocket } = require("../socket/socket");

test("socket handshake binds each connection to its authorized rooms", { timeout: 10000 }, async t => {
    process.env.JWT_SECRET = randomUUID();
    process.env.JWT_AGENT_SECRET = randomUUID();
    const id = String(new Types.ObjectId());
    const propertyId = String(new Types.ObjectId());
    const queueId = String(new Types.ObjectId());
    const token = jwt.sign({ id }, process.env.JWT_SECRET);
    const agent = jwt.sign({ id, version: 1 }, process.env.JWT_AGENT_SECRET);
    const visitor = jwt.sign({ queueId }, process.env.JWT_AGENT_SECRET, { audience: "visitor" });

    t.mock.method(User, "findById", userId => ({
        select: () => userId === id ? { sessionVersion: 0 } : null
    }));
    t.mock.method(Property, "exists", filter => filter._id === propertyId && filter.user_id === id &&
        filter.is_del === false ? { _id: propertyId } : null);
    t.mock.method(Agent, "findOne", filter => ({
        select: () => filter._id === id && filter.status ? { _id: id, sessionVersion: 1 } : null
    }));
    t.mock.method(Queue, "findById", key => key === queueId ? { _id: key, id: key, status: "pending" } : null);
    t.mock.method(Conversation, "findById", () => ({ lean: () => ({ messages: [] }) }));

    const http = createServer();
    const worker = createServer();
    const crawl = initializeSocket(worker, "crawl");
    const chat = initializeSocket(http);
    t.after(() => {
        crawl.close();
        chat.close();
    });
    for (const server of [http, worker]) {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
    }

    function connect(server, auth) {
        const socket = io("http://127.0.0.1:" + server.address().port, {
            transports: ["websocket"], reconnection: false, auth
        });
        t.after(() => socket.disconnect());
        return new Promise((resolve, reject) => {
            socket.once("connect", () => resolve(socket));
            socket.once("connect_error", reject);
        });
    }

    const credentials = { role: "crawl", propertyId, token, progress: true };
    await assert.rejects(connect(worker, {}), { data: { status: 401 } });
    await assert.rejects(connect(worker, { ...credentials, token: "bad" }), { data: { status: 401 } });
    await assert.rejects(connect(worker, { ...credentials, propertyId: id }), { data: { status: 404 } });
    await assert.rejects(connect(http, credentials), { data: { status: 401 } });
    await assert.rejects(connect(worker, { role: "agent", token: agent }), { data: { status: 401 } });
    await assert.rejects(connect(http, { role: "agent", token: visitor }), { data: { status: 401 } });
    await assert.rejects(connect(http, { role: "visitor", token: agent }), { data: { status: 401 } });
    const expired = jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: -1 });
    await assert.rejects(connect(worker, { ...credentials, token: expired }), { data: { status: 401 } });
    const wrongVersion = jwt.sign({ id, sessionVersion: 1 }, process.env.JWT_SECRET);
    await assert.rejects(connect(worker, { ...credentials, token: wrongVersion }), { data: { status: 401 } });
    const stale = jwt.sign({ id, version: 0 }, process.env.JWT_AGENT_SECRET);
    await assert.rejects(connect(http, { role: "agent", token: stale }), { data: { status: 401 } });

    const owner = await connect(worker, credentials);
    assert.deepEqual(crawl.sockets.sockets.get(owner.id).rooms,
        new Set([owner.id, "property:" + propertyId + ":" + id, "crawl:" + propertyId + ":" + id]));
    const customer = await connect(http, { role: "visitor", token: visitor });
    assert.deepEqual(await customer.timeout(1500).emitWithAck("visitor:join_chat"), { messages: [], status: "pending" });
    assert.deepEqual(chat.sockets.sockets.get(customer.id).rooms, new Set([customer.id, "visitor:" + queueId]));

    const first = await connect(http, { role: "agent", token: agent });
    const second = await connect(http, { role: "agent", token: agent });
    const signedOut = once(second, "agent:signed_out");
    assert.equal(chat.sockets.adapter.rooms.get("agent:" + id).size, 2);
    assert.deepEqual(await first.timeout(1500).emitWithAck("agent_leave"), { ok: true });
    await signedOut;
    assert.equal(chat.sockets.adapter.rooms.has("agent:" + id), false);
    assert.equal(customer.connected, true);
});
