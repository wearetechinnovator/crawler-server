const path = require("path");
const express = require("express");
const errorMiddleware = require("./middlewares/error.middleware.js");
const routes = require("./routes/index.route");
const cors = require("cors");
const allowedDomains = require("./utils/getAlloedDomain.js");
require("./events/saveWebhookLog.listener.js"); // Events Listners;


const app = express();


if (process.env.NODE_ENV === "dev") {
    app.use(cors());
} else {
    app.use(async (req, res, next) => {
        const origin = req.get("Origin");
        res.vary("Origin");

        if (!origin || origin === "null") {
            return res.status(403).json({ err: "Origin not allowed" });
        }

        if (origin === "https://echo.quantodesk.com/") {
            return next();
        }

        const domains = await allowedDomains();
        if (!domains.includes(origin)) {
            return res.status(403).json({ err: "Origin not allowed" });
        }

        next();
    });

    app.use(cors({ origin: true }));
}

app.use(express.json({ limit: "500mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/public", express.static(path.join(__dirname, "uploads")));


app.use("/api/v1", routes);
app.get("/ping", (req, res) => { res.json({ msg: "PONG" }); }) //For testing purpose
app.use(errorMiddleware);


module.exports = app;
