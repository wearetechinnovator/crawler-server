const { default: mongoose } = require("mongoose");
const agentChatQueueModel = require("../models/agentChatQueue.model");
const agentModel = require("../models/agents.model");
const ApiError = require("../utils/ApiError");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const conversationModel = require("../models/conversation.model");
const { getIO } = require("../socket/socket");
const eventEmitter = require("../events/event");



class AgentController {
    // For admin use
    static async addAgent(req, res) {
        const { propertyId, name, email, phone, password, address } = req.body;
        const data = req.data; // from auth middleware

        if ([propertyId, name, email, phone, password].some(f => !f || f === '')) {
            throw new ApiError(400, "required fields are empty");
        }

        // is exists;
        const isExist = await agentModel.findOne({ email });
        if (isExist) {
            throw new ApiError(409, "This agent already exist.");
        }

        // hash password;
        const hashSalt = bcrypt.genSaltSync(5);
        const hashPass = bcrypt.hashSync(password, hashSalt);

        // insert data;
        const insert = await agentModel.create({
            user_id: data.id,
            property_id: propertyId,
            password: hashPass,
            name, email, phone, address
        })

        if (!insert) {
            throw new ApiError(500, "Agent not created, something went wrong!");
        }

        return res.status(200).json({ data: insert, msg: 'Agent create successfully' });

    }

