const { rateLimit } = require("express-rate-limit");

const loginLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    ipv6Subnet: 56,
    legacyHeaders: false,
    message: {
        success: false,
        err: 'Too many attempts. Please try again after 10 minutes.'
    }
});

module.exports = { loginLimit };