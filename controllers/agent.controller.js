const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const ownedProperty = require("../utils/ownedProperty");
const agentChatQueueModel = require("../models/agentChatQueue.model");
const agentModel = require("../models/agents.model");
const ApiError = require("../utils/ApiError");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { fileTypeFromBuffer } = require("file-type");
const conversationModel = require("../models/conversation.model");
const { getIO } = require("../socket/socket");
const { recoveryEmail, sendCode, verifyCode, consumeResetKey } = require("../service/passwordRecovery");
const { agentRoom, visitorRoom, visitorQueue, appendMessage } = require("../service/liveChat");

function signAgent(agent) {
    return jwt.sign({ id: agent._id, version: agent.sessionVersion }, process.env.JWT_AGENT_SECRET, { jwtid: randomUUID() });
}

function profileOf({ name, email, phone, address, profile_img }) {
    return { name, email, phone, address, profile_img };
}

const emailCollation = { locale: "en", strength: 2 };

async function validateAvatar(value) {
    // The browser crops the chosen file and sends only a small JPEG thumbnail.
    if (value === null) return;
    const prefix = "data:image/jpeg;base64,";
    if (typeof value !== "string" || value.length > 131100 || !value.startsWith(prefix)) {
        throw new ApiError(400, "Invalid profile photo.");
    }
    const encoded = value.slice(prefix.length);
    const bytes = Buffer.from(encoded, "base64");
    const type = await fileTypeFromBuffer(bytes).catch(() => null);
    if (type?.mime !== "image/jpeg" || bytes.toString("base64") !== encoded ||
        bytes.length > 96 * 1024 || !bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) {
        throw new ApiError(400, "Invalid profile photo.");
    }
}

async function activeChat(agent) {
    if (!agent.current_handle_chat_id) return null;
    
    const queue = await agentChatQueueModel.findOne({
        _id: agent.current_handle_chat_id, agent_id: agent._id, status: "ongoing"
    });

    if (!queue) return null;

    const conversation = await conversationModel.findOne({
        _id: queue.conversation_id, property_id: agent.property_id
    }, { messages: 1 });

    if (!conversation) return null;

    return { ...queue.toObject(), messages: conversation.messages };
}

function notifyStatus(queue) {
    const io = getIO();
    io.to(agentRoom(queue.agent_id)).emit("queue:changed");
    io.to(visitorRoom(queue._id)).emit("chat:status", queue.status);
}

function pendingChats(agent) {
    return agentChatQueueModel.find({ agent_id: agent._id, status: "pending" }).sort({ createdAt: 1 }).lean();
}



class AgentController {
    // For admin use
    static async addAgent(req, res) {
        const { propertyId, name, email, phone, password, address } = req.body;
        const data = req.data; // from auth middleware

        if ([propertyId, name, email, phone, password].some(f => !f || f === '')) {
            throw new ApiError(400, "required fields are empty");
        }

        await ownedProperty(propertyId, data.id);
        const isExist = await agentModel.findOne({ email: email.trim() }).collation(emailCollation);
        if (isExist) {
            throw new ApiError(409, "This agent already exist.");
        }

        // hash password;
        const hashSalt = bcrypt.genSaltSync(5);
        const hashPass = bcrypt.hashSync(password, hashSalt);

        // insert data;
        const insert = await agentModel.create({
            property_id: propertyId,
            password: hashPass,
            name, email: email.trim(), phone, address
        })

        if (!insert) {
            throw new ApiError(500, "Agent not created, something went wrong!");
        }

        return res.status(200).json({ data: { ...insert.toObject(), password: undefined }, msg: 'Agent create successfully' });

    }

    static async getAgent(req, res) {
        const id = req.params.id;
        const data = req.data; // from auth middleware;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid agent ID");
        const agent = await agentModel.findOne({
            _id: id,
            property_id: await ownedProperty.scope(data.id)
        }).select("-password");

        if (!agent) {
            throw new ApiError(404, "Agent not found");
        }

        return res.status(200).json({
            msg: "Agent fetched successfully",
            data: agent
        });
    }

    static async getAllAgent(req, res) {
        const { propertyId } = req.query;

        if (!propertyId) {
            throw new ApiError(401, "Required fields are empty")
        }

        const page = req.query?.page || 1;
        const limit = req.query?.limit || 10;
        const skip = (Number(page) - 1) * Number(limit);

        const data = req.data; // from auth middleware;

        await ownedProperty(propertyId, data.id);
        const agentData = await agentModel.find({ property_id: propertyId }).select("-password").sort({ _id: -1 })


        return res.status(200).json({ data: agentData });
    }