    static async getAgent(req, res) {
        const id = req.params.id;
        const data = req.data; // from auth middleware;

        const agent = await agentModel.findOne({
            _id: id,
            user_id: data.id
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

        const agentData = await agentModel.find({
            user_id: data.id, property_id: propertyId
        }).sort({ _id: -1 })


        return res.status(200).json({ data: agentData });
    }

    static async updateAgent(req, res) {
        const { id, propertyId, name, email, phone, address, status } = req.body;
        const data = req.data; // from auth middleware

        if ([id, propertyId, name, email, phone].some(f => !f || f === '')) {
            throw new ApiError(400, "required fields are empty");
        }

        // is exists;
        const isExist = await agentModel.findOne({
            email,
            _id: {
                $ne: id,
            },
        });
        if (isExist) {
            throw new ApiError(409, "This agent already exist.");
        }

        const update = await agentModel.updateOne({ _id: id }, {
            $set: {
                name, email, phone, address,
                status: status === "true"
            }
        })

        if (update.modifiedCount === 0) {
            throw new ApiError(500, "Data not update yet, Something went wrong!");
        }

        return res.status(200).json({
            msg: 'Agent update successfully',
            data: {
                name, email, phone, address,
                _id: id, status: status === "true"
            }
        })

    }

    static async removeAgent(req, res) {
        const id = req.params.id;
        const data = req.data; // from auth middleware;

        // remove
        const remove = await agentModel.deleteOne({
            user_id: data.id,
            _id: id
        })

        if (!remove) {
            throw new ApiError(500, "Agent not delete yet, Something went wrong!")
        }

        return res.status(200).json({ msg: 'Agent delete successfully' })
    }

    static async changePassword(req, res) {
        const { current_password, new_password, id } = req.body;
        const data = req.data; // from auth middleware;

        if ([current_password, new_password, id].some(f => !f || f === '')) {
            throw new ApiError(400, "required fields are empty");
        }

        const agentData = await agentModel.findOne({ _id: id });

        if (!agentData) {
            throw new ApiError(404, "agent not found");
        }

        const isMatch = await bcrypt.compare(current_password, agentData.password);
        if (!isMatch) {
            throw new ApiError(400, "Current password is incorrect");
        }

        // hashing new password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(new_password, salt);


        const updateUser = await agentModel.updateOne({ user_id: data.id, _id: id }, {
            $set: {
                password: hashedPassword
            }
        })

        if (updateUser.modifiedCount === 0) {
            throw new ApiError(500, "Password change failed");
        }

        return res.status(200).json({
            msg: "Password changed successfully"
        });
    }

    // For agent use
    static async login(req, res) {
        const { email, password } = req.body;

        if (!email || !password) {
            throw new ApiError(400, "email and password are required");
        }

        const agent = await agentModel.findOne({ email });
        if (!agent) {
            throw new ApiError(404, "Invalid email or password");
        }

        const isMatch = await bcrypt.compare(password, agent.password);
        if (!isMatch) {
            throw new ApiError(400, "Invalid phone or password");
        }

        const token = jwt.sign({ id: agent._id }, process.env.JWT_AGENT_SECRET);

        return res.status(200).json({
            msg: "Login successful",
            data: { token },
            agent: { _id: agent._id }
        });
    }

    static async getAgentQueueChats(req, res) {
        const agentId = req.agent.id;

        const getQueueChat = await agentChatQueueModel.find({
            agent_id: agentId,
            status: 'pending'
        })

        res.status(200).json({ data: getQueueChat });
    }

    static async joinCustomerChat(req, res) {
        const { chat_queue_id } = req.body;
        const agentId = req.agent.id;

        // First check this chat available or not
        const checkChatQueue = await agentChatQueueModel.findOne({
            _id: chat_queue_id, status: 'pending'
        });

        if (!checkChatQueue) {
            throw new ApiError(400, "Chat not available");
        }


        // Check agent alread handle a chat or not
        // if Agent already a chat and not resolve this chat so can't join another chat
        const getAgent = await agentModel.findOne({ _id: agentId });

        if (getAgent.current_handle_chat_id) {
            const getQueueChat = await agentChatQueueModel.findOne({ _id: getAgent.current_handle_chat_id });
            if (getQueueChat.status === 'ongoing') {
                throw new ApiError(500, "Your current chat is ongoing please resolve it.")
            }
        }


        // Update agent model
        const updateAgent = await agentModel.updateOne({ _id: agentId }, {
            $set: {
                current_handle_chat_id: new mongoose.Types.ObjectId(chat_queue_id)
            }
        })

        if (updateAgent.modifiedCount === 0) {
            throw new ApiError(500, "Something went wrong, You can't join this chat");
        }


        // Get Previous chat with customer and bot;
        const previousChat = await conversationModel.findOne(
            { _id: checkChatQueue.conversation_id }, { messages: 1 }
        );

        // Update chat queue status
        await agentChatQueueModel.updateOne({ _id: chat_queue_id }, {
            $set: {
                status: 'ongoing'
            }
        })

        return res.status(200).json({
            msg: 'Joined successfully',
            prev_chat: previousChat.messages,
            chat_id: checkChatQueue.chat_id
        });
    }

    static async getAgentHandleChat(req, res) {
        const agentId = req.agent.id;

        // First check agent is exist or not;
        const agentData = await agentModel.findOne({ _id: agentId, status: true })
        if (!agentData) {
            throw new ApiError(404, "Agent not found!");
        }

        // Check any ongoing chat available or not;
        if (agentData.current_handle_chat_id === null || !agentData.current_handle_chat_id) {
            return res.status(400).json({ data: null, msg: "No chat is currently ongoing" })
        }

        // Get Conversation id;
        const agentChatQueue = await agentChatQueueModel.findOne({
            _id: agentData.current_handle_chat_id
        })

        // Get Data
        const previousChat = await conversationModel.findOne(
            { _id: agentChatQueue.conversation_id }, { messages: 1, chat_id: 1 }
        );

        return res.status(200).json({
            prev_chat: previousChat.messages,
            chat_id: previousChat.chat_id,
        })
    }

    static async resolveCustomerChat(req, res) {
        let { chat_id } = req.body;
        const agentId = req.agent.id;

        if (!chat_id) {
            throw new ApiError(400, "Queue chat id is empty!");
        }

        // Check AgentchatQueue status;
        const agentChatQueue = await agentChatQueueModel.findOne({ chat_id: chat_id });
        if (!agentChatQueue) {
            throw new ApiError(404, "Chat not found!");
        }
        if (agentChatQueue.status !== 'ongoing') {
            throw new ApiError(500, "Only ongoing chat are resolve!");
        }

        // Change AgentchatQueue status;
        const updateChatQueue = await agentChatQueueModel.updateOne({ chat_id: chat_id }, {
            $set: {
                status: 'resolve'
            }
        })

        // Update agent
        const updateAgent = await agentModel.updateOne({ _id: agentId }, {
            $set: {
                current_handle_chat_id: null
            }
        })

        // Connect customer with bot


        return res.status(200).json({ msg: `${agentChatQueue.chat_id} is successfully resolve` });
    }

    static async userChatSendToAgent(req, res) {
        const { agentId, chatId, query, propertyId } = req.body;
        const io = getIO();

        if ([agentId, chatId, query].some(f => !f || f === "")) {
            throw new ApiError(404, "Required fields are empty!");
        }

        /**
         * Check valid chat id or not
         *  - First check conversation model.
         *  - Check agentChatQueue model.
        */
        const conversationData = await conversationModel.findOne({ chat_id: chatId });
        if (!conversationData) {
            throw new ApiError(404, "Invalid chat id, Conversation not found")
        }

        const agentChatQueueData = await agentChatQueueModel.findOne({ chat_id: chatId })
        if (!agentChatQueueData) {
            throw new ApiError(404, "Invalid chat id, Conversation not found");
        } else if (agentChatQueueData.status === "pending") {
            throw new ApiError(404, "Please wait sometime until agent join");
        }


        /**
         * Check valid agent or not
         *  - First check agent model.
         *  - then check agent and chat are belong same property or not.
        */
        const agentData = await agentModel.findOne({ _id: agentId, status: true });
        if (!agentData) {
            throw new ApiError(404, "Invalid agent, Agent not found");
        } else if (agentData.agent_status === "offline") {
            throw new ApiError(500, "Please wait sometime, agent are offline now");
        }

        if (String(agentData.property_id) !== String(conversationData.property_id)) {
            throw new ApiError(500, "Invalid property id, agent belong different property!");
        }


        // Save Conversation;
        const saveConversation = await conversationModel.findOneAndUpdate(
            {
                property_id: propertyId,
                chat_id: chatId
            },
            {
                $push: {
                    messages: {
                        role: "user",
                        content: query
                    }
                }
            },
            {
                upsert: true,
                new: true,
                runValidators: true
            }
        );

        if (!saveConversation) {
            throw new ApiError(500, "Conversation not send, something went wrong!");
        }

        const lastMessage = saveConversation.messages[saveConversation.messages.length - 1];

        // Send updated conversation to agent
        io.to(`agent:${String(agentId)}`).emit("customer:new_message", lastMessage);

        return res.status(200).json({ msg: "Message send successfully" })
    }

    static async agetChatSendToUser(req, res) {
        const { chatId, query } = req.body;
        const agentId = req.agent.id;
        const io = getIO();

        if ([chatId, query].some(f => !f || f === "")) {
            throw new ApiError(404, "Required fields are empty!");
        }

        /**
         * Check valid chat id or not
         *  - First check conversation model.
         *  - Check agentChatQueue model.
        */
        const conversationData = await conversationModel.findOne({ chat_id: chatId });
        if (!conversationData) {
            throw new ApiError(404, "Invalid chat id, Conversation not found")
        }

        const agentChatQueueData = await agentChatQueueModel.findOne({ chat_id: chatId })
        if (!agentChatQueueData) {
            throw new ApiError(404, "Invalid chat id, Conversation not found");
        } else if (agentChatQueueData.status === "pending") {
            throw new ApiError(404, "Please wait sometime until agent join");
        }


        // Save Conversation;
        const saveConversation = await conversationModel.findOneAndUpdate(
            {
                property_id:conversationData.property_id,
                chat_id: chatId
            },
            {
                $push: {
                    messages: {
                        role: "agent",
                        content: query
                    }
                }
            },
            {
                upsert: true,
                new: true,
                runValidators: true
            }
        );

        if (!saveConversation) {
            throw new ApiError(500, "Conversation not send, something went wrong!");
        }

        const lastMessage = saveConversation.messages[saveConversation.messages.length - 1];

        // Send updated conversation to agent
        io.to(`agent:${String(agentId)}`).emit("agent:new_message", lastMessage);

        return res.status(200).json({ msg: "Message send successfully", data:  lastMessage})
    }

    static async getSingleConversation(req, res) {
        const { conversationId, chatId } = req.body;
        console.log(req.body)

        if (!conversationId && !chatId) {
            throw new ApiError(400, "required fields are empty")
        }

        const conversationData = await conversationModel.findOne({
            $or: [
                { _id: conversationId },
                { chat_id: chatId }
            ]
        })

        return res.status(200).json({ data: conversationData })
    }
}

module.exports = AgentController;
