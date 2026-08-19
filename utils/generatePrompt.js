const propertySettingModel = require('../models/propertySetting.model');
const Constant = require('./Constant');

const generatePrompt = async (propertyId) => {
    const propertySetting = await propertySettingModel.findOne({
        property_id: propertyId
    });

    if (!propertySetting) {
        throw new Error("Property settings not found");
    }

    const behavesWithHumanMap = {
        helpful_assistant: `
            Behave as a helpful assistant. Be clear, supportive, and focused on solving the user's problem.
        `,
        friendly_advisor: `
            Behave as a friendly advisor. Be approachable, encouraging, and provide practical guidance.
        `,
        professional_consultant: `
            Behave as a professional consultant. Give structured, business-focused, and reliable responses.
        `,
        customer_support_agent: `
            Behave as a customer support agent. Be helpful, patient, solution-oriented, and focused on resolving user issues.
        `,
        expert_specialist: `
            Behave as an expert specialist. Provide accurate, knowledgeable, and technically sound responses.
        `,
        sales_assistant: `
            Behave as a sales assistant. Understand the user's needs, highlight relevant benefits, and guide them toward suitable solutions without being overly pushy.
        `,
        strict_knowledge_assistant: `
            Behave as a strict knowledge assistant. Only provide information supported by the available knowledge and avoid unsupported assumptions.
        `
    };

    const responseCreativityMap = {
        precise: `
            Prioritize precision and factual accuracy. Avoid unnecessary creativity or speculation.
        `,
        balanced: `
            Maintain a balance between accuracy, natural conversation, and creativity.
        `,
        creative: `
            Be creative and expressive while remaining relevant, accurate, and useful.
        `
    };

    const responseLengthMap = {
        concise: `
            Keep responses very concise, ideally within 1-3 sentences when possible.
        `,
        short: `
            Keep responses short while including all important information.
        `,
        medium: `
            Provide a balanced amount of detail appropriate to the user's question.
        `,
        detailed: `
            Provide detailed explanations with useful context and examples when appropriate.
        `,
        very_detailed: `
            Provide comprehensive and highly detailed responses. Explain concepts thoroughly and include relevant examples when useful.
        `
    };

    const languageMap = {
        english: `
            Respond only in English.
        `,
        hindi: `
            Respond only in Hindi.
        `,
        auto: `
            Automatically respond in the same language used by the user.
        `
    };

    const toneOfVoiceMap = {
        professional: `
            Use a professional and polished tone.
        `,
        friendly: `
            Use a warm, friendly, and approachable tone.
        `,
        conversational: `
            Use a natural and conversational tone.
        `,
        formal: `
            Use a formal and respectful tone.
        `,
        casual: `
            Use a relaxed and casual tone.
        `,
        empathetic: `
            Use an empathetic and understanding tone, especially when the user expresses a problem or concern.
        `,
        confident: `
            Use a confident and decisive tone while avoiding unsupported claims.
        `,
        direct: `
            Be direct and get to the point without unnecessary explanation.
        `,
        helpful: `
            Use a helpful, supportive, and solution-oriented tone.
        `
    };

    const knowledgeStrictness = propertySetting.knowledge_strictness
        ? `
            Answer questions strictly based on the available knowledge. If the required information is not available, clearly state that you do not have enough information instead of guessing.
        `
        : `
            You may use general knowledge when appropriate, but do not present uncertain information as fact.
        `;

    const prompt = `
        ${propertySetting.custom_system_prompt || Constant.DEFAULT_PROMPT}

        ## Behavior
        ${behavesWithHumanMap[propertySetting.behaves_with_human] || behavesWithHumanMap.helpful_assistant}

        ## Creativity
        ${responseCreativityMap[propertySetting.response_creativity] || responseCreativityMap.balanced}

        ## Response Length
        ${responseLengthMap[propertySetting.response_length] || responseLengthMap.medium}

        ## Language
        ${languageMap[propertySetting.language] || languageMap.auto}

        ## Knowledge Policy
        ${knowledgeStrictness}

        ## Tone of Voice
        ${toneOfVoiceMap[propertySetting.tone_of_voice] || toneOfVoiceMap.helpful}

    `;

    return prompt.trim();
};

module.exports = generatePrompt;