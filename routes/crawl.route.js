const router = require("express").Router();
const WebServiceController = require("../controllers/webService.controller");
const authMiddleware = require("../middlewares/auth.middleware");


router
    .route("/crawl")
    .post(authMiddleware, WebServiceController.crawl);

router
    .route("/crawl/:sourceId")
    .get(authMiddleware, WebServiceController.crawlStatus);

router
    .route("/query")
    .post(authMiddleware, WebServiceController.query);

router
    .route("/query-bot")
    .post(WebServiceController.queryBot);

router
    .route("/public-chat")
    .post(WebServiceController.queryPublicApi);

router
    .route("/get-conversation/:propertyId")
    .get(authMiddleware, WebServiceController.getConversation);


module.exports = router;
