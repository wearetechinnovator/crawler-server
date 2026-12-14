const webhookModel = require("../models/webhook.model");
const webhookLogModel = require("../models/webhookLog.model");
const propertyModel = require("../models/property.model");
const ApiError = require("../utils/ApiError");
const mongoose = require("mongoose");
const eventEmitter = require('../events/event');
const { fileTypeFromBuffer } = require("file-type");
const { ChatGroq } = require("@langchain/groq");
const { requestWebhook } = require("../utils/safeWebhookRequest");



class WebHookController {
    static async addHook(req, res) {
        const {
            webhook_name, description, status, webhook_url, http_method, payload_format,
            authentication_type, secret_token, signature_header_name, payload, header,
            propertyId, form_flow, file_type, file_size, min_date, max_date, max_len, min_len,
            is_mapped, user_raw_payload, mapped_json
        } = req.body;

        const data = req.data; // from auth middleware;

        if (!webhook_name || !webhook_url || !propertyId || (authentication_type === "signature" && !signature_header_name)) {
            throw new ApiError(400, "required fields are empty");
        }

        if (!payload || payload.length === 0) {
            throw new ApiError(400, "At least one payload is required");
        }


        // Check existance;
        const property = await propertyModel.exists({ _id: propertyId, user_id: data.id, is_del: false });
        if (!property) throw new ApiError(404, "Property not found.");
        const isExist = await webhookModel.findOne({ webhook_name, property_id: propertyId, is_del: false });

        if (isExist) {
            throw new ApiError(409, "Webhook already exist");
        }


        // Insert Data
        const insert = await webhookModel.create({
            user_id: data.id, property_id: propertyId,
            webhook_name, description, status, webhook_url, http_method, payload_format,
            authentication_type, secret_token, signature_header_name, payload, header, form_flow,
            is_mapped, user_raw_payload, mapped_json
        })

        if (!insert) {
            throw new ApiError(500, "Webhook creation failed!");
        }

        return res.status(200).json({
            msg: 'Webhook create successfully',
            data: insert
        });
    }

    static async updateHook(req, res) {
        const {
            webhook_name, description, status, webhook_url, http_method, payload_format,
            authentication_type, secret_token, signature_header_name, payload, header,
            id, form_flow, file_type, file_size, min_date, max_date, max_len, min_len,
            is_mapped, user_raw_payload, mapped_json
        } = req.body;

        const data = req.data; // from auth middleware;

        if (!id || !webhook_name || !webhook_url || (authentication_type === "signature" && !signature_header_name)) {
            throw new ApiError(400, "required fields are empty");
        }

        if (!payload || payload.length === 0) {
            throw new ApiError(400, "At least one payload is required");
        }


        // Check existance;
        const hook = await webhookModel.findOne({ _id: id, user_id: data.id, is_del: false });
        if (!hook) throw new ApiError(404, "Webhook not found.");
        const isExist = await webhookModel.findOne({
            property_id: hook.property_id, webhook_name,
            _id: {
                $ne: id,
            },
            is_del: false
        });

        if (isExist) {
            throw new ApiError(409, "Webhook already exist");
        }


        // Update Data
        const update = await webhookModel.updateOne({ _id: id, user_id: data.id }, {
            $set: {
                webhook_name, description, status, webhook_url, http_method, payload_format, authentication_type,
                secret_token, signature_header_name, payload, header, form_flow, is_mapped,
                ...(!is_mapped ? { user_raw_payload: "" } : { user_raw_payload: user_raw_payload }),
                ...(!is_mapped ? { mapped_json: "" } : { mapped_json: mapped_json }),
            }
        })

        if (update.matchedCount === 0) {
            throw new ApiError(500, "Webhook not update");
        }

        return res.status(200).json({ msg: "Webhook update successfully" });
    }

    static async getAllHook(req, res) {
        const { propertyId } = req.body;
        const data = req.data; // from auth middleware;

        const filterData = {
            user_id: data.id,
            is_del: false
        }

        if (propertyId) {
            filterData.property_id = propertyId;
        }

        const webhooks = await webhookModel.find(filterData).sort({ _id: -1 });

        return res.status(200).json({ data: webhooks });
    }

