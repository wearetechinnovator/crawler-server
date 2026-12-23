const router = require("express").Router();
const KnowledgeSourceController = require("../controllers/knowledgeSource.controller");
const authMiddleware = require("../middlewares/auth.middleware");




router
    .route("/add")
    .post(authMiddleware, KnowledgeSourceController.addKnowledge);

router
    .route("/get-all")
    .get(authMiddleware, KnowledgeSourceController.getSource);

router
    .route("/delete")
    .delete(authMiddleware, KnowledgeSourceController.deleteSource);

router
    .route("/website-verification/:id")
    .get(authMiddleware, KnowledgeSourceController.downloadVerificationFile);

router
    .route("/check-website-verification")
    .post(authMiddleware, KnowledgeSourceController.checkVerification);

router
    .route("/update")
    .patch(authMiddleware, KnowledgeSourceController.updatKnowledgeInfo);


module.exports = router;