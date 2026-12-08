const { Server } = require("socket.io");
let io;

const initializeSocket = (server) => {
    io = new Server(server, {
        cors: {
            origin: "*",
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

        socket.on("agent_join", (agentId)=>{
            socket.join(`agent:${agentId}`);
        })

        socket.on("disconnect", () => {
            console.log("Client disconnected:", socket.id);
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