const router = require('express').Router();
const authMiddleware = require("../middlewares/auth.middleware");
const WidgetController = require("../controllers/widget.controller");


router
    .route("/update-settings")
    .patch(authMiddleware, WidgetController.updateSetting);

router
    .route("/get-settings/:propertyId")
    .get(authMiddleware, WidgetController.getSetting);

router
    .route("/get-settings-widget/:apiKey") //For Widget
    .get(WidgetController.getSettingForWidget);

router
    .route("/verify-origin")
    .post(WidgetController.verifyOrigin);



module.exports = router;
