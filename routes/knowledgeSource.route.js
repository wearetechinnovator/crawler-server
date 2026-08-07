const router = require("express").Router();
const KnowledgeSourceController = require("../controllers/knowledgeSource.controller");
const authMiddleware = require("../middlewares/auth.middleware");


router
    .route("/get-all")
    .get(authMiddleware, KnowledgeSourceController.getSource);

router
    .route("/delete")
    .delete(authMiddleware, KnowledgeSourceController.deleteSource);


module.exports = router;