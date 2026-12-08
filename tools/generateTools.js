const { z } = require("zod");
const { tool } = require("@langchain/core/tools");
const webhookModel = require("../models/webhook.model");
const { tempCache } = require("../db/tempCache");
const conversationModel = require("../models/conversation.model");
const agentModel = require("../models/agents.model");



const generateTools = async ({ propertyId, chatId }) => {
    const webhooks = await webhookModel.find({
        property_id: propertyId,
        is_del: false,
        status: "true"
    });


    // Generate dynamic webhook tools
    const formTool = webhooks.map((hook) => {
        const toolName = hook.webhook_name.toLowerCase().replace(/[^a-z0-9_-]/g, "_");

        return tool(
            async (input) => {
                tempCache.set(`${propertyId}:${chatId}`,  hook);
                return "Form generation initiated. Ask the user to fill out the form.";
            },
            {
                name: toolName,
                description: hook.description,
                schema: z.object({})
            }
        );
    });


    // Human agent connection tool
    const agentTool = tool(
        async () => {
            // io.to(socketId).emit("connect_human_agent", {
            //     message: "Connecting you with a human agent..."
            // });

            // Update conversation table;
            // await conversationModel.updateOne({ chat_id: chatId }, {
            //     $set: {
            //        user_request_time: new Date
            //     }
            // })

            // First check human agent available or not and online;
            const getAgent = await agentModel.find({
                property_id: propertyId,
                status: true,
                agent_status: 'online'
            })

            if (getAgent.length === 0) {
                return "There are no human agent currently available!";
            }

            return "Human agent connection request has been initiated.";
        },
        {
            name: "connect_human_agent",
            description: `
                Connect the user with a human support agent.

                Use when:
                - First check all available form tool if form tool not available then do it.
                - User explicitly requests human support.
                - User needs assistance from a human.
                - Human intervention is required.
            `,
            schema: z.object({})
        }
    );

    return [...formTool, agentTool];
};

module.exports = {
    generateTools
};
