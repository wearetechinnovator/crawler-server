const crypto = require("crypto");
const { z } = require("zod");
const redis = require("../db/redis");
const { sendOtpEmail, OTP_VALIDITY_MINUTES } = require("./sendOtpEmail");
const ApiError = require("../utils/ApiError");

const recoveryEmail = z.string().trim().max(254).email().toLowerCase();
const MAX_OTP_ATTEMPTS = 5;
const RESET_TTL = 5 * 60;
// A reconnect would lose the WATCH on an in-flight verification.
const recoveryRedis = { lazyConnect: true, retryStrategy: () => null, connectTimeout: 5000, commandTimeout: 5000 };

async function sendCode(role, email, account) {
    const client = redis.duplicate(recoveryRedis);
    try {
        const otp = crypto.randomInt(100000, 1000000).toString();
        const key = `forgot_password:${role}:${email}`;
        const challenge = { id: account.id, version: account.sessionVersion, otp, attempts: 0 };

        // A failed resend must not replace the last code that was delivered.
        await client.connect();
        await sendOtpEmail(account.email, otp);
        const results = await client.multi()
            .set(key, JSON.stringify(challenge), "EX", OTP_VALIDITY_MINUTES * 60)
            .del(`${key}:reset`)
            .exec();
        for (const [error] of results) {
            if (error) throw error;
        }
    } finally {
        client.disconnect();
    }
}

async function verifyCode(role, body) {
    const email = recoveryEmail.safeParse(body?.email);
    const otp = body?.otp;
    if (!email.success || (typeof otp !== "string" && typeof otp !== "number") || !/^\d{6}$/.test(otp)) {
        throw new ApiError(400, "Enter a valid email and a 6-digit code.");
    }

    const key = `forgot_password:${role}:${email.data}`;
    const invalid = new ApiError(400, "Invalid or expired code.");
    // WATCH is connection-specific. Never share it across requests.
    const client = redis.duplicate(recoveryRedis);
    try {
        while (true) {
            await client.watch(key);
            const saved = await client.get(key);
            if (!saved) throw invalid;
            const challenge = JSON.parse(saved);
            if (!challenge?.id || !challenge.otp) throw invalid;
            const ttl = await client.pttl(key);
            if (ttl <= 0) throw invalid;

            if (challenge.otp !== String(otp)) {
                const locked = ++challenge.attempts >= MAX_OTP_ATTEMPTS;
                const transaction = client.multi();
                if (locked) transaction.del(key);
                else transaction.set(key, JSON.stringify(challenge), "PX", ttl, "XX");
                const result = await transaction.exec();
                if (!result) continue;
                if (result[0][0]) throw result[0][0];
                if (locked) {
                    throw new ApiError(429, "Too many attempts. Request a new code.");
                }
                throw invalid;
            }

            const resetKey = crypto.randomUUID();
            const grant = { id: challenge.id, version: challenge.version, key: resetKey };
            const result = await client.multi()
                .del(key)
                .set(`${key}:reset`, JSON.stringify(grant), "EX", RESET_TTL)
                .exec();
            if (!result || result[0][1] !== 1) throw invalid;
            if (result[1][0]) throw result[1][0];
            return resetKey;
        }
    } finally {
        client.disconnect();
    }
}

async function consumeResetKey(role, email, key) {
    const reset = `forgot_password:${role}:${email}:reset`;
    const client = redis.duplicate(recoveryRedis);
    try {
        await client.watch(reset);
        const saved = await client.get(reset);
        const grant = saved && JSON.parse(saved);
        if (!grant || grant.key !== key) return null;

        const result = await client.multi().del(reset).exec();
        return result?.[0][1] === 1 ? grant : null;
    } finally {
        client.disconnect();
    }
}

module.exports = { recoveryEmail, sendCode, verifyCode, consumeResetKey };
