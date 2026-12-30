const router = require("express").Router();
const authMiddleware = require("../middlewares/auth.middleware");
const PropertyController = require("../controllers/property.controller");



router
    .route("/custom-equalizer{/:propertyId}")
    .post(authMiddleware, PropertyController.addCustomEqualizer)
    .get(authMiddleware, PropertyController.getAllCustomEqualizer)
    .delete(authMiddleware, PropertyController.deleteCustomEqualizer);

router
    .route('/transfer')
    .post(authMiddleware, PropertyController.propertyTransferRequest)
    .patch(authMiddleware, PropertyController.handlePropertyTransferAction)
    .get(authMiddleware, PropertyController.getPropertyTransferRequest);


router
    .route("/")
    .post(authMiddleware, PropertyController.addProperty)
    .patch(authMiddleware, PropertyController.updateProperty)
    .get(authMiddleware, PropertyController.getAllProperties);

router
    .route("/:id")
    .get(authMiddleware, PropertyController.getProperties)
    .delete(authMiddleware, PropertyController.deleteProperty);

router
    .route("/get-last-crawl-by-property")
    .get(authMiddleware, PropertyController.getLastCrawl);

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