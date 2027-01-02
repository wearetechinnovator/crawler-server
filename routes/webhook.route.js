const router = require("express").Router();
const authMiddleware = require("../middlewares/auth.middleware");
const WebhhookController = require("../controllers/webhook.controller");
const { webhookCallLimit } = require("../middlewares/rateLimit.middleware");



router
    .route("/add-hook")
    .post(authMiddleware, WebhhookController.addHook);

router
    .route("/get-hook/:id")
    .get(authMiddleware, WebhhookController.getSingleHook);

router
    .route("/get-all-hook")
    .post(authMiddleware, WebhhookController.getAllHook);

router
    .route("/delete-hook/:id")
    .delete(authMiddleware, WebhhookController.deleteHook);

router
    .route("/update-hook")
    .patch(authMiddleware, WebhhookController.updateHook);

router
    .route("/get-logs")
    .get(authMiddleware, WebhhookController.getAllLog);

router
    .route("/get-report")
    .get(authMiddleware, WebhhookController.webhookReport);

router
    .route("/call-hook")
    .post(webhookCallLimit, WebhhookController.callWebhook);

router
    .route("/generate-description")
    .post(authMiddleware, WebhhookController.generateDescription);

router
    .route("/export-webhook-payload")
    .post(authMiddleware, WebhhookController.exportWebhookPayload);

router
    .route("/get-leads")
    .post(authMiddleware, WebhhookController.getLeadInbox);


module.exports = router;