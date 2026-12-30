const recordCrawl = require("../events/crawlLog.listner");

async function recoverStalledCrawl(job, io) {
    if (job?.failedReason !== "job stalled more than allowable limit" ||
        !job.data?.knowledgeId || !Number.isFinite(job.timestamp)) return;

    const updated = await recordCrawl(false, job.data, job.timestamp);
    if (updated) {
        io.to(`property:${job.data.propertyId}:${job.data.userId}`).emit("crawl_complete", {
            status: false, id: job.data.knowledgeId
        });
    }
}

module.exports = { recoverStalledCrawl };
