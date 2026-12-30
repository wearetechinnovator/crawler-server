const { createHash } = require("node:crypto");
const ApiError = require("../utils/ApiError");
const jwt = require("jsonwebtoken");
const ownedProperty = require("../utils/ownedProperty");
const { Server } = require("socket.io");
const { authenticateAgent } = require("../middlewares/agentAuth.middleware");
const { authenticateAdmin } = require("../middlewares/auth.middleware");
const { agentRoom, visitorRoom, visitorQueue, visitorSnapshot } = require("../service/liveChat");

let io;

const initializeSocket = (server, service = "chat") => {
    io = new Server(server, {
        cors: { origin: process.env.SOCKET_CORS_ORIGIN, methods: ["GET", "POST"] }
    });

    io.use(async (socket, next) => {
        const { role, token, propertyId } = socket.handshake.auth || {};
        try {
            if (!token || typeof token !== "string") throw new ApiError(401, "Invalid socket credentials");

            if (service === "crawl" && role === "crawl") {
                const claims = await authenticateAdmin(token);
                const property = await ownedProperty(propertyId, claims.id);
                // A connected former owner must not receive jobs started by the new owner.
                socket.data.crawlRoom = property._id + ":" + claims.id;
            } else if (service === "chat" && role === "agent") {
                const agent = await authenticateAgent(token);
                socket.data.inbox = agentRoom(agent._id);
                socket.data.agentSession = "session:" + createHash("sha256").update(token).digest("hex");
            } else if (service === "chat" && role === "visitor") {
                const queue = await visitorQueue(token);
                socket.data.queueId = queue._id;
            } else {
                throw new ApiError(401, "Invalid socket credentials");
            }
            socket.data.role = role;
        } catch (err) {
            const error = new Error("Socket authentication failed.");
            error.data = { status: err.status || (err instanceof jwt.JsonWebTokenError ? 401 : 503) };
            return next(error);
        }
        next();
    });

    io.on("connection", socket => {
        const { role, crawlRoom, inbox, agentSession, queueId } = socket.data;
        if (role === "crawl") {
            socket.join("property:" + crawlRoom);
            if (socket.handshake.auth.progress === true) socket.join("crawl:" + crawlRoom);
            return;
        }

        if (role === "agent") {
            socket.join([inbox, agentSession]);
            socket.on("agent_leave", ack => {
                socket.nsp.in(agentSession).socketsLeave(inbox);
                socket.to(agentSession).emit("agent:signed_out");
                if (typeof ack === "function") ack({ ok: true });
                socket.nsp.in(agentSession).disconnectSockets(true);
            });
            return;
        }

        socket.join(visitorRoom(queueId));
        socket.on("visitor:join_chat", async ack => {
            if (typeof ack !== "function") return;
            try {
                // Read again after subscribing so a concurrent join/resolve is visible.
                const current = await visitorQueue(socket.handshake.auth.token);
                ack(await visitorSnapshot(current));
            } catch (err) {
                ack({ error: err.status || 500 });
            }
        });
    });
    return io;
};

const getIO = () => {
    if (!io) throw new Error("Socket.IO not initialized");
    return io;
};

module.exports = { initializeSocket, getIO };
