const eventEmitter = require('./event');
const conversationModel = require("../models/conversation.model");


eventEmitter.on("save-conversation", async ({userId, propertyId, query, botReply, ip_address, chat_id }) => {
    try {
        await conversationModel.updateOne(
            { user_id: userId, property_id: propertyId, chat_id },
            {
                $push: {
                    messages: {
                        $each: [
                            { role: 'user', content: query },
                            { role: 'bot', content: botReply }
                        ]
                    }
                },
                $set: {
                    ip_address
                }
            },
            { upsert: true }
        );

    } catch (err) {
        console.log("[*]Chat Save Error: ", err)
    }
})
