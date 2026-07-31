const path = require('node:path');
const { createServer } = require("http");
require("dotenv").config({
    path: path.resolve(__dirname, "../.env")
});
const connection = require("../db/connection") // MongoDB Connection;
const { initializeSocket } = require("../socket/socket");
const httpServer = createServer();


// Events Listners;
require('../events/crawlLog.listner');


initializeSocket(httpServer);



httpServer.listen(8081, () => {
    console.log(`Socket.IO server running on port ${8001}`);
});



connection().then(con => {
    if (con) {
        require("./crawl.worker");
    }
}).catch(err => {
    console.log("[*] Something went wrong: ", err);
})
