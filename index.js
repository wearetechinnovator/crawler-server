//|============ [🙌🏻 Radhe Radhe 🙏🏻] ============|
//|::::::::::::: JAY JAGANNATH 0!!0 :::::::::::::|
//|==============================================|
require("dotenv").config();
const redis = require("./db/redis")
const { createServer } = require("http");
const connection = require("./db/connection");
const app = require("./app");
const { initializeSocket } = require("./socket/socket");
const {activeGroqKey} = require("./jobs/activeGroqKey.job")


const PORT = process.env.PORT || 8080;
const httpServer = createServer(app);


initializeSocket(httpServer);

connection().then(con => {
    if (con) {
        // activeGroqKey();
        
        httpServer.listen(PORT, async () => {
            console.log("[*] Database Run");
            console.log("[*] Server Running on " + PORT);
            await redis.connect();
        })
    } else {
        console.log("[*] Database Connection Failed");
    }
}).catch(err => {
    console.log("[*] Something went wrong: ", err);
})