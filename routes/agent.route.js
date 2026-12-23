const router = require("express").Router();
const AgentController = require("../controllers/agent.controller");
const authMiddleware = require("../middlewares/auth.middleware");
const agentAuthMiddleware = require("../middlewares/agentAuth.middleware");
const { recoveryLimit } = require("../middlewares/rateLimit.middleware");



router
    .route("/login")
    .post(AgentController.login);

router
    .route("/forgot-pass")
    .post(recoveryLimit, AgentController.forgotEmail);

router
    .route("/verify-otp")
    .post(AgentController.verifyOtp);

router
    .route("/set-new-password")
    .post(AgentController.setNewPassword);

router
    .route("/change-password")
    .post(agentAuthMiddleware, AgentController.changePassword);

router
    .route("/profile")
    .post(agentAuthMiddleware, AgentController.updateProfile);

router
    .route("/workspace")
    .get(agentAuthMiddleware, AgentController.workspace);

router
    .route("/queue-chat")
    .get(agentAuthMiddleware, AgentController.getAgentQueueChats);

router
    .route("/join-chat")
    .post(agentAuthMiddleware, AgentController.joinCustomerChat);

router
    .route("/resolve-chat")
    .post(agentAuthMiddleware, AgentController.resolveCustomerChat);

router
    .route("/get-handle-chat")
    .get(agentAuthMiddleware, AgentController.getAgentHandleChat);

router
    .route("/leave-queue")
    .post(AgentController.leaveQueue);

router
    .route("/chat") // Customer msg to Agent
    .post(AgentController.userChatSendToAgent);

router
    .route("/chat-to-customer") // Agent msg to Customer
    .post(agentAuthMiddleware, AgentController.agentChatSendToUser);

router
    .route("/get-conversation")
    .post(agentAuthMiddleware, AgentController.getSingleConversation);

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
