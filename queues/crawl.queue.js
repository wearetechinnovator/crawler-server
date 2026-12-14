const { Queue } = require("bullmq")


const crawlerQueue = new Queue("crawler", {
    connection: {
        host: process.env.REDIS_HOST || "localhost",
        port: Number(process.env.REDIS_PORT || 6379),
        maxRetriesPerRequest: 1
    }
});

const addJob = async (data) => {
    await crawlerQueue.add('web-crawl', data)
}

module.exports = {
    addJob
}
