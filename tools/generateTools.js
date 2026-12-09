const { z } = require("zod");
const { tool } = require("@langchain/core/tools");
const webhookModel = require("../models/webhook.model");
const { tempCache, chatType } = require("../db/tempCache");
const conversationModel = require("../models/conversation.model");
const agentModel = require("../models/agents.model");
const { getIO } = require("../socket/socket");



const generateTools = async ({ propertyId, chatId }) => {
    const webhooks = await webhookModel.find({
        property_id: propertyId,
        is_del: false,
        status: "true"
    });
    const io = getIO();


    // Generate dynamic webhook tools
    const formTool = webhooks.map((hook) => {
        const toolName = hook.webhook_name.toLowerCase().replace(/[^a-z0-9_-]/g, "_");

        return tool(
            async (input) => {
                tempCache.set(chatId, hook);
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
            // First check human agent available or not and online;
            const getAgent = await agentModel.find({
                property_id: propertyId,
                status: true,
                agent_status: 'online'
            })

            if (getAgent.length === 0) {
                return "There are no human agent currently available!";
            }

            let minAgentId = null;
            let minCustomerCount = Infinity;

            getAgent.forEach((a) => {
                const agentRoom = `agent:${a._id}`;
                const members = io.sockets.adapter.rooms.get(agentRoom);

                const customerCount = members
                    ? Math.max(0, members.size - 1)
                    : 0;

                if (customerCount < minCustomerCount) {
                    minCustomerCount = customerCount;
                    minAgentId = a._id;
                }
            });

            chatType.set(chatId, minAgentId);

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
