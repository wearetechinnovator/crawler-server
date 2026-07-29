const { Queue } = require("bullmq")


const crawlerQueue = new Queue('crawler');// (->, ->, ->, ->)

const addJob = async (data) => {
    await crawlerQueue.add('web-crawl', data)
}

module.exports = {
    addJob
}
