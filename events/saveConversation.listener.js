const eventEmitter = require('./event');
const conversationModel = require("../models/conversation.model");


eventEmitter.on("save-conversation", async ({userId, propertyId, query, botReply, ip_address, chat_id }) => {
    try {
        await conversationModel.updateOne(
            { chat_id: chat_id },
            {
                $push: {
                    messages: {
                        $each: [
                            { role: 'user', content: query },
                            { role: 'bot', content: botReply }
                        ]
                    }
                },
                user_id: userId,
                property_id: propertyId,
                chat_id: chat_id,
                ip_address: ip_address
            },
            { upsert: true }
        );

    } catch (err) {
        console.log("[*]Chat Save Error: ", err)
    }
})
