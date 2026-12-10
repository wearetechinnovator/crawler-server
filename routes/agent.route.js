const router = require("express").Router();
const AgentController = require("../controllers/agent.controller");
const authMiddleware = require("../middlewares/auth.middleware");
const agentAuthMiddleware = require("../middlewares/agentAuth.middleware");



router
    .route("/login")
    .post(AgentController.login);

router
    .route("/change-password")
    .post(AgentController.changePassword);

router
    .route("/queue-chat")
    .get(agentAuthMiddleware, AgentController.getAgentQueueChats);

router
    .route("/join-chat")
    .post(agentAuthMiddleware, AgentController.joinCustomerChat);

router
    .route("/get-handle-chat")
    .get(agentAuthMiddleware, AgentController.getAgentHandleChat);

router
    .route('/')
    .post(authMiddleware, AgentController.addAgent)
    .get(authMiddleware, AgentController.getAllAgent)
    .patch(authMiddleware, AgentController.updateAgent);

router
    .route("/:id")
    .get(authMiddleware, AgentController.getAgent)
    .delete(authMiddleware, AgentController.removeAgent);



module.exports = router;