    static async getSingleHook(req, res) {
        const { id } = req.params;
        const data = req.data; // from auth middleware;

        if (!id) {
            throw new ApiError(401, "Invalid id")
        }

        const webhook = await webhookModel.findOne({
            _id: id,
            is_del: false,
            user_id: data.id
        })

        return res.status(200).json({ data: webhook });
    }

    static async deleteHook(req, res) {
        const { id } = req.params;
        const data = req.data; // from auth middleware;

        if (!id) {
            throw new ApiError(401, "Invalid id")
        }

        const webhook = await webhookModel.updateOne({ _id: id, user_id: data.id }, {
            $set: {
                is_del: true
            }
        })

        if (webhook.modifiedCount === 0) {
            throw new ApiError(500, "Webhook not delete");
        }

        return res.status(200).json({
            msg: "Webhook delete successfully"
        });
    }

    static async getAllLog(req, res) {
        const { propertyId, date } = req.query;

        const page = req.query?.page || 1;
        const limit = req.query?.limit || 10;
        const skip = (Number(page) - 1) * Number(limit);

        const data = req.data; // from auth middleware;

        const filterData = { user_id: data.id }

        if (propertyId) {
            filterData.property_id = propertyId;
        }

        if (date) {
            filterData.createdAt = {
                $gte: new Date(date),
                $lt: new Date(new Date(date).getTime() + 24 * 60 * 60 * 1000)
            }
        }

        const logs = await webhookLogModel.find(filterData)
            .populate('webhook_id', 'webhook_name')
            .skip(skip)
            .limit(limit)
            .sort({ _id: -1 })


        return res.status(200).json({ data: logs });
    }

    static async webhookReport(req, res) {
        const { propertyId } = req.query;
        const data = req.data; // from auth middleware;

        if (!propertyId) {
            throw new ApiError(401, "Property id is required.")
        }

        /**
       * Report::
       * 1. Total Active Hooks
       * 2. Total Delivery
       * 3. Total Successfully Delivery
       * 4. Fail Delivery
       */

        // Get All Active Webhooks;
        const hooks = await webhookModel.find({
            property_id: propertyId,
            status: 'true',
            is_del: false,
            user_id: data.id
        })

        // Get all logs
        const hookLogs = await webhookLogModel.find({
            property_id: propertyId,
            user_id: data.id
        })


        let { totalDelivery, successDelivery, failDelivery } = hookLogs.reduce((acc, i) => {
            if (i.status) acc.successDelivery += 1;
            if (!i.status) acc.failDelivery += 1;
            acc.totalDelivery += 1;

            return acc;
        }, { totalDelivery: 0, successDelivery: 0, failDelivery: 0 })


        let activeHooks = hooks.length;

        const successPercentage = totalDelivery
            ? Math.round((successDelivery / totalDelivery) * 100)
            : 0;

        const failPercentage = totalDelivery
            ? Math.round((failDelivery / totalDelivery) * 100)
            : 0;


        return res.status(200).json({
            totalDelivery,
            successDelivery,
            failDelivery,
            activeHooks,
            successPercentage,
            failPercentage
        });

    }

