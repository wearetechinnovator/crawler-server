const { createHash } = require("node:crypto");
const jwt = require("jsonwebtoken");
const ownedProperty = require("../utils/ownedProperty");
const { Server } = require("socket.io");
const { authenticateAgent } = require("../middlewares/agentAuth.middleware");
const { agentRoom, visitorRoom, visitorQueue, visitorSnapshot } = require("../service/liveChat");

let io;

const initializeSocket = (server) => {
    io = new Server(server, {
        cors: { origin: process.env.SOCKET_CORS_ORIGIN, methods: ["GET", "POST"] }
    });

    io.on("connection", socket => {
        const subscribe = room => async (payload, ack) => {
            try {
                const { propertyId, token } = payload || {};
                const { id } = jwt.verify(token, process.env.JWT_SECRET);
                await ownedProperty(propertyId, id);
                await socket.join(room + ":" + propertyId);
                if (typeof ack === "function") ack({ ok: true });
            } catch {
                if (typeof ack === "function") ack({ ok: false });
            }
        };
        socket.on("join_crawl", subscribe("crawl"));
        socket.on("check_crawl", subscribe("property"));

        socket.on("agent_join", async (token, ack) => {
            if (typeof ack !== "function") return;
            try {
                const agent = await authenticateAgent(token);
                const room = agentRoom(agent._id);
                const session = "session:" + createHash("sha256").update(token).digest("hex");
                await socket.join([room, session]);
                socket.data.agentSession = session;
                socket.data.inbox = room;
                ack({ ok: true });
            } catch {
                ack({ error: "Unable to join the agent inbox." });
            }
        });

        // Remove every tab of this login from routing before showing the login page.
        socket.on("agent_leave", async ack => {
            const { agentSession, inbox } = socket.data;
            if (agentSession && inbox) {
                io.in(agentSession).socketsLeave(inbox);
                socket.to(agentSession).emit("agent:signed_out");
                io.in(agentSession).socketsLeave(agentSession);
            }
            if (typeof ack === "function") ack({ ok: true });
        });

        socket.on("visitor:join_chat", async (token, ack) => {
            if (typeof ack !== "function") return;
            try {
                const queue = await visitorQueue(token);
                await socket.join(visitorRoom(queue._id));
                // Read again after subscribing so a concurrent join/resolve is visible.
                const current = await visitorQueue(token);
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
