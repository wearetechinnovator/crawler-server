const assert = require("node:assert/strict");
const test = require("node:test");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const express = require("express");
const Redis = require("ioredis");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("../models/user.model");
const Agent = require("../models/agents.model");
const { initializeSocket } = require("../socket/socket");

const redis = new Redis({
    host: "127.0.0.1", port: Number(process.env.OTP_TEST_REDIS_PORT || 6379),
    lazyConnect: true, retryStrategy: () => null
});
const sendOtpEmail = test.mock.fn(async () => {});
require.cache[require.resolve("../db/qdrant")] = { loaded: true, exports: {} };
require.cache[require.resolve("../db/redis")] = { loaded: true, exports: redis };
require.cache[require.resolve("../service/sendOtpEmail")] = {
    loaded: true, exports: { sendOtpEmail, OTP_VALIDITY_MINUTES: 5 }
};
const controller = require("./user.controller");
const agentController = require("./agent.controller");
const email = `${randomUUID()}@example.test`;
const reply = { status: status => ({ json: body => ({ status, body }) }) };

test("malformed recovery inputs cannot reach Redis", async t => {
    const connection = t.mock.method(redis, "duplicate", () => { throw Error("unexpected Redis call"); });
    for (const handler of [controller, agentController]) {
        for (const otp of [undefined, null, ["123456"], "12345", "1234567", "12a456"]) {
            assert.equal((await handler.verifyOtp({ body: { email, otp } }, reply)).status, 400);
        }
        for (const body of [{ email: "invalid" }, { email, key: [] }, { email }]) {
            assert.equal((await handler.setNewPassword({ body }, reply)).status, 400);
        }
    }
    assert.equal(connection.mock.callCount(), 0);
});

