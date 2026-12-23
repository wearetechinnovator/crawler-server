const jwt = require("jsonwebtoken");
const ApiError = require("../utils/ApiError");
const User = require("../models/user.model");

async function authenticateAdmin(token) {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    if (!claims.id || claims.aud || claims.version !== undefined) {
        throw new ApiError(401, "Invalid admin session");
    }
    const user = await User.findById(claims.id).select("sessionVersion");
    if (!user || (claims.sessionVersion ?? 0) !== user.sessionVersion) {
        throw new ApiError(401, "Please sign in again.");
    }
    return claims;
}

const authMiddleware = async (req, res, next) => {
    try {
        const METHOD = req.method;
        let TOKEN;

        // Check GET or POST method;
        if (METHOD === "GET") {
            TOKEN = req.headers['x-crawler'];
        } else {
            TOKEN = req.body.token;
        }

        if (!TOKEN) throw new ApiError(401, "No Token Provided");


        req.data = await authenticateAdmin(TOKEN);

        next();
    } catch (error) {
        throw new ApiError(401, "Unauthorized users");
    }

}

module.exports = authMiddleware;
module.exports.authenticateAdmin = authenticateAdmin;
