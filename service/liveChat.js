const { randomInt } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { Types } = require("mongoose");
const Queue = require("../models/agentChatQueue.model");
const Conversation = require("../models/conversation.model");
const Agent = require("../models/agents.model");
const ApiError = require("../utils/ApiError");

const agentRoom = id => `agent:${id}`;
const visitorRoom = id => `visitor:${id}`;

async function onlineAgents(io, propertyId) {
    const agents = await Agent.find({ 
        property_id: propertyId, status: true, 
        agent_status: "online" 
    }).select("_id").lean();

    return agents.filter(agent => io.sockets.adapter.rooms.has(agentRoom(agent._id)));
}

async function selectAgent(io, propertyId, pickIndex = randomInt) {
    const available = await onlineAgents(io, propertyId);

    if (!available.length) return null;

    const counts = await Queue.aggregate([
        { $match: { agent_id: { $in: available.map(a => a._id) }, status: "pending" } },
        { $group: { _id: "$agent_id", count: { $sum: 1 } } }
    ]);

    const pending = new Map(counts.map(row => [String(row._id), row.count]));
    let minimum = Infinity;
    const candidates = [];

    for (const { _id } of available) {
        // An agent can disconnect while MongoDB is counting the waiting queue.
        if (!io.sockets.adapter.rooms.has(agentRoom(_id))) continue;
        const count = pending.get(String(_id)) ?? 0;
        if (count < minimum) {
            minimum = count;
            candidates.length = 0;
        }
        if (count === minimum) candidates.push(_id);
    }

    if (!candidates.length) return null;

    return candidates.length === 1 ? candidates[0] : candidates[pickIndex(candidates.length)];
}

// In this single Socket.IO server, serialize just the selection and write for
// each property. The next request sees the previous request in the queue.
const assignments = new Map();

async function saveExchange(io, exchange) {
    if (!exchange.requestAgent) {
        await persistExchange(io, exchange, null);
        return { botReply: exchange.botReply, liveChat: null };
    }

    const key = String(exchange.propertyId);
    const previous = assignments.get(key) || Promise.resolve();

    const current = previous.then(async () => {
        const agentId = await selectAgent(io, exchange.propertyId);
        const botReply = agentId ? exchange.botReply :
            "No support agents are online right now. I can still help you here.";
        const liveChat = await persistExchange(io, { ...exchange, botReply }, agentId);
        return { botReply, liveChat };
    });

    // A failed request must not block the following visitor.
    const tail = current.then(() => {}, () => {});
    assignments.set(key, tail);


    try {
        return await current;
    } finally {
        if (assignments.get(key) === tail) assignments.delete(key);
    }
}

// Persist the handoff before exposing it to either participant. Rejoining a
// socket only reads this queue entry and can never create another one.
async function persistExchange(io, { propertyId, chatId, query, botReply, ip }, agentId) {
    const queueId = agentId ? new Types.ObjectId() : null;
    let conversation;


    try {
        conversation = await Conversation.findOneAndUpdate(
            { property_id: propertyId, chat_id: chatId, liveQueueId: null },
            {
                $push: { messages: { $each: [{ role: "user", content: query }, { role: "bot", content: botReply }] } },
                $set: { ip_address: ip, ...(queueId && { liveQueueId: queueId }) }
            },
            { upsert: true, returnDocument: "after", projection: { _id: 1 }, runValidators: true }
        );
    } catch (err) {
        if (err.code === 11000) throw new ApiError(409, "This conversation already has a live chat.");
        throw err;
    }

    if (!queueId) return null;

    try {
        await Queue.create({
            _id: queueId, agent_id: agentId, conversation_id: conversation._id,
            chat_id: chatId, join_date: Date.now(), last_msg: query
        });
    } catch (err) {
        await Conversation.updateOne({ _id: conversation._id, liveQueueId: queueId }, { $unset: { liveQueueId: 1 } });
        throw err;
    }

    io.to(agentRoom(agentId)).emit("queue:changed");

    return {
        token: jwt.sign({ queueId }, process.env.JWT_AGENT_SECRET, { audience: "visitor" }),
        status: "pending"
    };
}

async function visitorQueue(token) {
    let claims;

    try {
        claims = jwt.verify(token, process.env.JWT_AGENT_SECRET, { audience: "visitor" });
    } catch {
        throw new ApiError(401, "Invalid live chat session.");
    }

    const queue = await Queue.findById(claims.queueId);
    if (!queue) throw new ApiError(404, "Live chat no longer available.");

    return queue;
}

async function visitorSnapshot(queue) {
    const conversation = await Conversation.findById(queue.conversation_id, { messages: 1 }).lean();
    const messages = conversation?.messages.filter(m => String(m.queueId) === queue.id) || [];
    return { status: queue.status, messages };
}

async function appendMessage(io, queue, role, query) {
    if (typeof query !== "string" || !query.trim() || query.length > 5000) {
        throw new ApiError(400, "Enter a message of up to 5,000 characters.");
    }

    if (queue.status !== "ongoing") throw new ApiError(409, "This chat is not active.");

    const message = { role, content: query.trim(), queueId: queue._id };
    const updated = await Conversation.findOneAndUpdate(
        { _id: queue.conversation_id, liveQueueId: queue._id },
        { $push: { messages: message } },
        { returnDocument: "after", projection: { messages: { $slice: -1 } }, runValidators: true }
    );

    if (!updated) throw new ApiError(409, "This chat has ended.");

    const saved = updated.messages[0];
    io.to(agentRoom(queue.agent_id)).emit("chat:message", saved);
    io.to(visitorRoom(queue._id)).emit("chat:message", saved);

    return saved;
}

module.exports = { 
    agentRoom, visitorRoom, onlineAgents,  selectAgent, saveExchange,
    visitorQueue, visitorSnapshot, appendMessage 
};