// Opt in with local Redis and MongoDB ports. No messages are delivered.
test("OTP expiry, retries, role isolation and single-use password resets", {
    skip: !process.env.OTP_TEST_REDIS_PORT || !process.env.OTP_TEST_MONGO_PORT
}, async t => {
    const db = "recovery_" + randomUUID();
    process.env.JWT_SECRET = randomUUID();
    process.env.JWT_AGENT_SECRET = randomUUID();
    await mongoose.connect(`mongodb://127.0.0.1:${process.env.OTP_TEST_MONGO_PORT}/${db}`, { serverSelectionTimeoutMS: 3000 });
    const admin = "forgot_password:admin:" + email;
    const agent = "forgot_password:agent:" + email;
    t.after(async () => {
        if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        await redis.del(admin, agent, admin + ":reset", agent + ":reset");
        redis.disconnect();
    });
    const password = await bcrypt.hash("old-password", 4);
    const user = await User.create({ email: email.toUpperCase(), password });
    await User.collection.updateOne({ _id: user._id }, { $unset: { sessionVersion: 1 } });
    const staff = await Agent.create({ user_id: user._id, property_id: new mongoose.Types.ObjectId(), email, password });

    const app = express();
    app.use(express.json());
    app.use("/users", require("../routes/user.route"));
    app.use("/agent", require("../routes/agent.route"));
    app.use((err, req, res, next) => res.status(err.status || 500).json({ err: err.message }));
    const server = app.listen(0, "127.0.0.1");
    const io = initializeSocket(server);
    t.after(() => io.close());
    await once(server, "listening");
    const post = async (path, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        return { status: response.status, ...await response.json() };
    };
    const issue = async resource => {
        const result = await post(resource + "/forgot-pass", { email: " " + email.toUpperCase() + " " });
        assert.equal(result.status, 200);
        return sendOtpEmail.mock.calls.at(-1).arguments[1];
    };
    const verify = (otp, resource = "users") => post(resource + "/verify-otp", { email, otp });
    const reset = (key, resource = "users", new_password = "new-password") =>
        post(resource + "/set-new-password", { email, key, new_password });

    const missing = { body: { email: "missing-" + email } };
    const notFound = await controller.forgotEmail(missing, reply);
    assert.equal(notFound.status, 404);
    assert.ok(notFound.body.err);
    assert.deepEqual(await agentController.forgotEmail(missing, reply), notFound);
    await Agent.updateOne({ _id: staff._id }, { status: false });
    const inactive = await agentController.forgotEmail({ body: { email, userType: "admin" } }, reply);
    assert.deepEqual(inactive, notFound);
    assert.equal(sendOtpEmail.mock.callCount(), 0);
    assert.equal(await redis.exists(admin, agent), 0);
    await Agent.updateOne({ _id: staff._id }, { status: true });

    await controller.forgotEmail({ body: { email } }, reply);
    const delivered = sendOtpEmail.mock.calls.at(-1).arguments[1];
    sendOtpEmail.mock.mockImplementationOnce(async () => { throw Error("Simulated mail delivery failure"); });
    const failed = await controller.forgotEmail({ body: { email } }, reply);
    assert.equal(failed.status, 503);
    const accepted = await verify(delivered);
    assert.equal(accepted.verified, true);
    await redis.pexpire(admin + ":reset", 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await reset(accepted.key)).status, 410);

    const oldAdmin = await post("users/login", { email, password: "old-password" });
    const oldAgent = await post("agent/login", { email, password: "old-password" });
    const first = await issue("users");
    assert.equal((await verify(first, "agent")).status, 400);
    assert.equal((await post("agent/verify-otp", { email, otp: first, userType: "admin" })).status, 400);
    for (let i = 0; i < 4; i++) assert.equal((await verify("000000")).status, 400);
    assert.equal((await verify("000000")).status, 429);
    assert.equal((await verify(first)).verified, false);

    const expired = await issue("users");
    await redis.pexpire(admin, 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await verify(expired)).verified, false);
    const code = await issue("users");
    const results = await Promise.all([verify(code), verify(code)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    const { key } = results.find(r => r.verified);
    assert.ok(key);
    assert.equal(await redis.exists(admin), 0);
    assert.ok(await redis.ttl(admin + ":reset") > 0);
    assert.equal((await reset(key, "agent")).status, 410);
    assert.equal((await post("users/set-new-password", { email: "other-" + email, key, new_password: "new-password" })).status, 410);
    assert.equal((await reset(randomUUID())).status, 410);
    assert.equal((await reset(key, "users", "abc")).status, 400);
    assert.equal((await reset(key, "users", "x".repeat(73))).status, 400);
    const changes = await Promise.all([reset(key), reset(key)]);
    assert.deepEqual(changes.map(r => r.status).sort(), [200, 410]);
    assert.equal((await post("users/check-token", { token: oldAdmin.data.token })).valid, false);
    assert.equal((await post("users/login", { email, password: "old-password" })).status, 400);
    const newAdmin = await post("users/login", { email, password: "new-password" });
    assert.equal(newAdmin.status, 200);
    assert.equal((await post("users/check-token", { token: newAdmin.data.token })).valid, true);
    assert.equal((await post("agent/login", { email, password: "old-password" })).status, 200);

    const previous = await verify(await issue("agent"), "agent");
    const next = await verify(await issue("agent"), "agent");
    assert.equal((await post("users/set-new-password", { email, key: next.key, userType: "agent", new_password: "agent-new" })).status, 410);
    assert.equal((await reset(previous.key, "agent")).status, 410);
    assert.equal((await reset(next.key, "agent", "shorter")).status, 400);
    assert.equal((await reset(next.key, "agent", "agent-new")).status, 200);
    assert.equal((await post("agent/login", { email, password: "agent-new" })).status, 200);
    assert.equal((await post("users/login", { email, password: "new-password" })).status, 200);
    assert.equal((await Agent.findById(staff._id)).sessionVersion, 1);
    const { authenticateAgent } = require("../middlewares/agentAuth.middleware");
    await assert.rejects(authenticateAgent(oldAgent.data.token), { status: 401 });
    assert.equal((await post("users/forgot-pass", { email })).status, 429);
});