    static async updateAgent(req, res) {
        const { id, propertyId, name, email, phone, address, status } = req.body;
        const data = req.data; // from auth middleware

        if ([id, propertyId, name, email, phone].some(f => !f || f === '')) {
            throw new ApiError(400, "required fields are empty");
        }

        await ownedProperty(propertyId, data.id);
        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid agent ID");
        const isExist = await agentModel.findOne({
            email: email.trim(),
            _id: {
                $ne: id,
            },
        }).collation(emailCollation);
        if (isExist) {
            throw new ApiError(409, "This agent already exist.");
        }

        const active = status === true || status === "true";
        const update = await agentModel.updateOne({ _id: id, property_id: propertyId }, {
            $set: {
                name, email: email.trim(), phone, address,
                status: active
            },
            ...(!active && { $inc: { sessionVersion: 1 } })
        })

        if (update.modifiedCount === 0) {
            throw new ApiError(500, "Data not update yet, Something went wrong!");
        }
        if (!active) {
            getIO().to(agentRoom(id)).emit("agent:signed_out");
            getIO().in(agentRoom(id)).disconnectSockets(true);
        }

        return res.status(200).json({
            msg: 'Agent update successfully',
            data: {
                name, email: email.trim(), phone, address,
                _id: id, status: active
            }
        })

    }

    static async removeAgent(req, res) {
        const id = req.params.id;
        const data = req.data; // from auth middleware;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid agent ID");
        const remove = await agentModel.deleteOne({
            property_id: await ownedProperty.scope(data.id),
            _id: id
        })

        if (!remove.deletedCount) {
            throw new ApiError(404, "Agent not found")
        }
        getIO().to(agentRoom(id)).emit("agent:signed_out");
        getIO().in(agentRoom(id)).disconnectSockets(true);

        return res.status(200).json({ msg: 'Agent delete successfully' })
    }

    static async updateProfile(req, res) {
        const { name, email, phone = "", address = "", profile_img } = req.body;
        if (![name, email, phone, address].every(value => typeof value === "string")) {
            throw new ApiError(400, "Enter valid contact details.");
        }
        const fields = {
            name: name.trim(), email: email.trim(), phone: phone.trim(), address: address.trim()
        };
        if (!fields.name || fields.name.length > 100 || fields.address.length > 500) {
            throw new ApiError(400, "Check your name and address.");
        }
        if (fields.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
            throw new ApiError(400, "Enter a valid email address.");
        }
        if (fields.phone && (!/^\+?[\d\s().-]{6,30}$/.test(fields.phone) || fields.phone.replace(/\D/g, "").length < 6)) {
            throw new ApiError(400, "Enter a valid phone number.");
        }
        if (profile_img !== undefined) {
            await validateAvatar(profile_img);
            fields.profile_img = profile_img;
        }
        const duplicate = await agentModel.exists({ email: fields.email, _id: { $ne: req.agent._id } })
            .collation(emailCollation);
        if (duplicate) throw new ApiError(409, "Another agent already uses this email.");
        const updated = await agentModel.findOneAndUpdate(
            { _id: req.agent._id, status: true },
            { $set: fields },
            { returnDocument: "after", runValidators: true, projection: { password: 0 } }
        );
        if (!updated) throw new ApiError(401, "Agent account unavailable.");
        return res.json({ agent: profileOf(updated) });
    }

    static async changePassword(req, res) {
        const { current_password, new_password } = req.body;
        if (typeof current_password !== "string" || !current_password) {
            throw new ApiError(400, "Enter your current password.");
        }
        if (typeof new_password !== "string" || new_password.trim().length < 8 || bcrypt.truncates(new_password)) {
            throw new ApiError(400, "Use at least 8 characters and at most 72 bytes.");
        }
        const agent = await agentModel.findOne({ _id: req.agent._id, status: true }).select("password");
        if (!agent || !await bcrypt.compare(current_password, agent.password)) {
            throw new ApiError(400, "Current password is incorrect.");
        }
        if (current_password === new_password) {
            throw new ApiError(400, "Choose a different password.");
        }

        const password = await bcrypt.hash(new_password, 10);

        const updated = await agentModel.findOneAndUpdate(
            { _id: agent._id, status: true, password: agent.password },
            { $set: { password }, $inc: { sessionVersion: 1 } },
            { returnDocument: "after", projection: { sessionVersion: 1 } }
        );

        if (!updated) throw new ApiError(409, "Password already changed. Please sign in again.");
        getIO().in(agentRoom(agent._id)).disconnectSockets(true);
        return res.json({ msg: "Password changed successfully.", token: signAgent(updated) });
    }

