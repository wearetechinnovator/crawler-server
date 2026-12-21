const router = require("express").Router();
const ReportController = require("../controllers/report.controller");
const authMiddleware = require("../middlewares/auth.middleware");



router
    .route("/dashboard-total-cards")
    .get(authMiddleware, ReportController.dashboardTotalCards);

router
    .route("/webhook-deliveries")
    .get(authMiddleware, ReportController.webhookDeliveries);

router
    .route("/get-popular-quires")
    .get(authMiddleware, ReportController.popularQuries);

router
    .route("/get-conversation-trande")
    .get(authMiddleware, ReportController.conversationTrande);



module.exports = router;
