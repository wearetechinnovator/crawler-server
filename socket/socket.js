const { Server } = require("socket.io");
const { handleCustomerJoin } = require("./handleCustomerJoin");

let io;

const initializeSocket = (server) => {
    io = new Server(server, {
        cors: {
            origin: process.env.SOCKET_CORS_ORIGIN,
            methods: ["GET", "POST"]
        }
    });


    io.on("connection", (socket) => {
        socket.on("join_crawl", ({ propertyId }) => {
            socket.join(`crawl:${propertyId}`);
        });

        socket.on("check_crawl", ({ propertyId }) => {
            socket.join(`property:${propertyId}`);
        });

        socket.on("agent_join", (agentId) => {
            socket.join(`agent:${agentId}`);
        })

        socket.on("customer_join", async (data) => {
            handleCustomerJoin({data, socket, io});
        })

        socket.on("join_conversation", (conversationId) => {
            socket.join(`conversation:${conversationId}`)
        })

        socket.on("disconnect", () => {
            
        });
    });

    return io;
};

const getIO = () => {
    if (!io) {
        throw new Error("Socket.IO not initialized");
    }

    return io;
};

module.exports = {
    initializeSocket,
    getIO
};