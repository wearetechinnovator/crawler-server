const router = require("express").Router();
const ReportController = require("../controllers/report.controller");
const authMiddleware = require("../middlewares/auth.middleware");




router
    .route("/dashboard-total-cards")
    .get(authMiddleware, ReportController.dashboardTotalCards);




module.exports = router;