    static async forgotEmail(req, res) {
        const input = recoveryEmail.safeParse(req.body?.email);
        if (!input.success) return res.status(400).json({ err: "Enter a valid email address." });

        try {
            const accounts = await agentModel.find({ email: input.data, status: true })
                .collation(emailCollation).select("email sessionVersion").limit(2);
            if (accounts.length !== 1) {
                return res.status(404).json({ err: "No matching account found. Check your email and sign-in role." });
            }

            await sendCode("agent", input.data, accounts[0]);
            return res.status(200).json({ msg: "Verification code sent to your email." });
        } catch (err) {
            console.error("Password reset request failed", err.code || err.name);
            return res.status(503).json({ err: "Unable to send the code. Please try again." });
        }
    }

    static async verifyOtp(req, res) {
        try {
            const key = await verifyCode("agent", req.body);
            res.set("Cache-Control", "no-store");
            return res.status(200).json({ verified: true, key, msg: "OTP verified successfully" });
        } catch (err) {
            if (err instanceof ApiError) return res.status(err.status).json({ verified: false, err: err.message });
            console.error("OTP verification failed", err.code || err.name);
            return res.status(503).json({ verified: false, err: "Unable to verify the code. Please try again." });
        }
    }

    static async setNewPassword(req, res) {
        const email = recoveryEmail.safeParse(req.body?.email);
        const { key, new_password } = req.body || {};
        const expired = { err: "Your reset session is invalid or expired. Request a new code." };
        if (!email.success || typeof key !== "string" || !key) return res.status(400).json(expired);
        if (typeof new_password !== "string" || new_password.trim().length < 8 || bcrypt.truncates(new_password)) {
            return res.status(400).json({ err: "Use at least 8 characters and at most 72 bytes." });
        }

        try {
            const grant = await consumeResetKey("agent", email.data, key);
            if (!grant) return res.status(410).json(expired);

            const password = await bcrypt.hash(new_password, 10);
            const updated = await agentModel.updateOne({
                _id: grant.id, email: email.data, status: true,
                sessionVersion: grant.version === 0 ? { $in: [0, null] } : grant.version
            }, {
                $set: { password }, $inc: { sessionVersion: 1 }
            }, { collation: emailCollation });
            if (!updated.modifiedCount) return res.status(410).json(expired);

            try {
                getIO().in(agentRoom(grant.id)).disconnectSockets(true);
            } catch (err) {
                // The password and session version have already been updated.
                console.error("Agent socket disconnect failed", err.code || err.name);
            }

            return res.status(200).json({ msg: "Password changed successfully" });
        } catch (err) {
            console.error("Password reset failed", err.code || err.name);
            return res.status(503).json({ err: "Unable to change your password. Request a new code and try again." });
        }
    }

    // For agent use
    static async login(req, res) {
        const { email, password } = req.body;

        if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
            throw new ApiError(400, "email and password are required");
        }

        const agent = await agentModel.findOne({ email: email.trim(), status: true }).collation(emailCollation);
        if (!agent) {
            throw new ApiError(404, "Invalid email or password");
        }

        const isMatch = await bcrypt.compare(password, agent.password);
        if (!isMatch) {
            throw new ApiError(400, "Invalid email or password");
        }

        const token = signAgent(agent);

