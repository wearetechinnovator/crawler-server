const router = require("express").Router();
const authMiddleware = require("../middlewares/auth.middleware");
const MasterSearchController = require("../controllers/masterSearch.controller");


router
    .route('/')
    .post(authMiddleware, MasterSearchController.add)
    .patch(authMiddleware, MasterSearchController.update);

router
    .route("/search")
    .post(MasterSearchController.handleWidgetSearch);

router
    .route('/:property_id')
    .get(authMiddleware, MasterSearchController.getConfig);

router
    .route("/widget/:apiKey")
    .get(MasterSearchController.getConfigForWidget);

    
module.exports = router;