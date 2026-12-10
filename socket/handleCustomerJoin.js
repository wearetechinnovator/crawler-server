const agentChatQueueModel = require("../models/agentChatQueue.model");
const conversationModel = require("../models/conversation.model");
const { default: mongoose } = require("mongoose");


const handleCustomerJoin = async ({ data, socket, io }) => {
    socket.join(`agent:${data.agentId}`);

    if (Object.keys(data).length === 0) return;

    // Store data;
    const conversation = await conversationModel.findOne(
        { chat_id: data.chatId },
        { messages: 1 }
    );

    const lastMsg = conversation?.messages
        ?.filter(msg => msg.role === "user")
        .at(-1)?.content || "";

    await agentChatQueueModel.create({
        agent_id: new mongoose.Types.ObjectId(data.agentId),
        conversation_id: conversation._id,
        chat_id: data.chatId,
        join_date: Date.now(),
        last_msg: lastMsg
    })

    // Emit to agent;
    io.emit("new_customer_join", {
        chat_id: data.chatId,
        join_date: Date.now(),
        last_msg: lastMsg
    });
}


module.exports = {
    handleCustomerJoin
}