        return res.status(200).json({
            msg: "Login successful",
            data: { token },
            agent: { _id: agent._id }
        });
    }

    static async workspace(req, res) {
        const agent = req.agent;
        const offset = Number(req.query.offset) || 0;

        if (!Number.isInteger(offset) || Math.abs(offset) > 840) 
            throw new ApiError(400, "Invalid time zone.");
       
        const day = 86400000;
        const shift = offset * 60000;
        const today = Math.floor((Date.now() - shift) / day) * day + shift;
        const start = new Date(today - 6 * day);
        const filter = { agent_id: agent._id, status: "resolve" };

        const [pending, active, recent, activity] = await Promise.all([
            pendingChats(agent),

            activeChat(agent),

            agentChatQueueModel.find(filter).sort({ updatedAt: -1 }).limit(5).lean(),

            agentChatQueueModel.aggregate([
                { $match: { ...filter, updatedAt: { $gte: start } } },
                {
                    $group: {
                        _id: { $floor: { $divide: [{ $subtract: ["$updatedAt", start] }, day] } },
                        count: { $sum: 1 }
                    }
                }
            ])
        ]);

        const resolved = Array.from({ length: 7 }, (_, i) => ({
            date: new Date(start.getTime() + i * day),
            count: activity.find(row => row._id === i)?.count || 0
        }));

        return res.status(200).json({ agent: profileOf(agent), pending, active, recent, resolved });
    }

    static async getAgentQueueChats(req, res) {
        res.json({ data: await pendingChats(req.agent) });
    }

    static async joinCustomerChat(req, res) {
        const { chat_queue_id: id } = req.body;
        const agent = req.agent;

        if (!mongoose.isObjectIdOrHexString(id))
            throw new ApiError(400, "Invalid queue ID.");

        const filter = { _id: id, agent_id: agent._id, status: "pending" };
        const queue = await agentChatQueueModel.findOne(filter);

        if (!queue)
            throw new ApiError(409, "Chat no longer available.");

        // Compare and set the agent pointer, including for simultaneous joins from two tabs.
        const claimed = await agentModel.updateOne(
            { _id: agent._id, status: true, current_handle_chat_id: null },
            { $set: { current_handle_chat_id: id } }
        );

        if (!claimed.modifiedCount)
            throw new ApiError(409, "Resolve your current chat first.");

        try {
            // Older queue entries may predate the conversation's liveQueueId.
            const conversation = await conversationModel.findOneAndUpdate({
                _id: queue.conversation_id,
                property_id: agent.property_id,
                liveQueueId: {
                    $in: [null, queue._id]
                }
            }, { $set: { liveQueueId: queue._id } }, { returnDocument: "after" });

            if (!conversation)
                throw new ApiError(409, "Conversation unavailable.");

            const joined = await agentChatQueueModel.findOneAndUpdate(
                filter,
                {
                    $set: {
                        status: "ongoing", acceptedAt: new Date()
                    }
                },
                { returnDocument: "after" }
            );

            if (!joined) {
                // A visitor may have cancelled between the claim and the status change.
                await conversationModel.updateOne({ _id: queue.conversation_id, liveQueueId: queue._id },
                    { $unset: { liveQueueId: 1 } });
                throw new ApiError(409, "Chat no longer available.");
            }
            notifyStatus(joined);
            res.status(200).json({ chat_id: joined.chat_id, prev_chat: conversation.messages });
        } catch (error) {
            await agentModel.updateOne({ _id: agent._id, current_handle_chat_id: id }, { current_handle_chat_id: null });
            throw error;
        }
    }

    static async getAgentHandleChat(req, res) {
        const active = await activeChat(req.agent);
        res.status(200).json({ data: active, chat_id: active?.chat_id, prev_chat: active?.messages || [] });
    }

    static async resolveCustomerChat(req, res) {
        const { chat_id, queueId } = req.body;
        const agent = req.agent;
        if (typeof chat_id !== "string" || (queueId && queueId !== String(agent.current_handle_chat_id))) {
            throw new ApiError(400, "Invalid chat.");
        }
        const queue = await agentChatQueueModel.findOneAndUpdate({
            _id: agent.current_handle_chat_id, agent_id: agent._id, chat_id, status: "ongoing"
        }, { $set: { status: "resolve" } }, { returnDocument: "after" });
        if (!queue) throw new ApiError(409, "No matching active chat.");
        await Promise.all([
            conversationModel.updateOne({ _id: queue.conversation_id, liveQueueId: queue._id }, { $unset: { liveQueueId: 1 } }),
            agentModel.updateOne({ _id: agent._id, current_handle_chat_id: queue._id }, { current_handle_chat_id: null })
        ]);
        notifyStatus(queue);
        res.json({ msg: "Chat resolved." });
    }

    static async leaveQueue(req, res) {
        const visitor = await visitorQueue(req.body.visitorToken);
        const queue = await agentChatQueueModel.findOneAndUpdate(
            { _id: visitor._id, status: "pending" },
            { $set: { status: "cancelled" } },
            { returnDocument: "after" }
        );
        if (!queue) throw new ApiError(409, "This chat is no longer waiting.");
        await conversationModel.updateOne({ _id: queue.conversation_id, liveQueueId: queue._id },
            { $unset: { liveQueueId: 1 } });
        notifyStatus(queue);

        res.status(200).json({ status: queue.status });
    }

    static async userChatSendToAgent(req, res) {
        const queue = await visitorQueue(req.body.visitorToken);
        const data = await appendMessage(getIO(), queue, "user", req.body.query);

        res.status(200).json({ data });
    }

    static async agentChatSendToUser(req, res) {
        const { chatId, queueId, query } = req.body;

        if (typeof chatId !== "string" || (queueId && queueId !== String(req.agent.current_handle_chat_id))) {
            throw new ApiError(400, "Invalid chat.");
        }

        const queue = await agentChatQueueModel.findOne({
            _id: req.agent.current_handle_chat_id, agent_id: req.agent._id, chat_id: chatId, status: "ongoing"
        });

        if (!queue) throw new ApiError(409, "No matching active chat.");

        const data = await appendMessage(getIO(), queue, "agent", query);

        res.json({ data });
    }

    static async getSingleConversation(req, res) {
        const { conversationId, chatId } = req.body;

        const active = await activeChat(req.agent);

        if (!active || !(conversationId || chatId) || (conversationId && conversationId !== String(active.conversation_id))
            || (chatId && chatId !== active.chat_id)) {

            throw new ApiError(404, "Conversation not found.");
        }


        res.json({ data: { _id: active.conversation_id, chat_id: active.chat_id, messages: active.messages } });
    }
}

module.exports = AgentController;
