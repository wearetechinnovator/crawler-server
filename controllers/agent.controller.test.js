const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const { createServer } = require("node:http");
const Agent = require("../models/agents.model");
const Conversation = require("../models/conversation.model");
const Queue = require("../models/agentChatQueue.model");
const controller = require("./agent.controller");
const { initializeSocket } = require("../socket/socket");
const { authenticateAgent } = require("../middlewares/agentAuth.middleware");
const { agentRoom, selectAgent, appendMessage, saveExchange, visitorQueue, visitorSnapshot } = require("../service/liveChat");

const reply = { json: value => value, status() { return this; } };

test("rejects missing, forged and mismatched live chat credentials", async () => {
    await assert.rejects(visitorQueue("invalid"), { status: 401 });
    await assert.rejects(authenticateAgent(undefined), { status: 401 });
    await assert.rejects(appendMessage(null, { status: "pending" }, "user", "Hello"), { status: 409 });
    await assert.rejects(appendMessage(null, { status: "resolve" }, "agent", "Hello"), { status: 409 });
    await assert.rejects(appendMessage(null, { status: "ongoing" }, "agent", "  "), { status: 400 });
});

// Opt in with CHAT_TEST_MONGO=1. Only a newly named localhost database is used.
async function connectTestDatabase(t) {
    const name = "quanto_agent_test_" + randomUUID();
    const originalSecret = process.env.JWT_AGENT_SECRET;
    process.env.JWT_AGENT_SECRET = randomUUID();
    const io = initializeSocket(createServer());
    t.after(async () => {
        io.close();
        if (originalSecret === undefined) delete process.env.JWT_AGENT_SECRET;
        else process.env.JWT_AGENT_SECRET = originalSecret;
        if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    await mongoose.connect("mongodb://127.0.0.1:27017/" + name, { serverSelectionTimeoutMS: 3000 });
    await Promise.all([Conversation.createIndexes(), Queue.createIndexes(), Agent.createIndexes()]);
    return io;
}

const localMongo = { skip: process.env.CHAT_TEST_MONGO !== "1" };

test("agent profile updates are scoped, validated and keep credentials private", localMongo, async t => {
    await connectTestDatabase(t);
    const fields = { user_id: new mongoose.Types.ObjectId(), property_id: new mongoose.Types.ObjectId() };
    const password = await bcrypt.hash("initial-password", 4);
    const agent = await Agent.create({ ...fields, email: "one@example.test", name: "First", password });
    const other = await Agent.create({ ...fields, email: "two@example.test", name: "Second", password });
    const login = (email, password) => controller.login({ body: { email, password } }, reply);
    const original = await login(agent.email, "initial-password");
    const body = {
        id: other.id, name: " Updated name ", email: "updated@example.test",
        phone: "+91 98765 43210", address: "Test address", status: false, password: "ignored"
    };
    const update = extra => controller.updateProfile({ agent, body: { ...body, ...extra } }, reply);
    await assert.rejects(update({ email: "TWO@example.test" }), { status: 409 });
    await assert.rejects(update({ profile_img: "data:image/jpeg;base64,ZmFrZQ==" }), { status: 400 });
    await assert.rejects(update({ name: " " }), { status: 400 });
    await assert.rejects(update({ email: "invalid" }), { status: 400 });
    const result = await update({});
    assert.equal(result.agent.name, "Updated name");
    assert.equal(result.agent.password, undefined);
    assert.equal((await Agent.findById(other.id)).name, "Second");
    assert.equal((await Agent.findById(agent.id)).password, password);
    const change = (current_password, new_password) => controller.changePassword({
        agent, body: { id: other.id, current_password, new_password }
    }, reply);
    await assert.rejects(change("wrong", "new-password"), { status: 400 });
    await assert.rejects(change("initial-password", "short"), { status: 400 });
    await assert.rejects(change("initial-password", "initial-password"), { status: 400 });
    const renewed = await change("initial-password", "new-password");
    await assert.rejects(authenticateAgent(original.data.token), { status: 401 });
    assert.equal((await authenticateAgent(renewed.token)).id, agent.id);
    await assert.rejects(login(body.email, "initial-password"), { status: 400 });
    const next = await login(body.email, "new-password");
    assert.equal(String(next.agent._id), agent.id);
    assert.equal((await Agent.findById(other.id)).password, password);
});

test("routes to the shortest pending queue and only breaks ties among connected eligible agents", localMongo, async t => {
    const io = await connectTestDatabase(t);
    const propertyId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const fields = { property_id: propertyId, user_id: userId };
    const [a, b, c, , offline, disabled, other] = await Agent.create([
        fields, fields, fields, fields, { ...fields, agent_status: "offline" },
        { ...fields, status: false }, { ...fields, property_id: new mongoose.Types.ObjectId() }
    ]);
    const connect = agent => io.sockets.adapter.addAll(agent.id, new Set([agentRoom(agent.id)]));
    [offline, disabled, other].forEach(connect);
    const exchange = { userId, propertyId, requestAgent: true, query: "Help", botReply: "Connecting" };
    assert.equal(await selectAgent(io, propertyId), null);
    const unavailable = await saveExchange(io, { ...exchange, chatId: "offline" });
    assert.equal(unavailable.liveChat, null);
    assert.match(unavailable.botReply, /no support agents are online/i);
    assert.equal(await Queue.countDocuments(), 0);
    await saveExchange(io, { ...exchange, chatId: "offline", requestAgent: false, botReply: "Bot reply" });
    const conversation = await Conversation.findOne({ chat_id: "offline" });
    assert.deepEqual(conversation.messages.map(m => m.content), ["Help", unavailable.botReply, "Help", "Bot reply"]);

    [a, b, c].forEach(connect);
    io.sockets.adapter.addAll("second-tab", new Set([agentRoom(b.id)]));
    const add = (agent, status) => Queue.create({
        agent_id: agent._id, conversation_id: new mongoose.Types.ObjectId(), status
    });
    await Promise.all([add(a, "ongoing"), add(a, "resolve"), add(a, "cancelled")]);
    async function assertTie(expected) {
        const choices = [];
        for (let index = 0; index < expected.length; index++) {
            const chosen = await selectAgent(io, propertyId, size => {
                assert.equal(size, expected.length);
                return index;
            });
            choices.push(String(chosen));
        }
        assert.deepEqual(choices.sort(), expected.map(agent => agent.id).sort());
    }
    await assertTie([a, b, c]);
    await Promise.all([add(b, "pending"), add(c, "pending")]);
    assert.equal(String(await selectAgent(io, propertyId)), a.id);
    await add(a, "pending");
    await assertTie([a, b, c]);
    await add(c, "pending");
    await assertTie([a, b]);
    io.sockets.adapter.delAll(b.id);
    await assertTie([a, b]);
    io.sockets.adapter.delAll("second-tab");
    assert.equal(String(await selectAgent(io, propertyId)), a.id);
    io.sockets.adapter.delAll(a.id);
    assert.equal(String(await selectAgent(io, propertyId)), c.id);
    io.sockets.adapter.delAll(c.id);
    assert.equal(await selectAgent(io, propertyId), null);
});

test("simultaneous handoffs rebalance after each assignment and recover after a duplicate", localMongo, async t => {
    const io = await connectTestDatabase(t);
    const propertyId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const agents = await Agent.create(Array.from({ length: 3 }, () => ({
        property_id: propertyId, user_id: userId
    })));
    for (const agent of agents) io.sockets.adapter.addAll(agent.id, new Set([agentRoom(agent.id)]));
    const submit = chatId => saveExchange(io, {
        userId, propertyId, chatId, requestAgent: true, query: "Help", botReply: "Connecting"
    });
    const results = await Promise.allSettled(["1", "1", "2", "3", "4", "5", "6"].map(submit));
    assert.equal(results[1].reason.status, 409);
    assert.equal(results.filter(row => row.value?.liveChat?.status === "pending").length, 6);
    const counts = await Promise.all(agents.map(agent => Queue.countDocuments({ agent_id: agent._id, status: "pending" })));
    assert.deepEqual(counts, [2, 2, 2]);
});

test("handoff, concurrent joins, ownership, replay, resolution and reopening", localMongo, async t => {
    const io = await connectTestDatabase(t);
    const propertyId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const fields = { property_id: propertyId, user_id: userId };
    const agent = await Agent.create(fields);
    const other = await Agent.create(fields);
    io.sockets.adapter.addAll("active-tab", new Set([agentRoom(agent.id)]));
    const exchange = { userId, propertyId, requestAgent: true, query: "Help", botReply: "Connecting" };
    const { liveChat: first } = await saveExchange(io, { ...exchange, chatId: "one" });
    const { liveChat: second } = await saveExchange(io, { ...exchange, chatId: "two" });
    await assert.rejects(saveExchange(io, { ...exchange, chatId: "one" }), { status: 409 });
    await assert.rejects(authenticateAgent(first.token), { status: 401 });
    const queues = await Promise.all([visitorQueue(first.token), visitorQueue(second.token)]);
    const join = (a, q) => controller.joinCustomerChat({ agent: a, body: { chat_queue_id: q.id } }, reply);
    await assert.rejects(join(other, queues[0]), { status: 409 });
    const results = await Promise.allSettled(queues.map(q => join(agent, q)));
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const active = await Agent.findById(agent._id);
    const queue = await Queue.findById(active.current_handle_chat_id);
    const token = queue.chat_id === "one" ? first.token : second.token;
    const body = { chat_id: queue.chat_id, chatId: queue.chat_id, query: "Hi" };
    await assert.rejects(controller.agentChatSendToUser({ agent: other, body }, reply), { status: 409 });
    await assert.rejects(controller.resolveCustomerChat({ agent: other, body }, reply), { status: 409 });
    await assert.rejects(controller.getSingleConversation({ agent: other, body }, reply), { status: 404 });
    await controller.userChatSendToAgent({ body: { visitorToken: token, query: "Question" } }, reply);
    await controller.agentChatSendToUser({ agent: active, body }, reply);
    await assert.rejects(controller.leaveQueue({ body: { visitorToken: token } }, reply), { status: 409 });
    const replay = await visitorSnapshot(await visitorQueue(token));
    assert.deepEqual(replay.messages.map(m => m.content), ["Question", "Hi"]);
    await controller.resolveCustomerChat({ agent: active, body }, reply);
    await assert.rejects(appendMessage(io, queue, "user", "late"), { status: 409 });
    const workspace = await controller.workspace({ agent: await Agent.findById(agent._id), query: {} }, reply);
    assert.equal(workspace.active, null);
    assert.equal(workspace.pending.length, 1);
    assert.equal(workspace.resolved.at(-1).count, 1);
    const pendingToken = token === first.token ? second.token : first.token;
    await controller.leaveQueue({ body: { visitorToken: pendingToken } }, reply);
    assert.equal((await visitorQueue(pendingToken)).status, "cancelled");
    assert.equal(await Queue.countDocuments({ status: "pending" }), 0);
    assert.equal(await Queue.countDocuments({ status: "resolve" }), 1);
    const { liveChat: reopened } = await saveExchange(io, { ...exchange, chatId: queue.chat_id });
    assert.notEqual(reopened.token, token);
    assert.deepEqual((await visitorSnapshot(await visitorQueue(reopened.token))).messages, []);
    await assert.rejects(controller.userChatSendToAgent({ body: { visitorToken: token, query: "again" } }, reply), { status: 409 });
});
