const jwt = require("jsonwebtoken");
const Agent = require("../models/agents.model");
const ApiError = require("../utils/ApiError");

async function authenticateAgent(token) {
    let claims;
    try {
        claims = jwt.verify(token, process.env.JWT_AGENT_SECRET);
    } catch {
        throw new ApiError(401, "Please sign in again.");
    }
    if (!claims.id || claims.aud) throw new ApiError(401, "Invalid agent session.");
    const agent = await Agent.findOne({ _id: claims.id, status: true }).select("-password");
    if (!agent || (claims.version ?? 0) !== agent.sessionVersion) {
        throw new ApiError(401, "Please sign in again.");
    }
    return agent;
}

module.exports = async (req, res, next) => {
    req.agent = await authenticateAgent(req.headers["x-crawler"] || req.body?.token);
    next();
};

module.exports.authenticateAgent = authenticateAgent;
