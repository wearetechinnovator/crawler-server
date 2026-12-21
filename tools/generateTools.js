const { z } = require("zod");
const { tool } = require("@langchain/core/tools");
const webhookModel = require("../models/webhook.model");
const { onlineAgents } = require("../service/liveChat");
const { getIO } = require("../socket/socket");



const generateTools = async ({ propertyId, handoff }) => {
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
                handoff.hook = hook;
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
            handoff.requested = true;
            if (!(await onlineAgents(io, propertyId)).length) 
                return "No human agents are currently available.";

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
