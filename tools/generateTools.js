const { z } = require("zod");
const { tool } = require("@langchain/core/tools");
const webhookModel = require("../models/webhook.model");
const { onlineAgents } = require("../service/liveChat");
const { getIO } = require("../socket/socket");
const propertyModel = require("../models/property.model")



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

    const getContactInfo = tool(
        async () => {
            // Get contact info
            const propertyData = await propertyModel.findOne({ _id: propertyId });

            if (propertyData) {
                handoff.contactInfo = {
                    phone: propertyData?.property_phone || false,
                    email: propertyData?.property_email || false,
                    whatsapp: propertyData?.property_whatsapp || false,
                }
            }else{
                handoff.contactInfo = null;
            }


            return "";
        },
        {
            name: "contact_info",
            description: `
                Retrieve business contact details.
                Always use this tool when the user asks or try to get contact information,
                phone, email, WhatsApp, or how to reach the business.
                Return only relevant, available details. Never fabricate contact information.
            `,
            schema: z.object({})
        }
    );

    return [...formTool, agentTool, getContactInfo];
};

module.exports = {
    generateTools
};
