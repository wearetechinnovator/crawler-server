const router = require("express").Router();
const AgentController = require("../controllers/agent.controller");
const authMiddleware = require("../middlewares/auth.middleware");


router
    .route('/')
    .post(authMiddleware, AgentController.addAgent)
    .get(authMiddleware, AgentController.getAllAgent)
    .patch(authMiddleware, AgentController.updateAgent);

router
    .route("/:id")
    .get(authMiddleware, AgentController.getAgent)
    .delete(authMiddleware, AgentController.removeAgent);

router
    .route("/login")
    .post(AgentController.login);

router
    .route("/change-password")
    .post(AgentController.changePassword);



module.exports = router;