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

const recoveryLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { err: "Too many code requests. Please try again in 10 minutes." }
});

const webhookCallLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    ipv6Subnet: 56,
    legacyHeaders: false,
    message: {
        err: "Too many submissions. Please try again later."
    }
});

module.exports = { 
    loginLimit, recoveryLimit, webhookCallLimit 
};
