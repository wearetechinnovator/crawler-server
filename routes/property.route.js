const router = require("express").Router();
const authMiddleware = require("../middlewares/auth.middleware");
const PropertyController = require("../controllers/property.controller");



router
    .route("/add-properties")
    .post(authMiddleware, PropertyController.addProperty);

router
    .route("/get-properties/:id")
    .get(authMiddleware, PropertyController.getProperties);

router
    .route("/get-all-properties")
    .get(authMiddleware, PropertyController.getAllProperties);

router
    .route("/get-last-crawl-by-property")
    .get(authMiddleware, PropertyController.getLastCrawl);

router
    .route("/delete-property/:id")
    .delete(authMiddleware, PropertyController.deleteProperty);

router
    .route("/update-property")
    .patch(authMiddleware, PropertyController.updateProperty);

router
    .route("/rotate-key")
    .patch(authMiddleware, PropertyController.rotateApiKey);

router
    .route("/setting/update")
    .patch(authMiddleware, PropertyController.updatePropertySetting);

router
    .route("/setting/get/:propertyId")
    .get(authMiddleware, PropertyController.getPropertySetting);

router
    .route("/polish-prompt")
    .post(authMiddleware, PropertyController.polishUserPrompt);

router
    .route("/get-constant-prompt")
    .get(authMiddleware, PropertyController.getConstantPrompt);


module.exports = router;