    static async callWebhook(req, res) {
        const { apiKey, hookId, result } = req.body || {};

        try {
            if (
                typeof apiKey !== "string" ||
                apiKey.length > 200 ||
                !mongoose.isValidObjectId(hookId) ||
                !result ||
                typeof result !== "object" ||
                Array.isArray(result)
            ) {
                return res.status(400).json({ err: "Invalid webhook submission" });
            }

            const property = await propertyModel.findOne({
                public_key: apiKey,
                is_del: false
            }).select("_id");

            if (!property) {
                return res.status(404).json({ err: "Webhook is unavailable" });
            }

            const hook = await webhookModel.findOne({
                _id: hookId,
                property_id: property._id,
                status: "true",
                is_del: false
            }).lean();

            if (!hook) {
                return res.status(404).json({ err: "Webhook is unavailable" });
            }

            let headers = {};
            let body;
            const payload = hook.payload || [];

            const mappedJson = hook.is_mapped
                ? JSON.parse(hook.mapped_json || "[]")
                : [];

            const buildNestedJson = (fields) => {
                const finalReturnData = Object.create(null);

                for (const field of fields) {
                    const path = field.field_name.split(".");
                    if (path.some(key => ["__proto__", "constructor", "prototype"].includes(key))) {
                        throw new ApiError(422, "Invalid mapped field name.");
                    }
                    let current = finalReturnData;

                    path.forEach((key, index) => {
                        const isLast = index === path.length - 1;

                        if (isLast) {
                            if (field.type === "object") {
                                if (!Object.hasOwn(current, key)) {
                                    current[key] = {};
                                }
                            } else if (field.type === "array") {
                                if (!Object.hasOwn(current, key)) {
                                    current[key] = [];
                                }
                            } else {
                                let value;
                                if (field.is_empty) {
                                    value = "";
                                }
                                else if (field.map_with === "other") {
                                    value = field.default_value;
                                }
                                else if (field.map_with === "timestamp") {
                                    let timestamp;

                                    if (field.default_value === "date") {
                                        timestamp = new Date().toISOString().split("T")[0];

                                    } else if (field.default_value === "time") {
                                        timestamp = new Date().toTimeString().split(" ")[0];

                                    } else if (field.default_value === "datetime-local") {
                                        const now = new Date();
                                        const pad = (num) => String(num).padStart(2, "0");
                                        timestamp =
                                            `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
                                            `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

                                    } else if (field.default_value === "iso") {
                                        timestamp = new Date().toISOString();
                                    }

                                    value = timestamp;
                                }
                                else {
                                    value = result[field.map_with]
                                }

                                current[key] = value;
                            }
                        } else {
                            if (!Object.hasOwn(current, key)) {
                                current[key] = {};
                            }

                            current = current[key];
                        }
                    });
                }

                return finalReturnData;
            };

            const finalMapJson = buildNestedJson(mappedJson);

            // #region ----Hook validation----
            if (!payload || payload.length < 1) {
                return res.status(422).json({ err: "Invalid data" });
            }

            for (const f of payload) {
                const value = Object.hasOwn(result, f.field_name) ? result[f.field_name] : undefined;

                // Required validation
                if (f.is_required === "yes") {
                    const isEmpty = value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
                    if (isEmpty) {
                        return res.status(422).json({ err: `${f.field_label} is required` });
                    }
                }

                // Skip remaining validation if field is empty and not required
                if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
                    continue;
                }

                switch (f.type) {
                    case "text":
                    case "number":
                        if (f.max_len && String(value).length > Number(f.max_len)) {
                            return res.status(422).json({
                                err: `${f.field_label} must not exceed ${f.max_len} characters`
                            });
                        }

                        if (f.min_len && String(value).length < Number(f.min_len)) {
                            return res.status(422).json({
                                err: `${f.field_label} must be at least ${f.min_len} characters`
                            });
                        }

                        break;

                    case "date": {
                        const d = new Date(value);
                        if (Number.isNaN(d.getTime())) return res.status(422).json({ err: "Invalid date" });

                        if (f.min_date && d < new Date(f.min_date)) {
                            return res.status(422).json({
                                err: `${f.field_label} must be after ${f.min_date}`
                            });
                        }

                        if (f.max_date && d > new Date(f.max_date)) {
                            return res.status(422).json({
                                err: `${f.field_label} must be before ${f.max_date}`
                            });
                        }

                        break;
                    }

                    case "date-time": {
                        const dt = new Date(value);
                        if (Number.isNaN(dt.getTime())) return res.status(422).json({ err: "Invalid date and time" });

                        if (f.min_date && dt < new Date(f.min_date)) {
                            return res.status(422).json({
                                err: `${f.field_label} must be after ${f.min_date}`
                            });
                        }

                        if (f.max_date && dt > new Date(f.max_date)) {
                            return res.status(422).json({
                                err: `${f.field_label} must be before ${f.max_date}`
                            });
                        }

                        break;
                    }

                    case "time":
                        if (f.min_time && value < f.min_time) {
                            return res.status(422).json({
                                err: `${f.field_label} must be after ${f.min_time}`
                            });
                        }

                        if (f.max_time && value > f.max_time) {
                            return res.status(422).json({
                                err: `${f.field_label} must be before ${f.max_time}`
                            });
                        }
                        break;

                    case "select":
                    case "radio":
                        if (f.set_of_value?.length && !f.set_of_value.includes(value)) {
                            return res.status(422).json({ err: `Invalid ${f.field_label}` });
                        }

                        break;

                    case "multi-select":
                    case "checkbox":
                        if (!Array.isArray(value)) {
                            return res.status(422).json({ err: `${f.field_label} must be an array` });
                        }

                        if (f.set_of_value?.length) {
                            const invalid = value.find((v) => !f.set_of_value.includes(v));

                            if (invalid) {
                                return res.status(422).json({
                                    err: `${invalid} is not a valid ${f.field_label}`
                                });
                            }
                        }
                        break;

                    case "file": {
                        if (!value) break;

                        const fileName = result[`${f.field_name}_name`];
                        const fileMimeType = result[`${f.field_name}_mimetype`]?.toLowerCase();
                        const fileExt = result[`${f.field_name}_ext`]?.toLowerCase();

                        // Validate Base64
                        const matches = typeof value === "string" && value.match(/^data:(.+);base64,(.+)$/);

                        if (!matches) {
                            return res.status(422).json({ err: `${f.field_label} is not a valid file` });
                        }

                        const base64 = matches[2];
                        const buffer = Buffer.from(base64, "base64");

                        // Detect actual file type from binary
                        const detected = await fileTypeFromBuffer(buffer).catch(() => null);

                        if (!detected) {
                            return res.status(422).json({
                                err: `${f.field_label} has an unsupported or invalid file`
                            });
                        }

                        // Normalize jpg/jpeg
                        const normalize = (type) => {
                            if (!type) return type;
                            return type.toLowerCase() === "jpeg" ? "jpg" : type.toLowerCase();
                        };

                        const detectedExt = normalize(detected.ext);
                        const detectedMime = detected.mime.toLowerCase();


                        if (fileExt && detectedExt !== normalize(fileExt)) {
                            return res.status(422).json({
                                err: `${f.field_label} extension mismatch`
                            });
                        }

                        // Allowed types
                        if (f.file_type) {
                            const allowedTypes = f.file_type
                                .split(",")
                                .map(t => normalize(t.trim()));

                            if (!allowedTypes.includes(detectedExt)) {
                                return res.status(422).json({
                                    err: `${f.field_label} must be one of: ${allowedTypes.join(", ")}`
                                });
                            }
                        }

                        // Size validation
                        if (f.file_size) {
                            const maxSizeKB = Number(f.file_size);
                            const sizeKB = buffer.length / 1024;

                            if (sizeKB > maxSizeKB) {
                                return res.status(422).json({
                                    err: `${f.field_label} must not exceed ${maxSizeKB} KB`
                                });
                            }
                        }

                        break;
                    }
                }
            }


            if (hook.payload_format === "json") {
                headers["Content-Type"] = "application/json";
                body = {};
            }
            else if (hook.payload_format === "form_data") {
                body = new FormData();
            }


            //Authentication
            if (hook.authentication_type === "bearer_token") {
                headers["Authorization"] = `Bearer ${hook.secret_token.replace(/^Bearer\s+/i, "")}`;
            }

            if (hook.authentication_type === "signature") {
                headers[hook.signature_header_name] = hook.secret_token;
            }

            // Attach Fields;
            for (const field of hook.payload) {
                let value;
                let filename;

                if (result[field.field_name] !== undefined) {
                    value = result[field.field_name];
                    filename = result[`${field.field_name}_name`]
                } else {
                    value = field.default;
                }

                if (hook.payload_format === "json") {
                    body[field.field_name] = value;
                } else if (hook.payload_format === "form_data") {
                    if (field.type === "file" && value) {
                        const matches = value.match(/^data:(.+);base64,(.+)$/);

                        if (!matches) {
                            throw new Error("Invalid Base64 Image");
                        }

                        const mimeType = matches[1];
                        const base64Data = matches[2];
                        const buffer = Buffer.from(base64Data, "base64");

                        body.append(field.field_name, new Blob([buffer], { type: mimeType }), filename || "file");
                    } else {
                        body.append(field.field_name, value);
                    }

                }
            }


            // Attach Extranal headers;
            if (hook.header?.length > 0) {
                let extraHeader = {};

                hook.header.forEach((h, _) => {
                    extraHeader[h.header_name] = h.header_value
                })

                headers = { ...headers, ...extraHeader }
            }

            const response = await requestWebhook({
                url: hook.webhook_url,
                method: hook.http_method,
                headers,
                data: hook.is_mapped ? finalMapJson : body
            }).catch(error => {
                const status = ["ECONNABORTED", "ETIMEDOUT"].includes(error.code) ? 504 : 502;
                eventEmitter.emit("webhook.executed", { hook, response: { status, data: { status } } });
                throw error;
            });

            eventEmitter.emit("webhook.executed", {
                hook,
                response: {
                    status: response.status,
                    data: { status: response.status }
                }
            })


            if (response.status < 200 || response.status >= 300) {
                return res.status(502).json({ err: "Webhook delivery failed" });
            }

            return res.status(200).json({ msg: "Webhook submitted successfully" });

        } catch (err) {
            if (err instanceof ApiError) return res.status(err.status).json({ err: err.message });
            if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
                return res.status(504).json({ err: "Request timed out" });
            }
            return res.status(502).json({ err: "Webhook delivery failed" });
        }
    }

    static async generateDescription(req, res) {
        const { userDescription } = req.body;

        if (!userDescription) {
            throw new ApiError(400, "Webhook description is required.");
        }

        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: process.env.GROQ_API_KEY,
        });

        const response = await llm.invoke([
            {
                role: "system",
                content: `
                You are an expert technical copywriter who creates concise, professional descriptions for webhooks.

                Your task is to rewrite the user's short summary into a clear webhook description that explains:
                - What the webhook is used for
                - What event or action triggers it
                - What kind of data or notification it delivers, when mentioned

                Guidelines:
                - Keep the description concise: 1–2 sentences.
                - Use clear, professional, developer-friendly language.
                - Preserve the user's intended meaning and important details.
                - Improve grammar, clarity, and readability.
                - Do not invent functionality, events, payload fields, or behavior that the user did not mention.
                - Avoid unnecessary technical jargon.
                - Do not use headings, bullet points, quotes, markdown, or prefixes such as "Description:".
                - Return only the final description text.
                `
            },
            {
                role: "user",
                content: userDescription
            }
        ]);

        res.status(200).json({ data: response.content });
    }

    static async exportWebhookPayload(req, res) {
        const { payload, lang } = req.body;

        if (!payload || !lang) {
            throw new ApiError(400, "payload and lang is required.");
        }

        const llm = new ChatGroq({
            model: "openai/gpt-oss-20b",
            apiKey: process.env.GROQ_API_KEY,
        });

        const response = await llm.invoke([
            {
                role: "system",
                content: `
                    You are an expert HTTP request data capture code generator.

                    Your job is to generate executable code that captures ALL data received by an HTTP request and prints/logs that data.

                    STRICT RULES:

                    1. Return ONLY source code.
                    2. Never return Markdown code fences.
                    3. Never explain the code.
                    4. Never add introductory or concluding text.
                    5. Capture both GET and POST request data.
                    6. Capture GET query parameters.
                    7. Capture POST request body data.
                    8. Capture form data when applicable.
                    9. Capture JSON request bodies when applicable.
                    10. Capture URL-encoded request bodies when applicable.
                    11. Print/log the captured data.
                    12. Do NOT send the captured data anywhere.
                    13. Do NOT make any HTTP request.
                    14. Do NOT use YOUR_WEBHOOK_URL.
                    15. Do NOT add authentication or webhook logic.
                    16. Do not assume a fixed field structure.
                    17. The code must capture arbitrary fields dynamically.
                    18. Preserve the original values and data types whenever possible.
                    19. Use the standard request/input APIs of the requested language/framework.
                    20. Generate syntactically valid and executable code.
                    21. Use idiomatic conventions for the requested language.
                    22. The output should be suitable for testing/debugging incoming request data.

                    The generated program should print the captured request data in a clear JSON-like structure.
                `
            },
            {
                role: "user",
                content: `
                Generate the webhook request code for:

                Target:
                ${lang}

                Payload:
                ${JSON.stringify(payload, null, 2)}
                `
            }
        ]);

        res.status(200).json({
            data: response.content
        });
    }

}


module.exports = WebHookController;