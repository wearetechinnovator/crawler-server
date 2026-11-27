const router = require("express").Router();
const userRoutes = require("./user.route");
const crawlRoutes = require("./crawl.route");
const propertyRoutes = require("./property.route");
const webhookRoutes = require("./webhook.route");
const widgetRoutes = require("./widget.route");
const reportRoutes = require("./report.route");
const knowledgeSourceRoutes = require("./knowledgeSource.route");
const agentRoutes = require("./agent.route");



router.use("/users", userRoutes);
router.use("/properties", propertyRoutes);
router.use("/web", crawlRoutes);
router.use("/web-hook", webhookRoutes);
router.use("/widget", widgetRoutes);
router.use("/report", reportRoutes);
router.use("/knowledge-source", knowledgeSourceRoutes);
router.use("/agent", agentRoutes);


module.exports = router;