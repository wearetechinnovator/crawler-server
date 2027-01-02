const webhookModel = require("../models/webhook.model");
const webhookLogModel = require("../models/webhookLog.model");
const leadInboxModel = require("../models/leadInbox.model");
const ownedProperty = require("../utils/ownedProperty");
const propertyModel = require("../models/property.model");
const ApiError = require("../utils/ApiError");
const mongoose = require("mongoose");
const eventEmitter = require('../events/event');
const { fileTypeFromBuffer } = require("file-type");
const { ChatGroq } = require("@langchain/groq");
const { requestWebhook, parseWebhookUrl } = require("../utils/safeWebhookRequest");
const { validateHeaderName, validateHeaderValue } = require("node:http");



const nonBlank = value => typeof value === "string" && value.trim().length > 0;

// The form stores one option per line, including in older single-element arrays.
const choices = field => [field.set_of_value].flat().filter(nonBlank)
    .flatMap(value => value.split(/\r?\n/)).filter(nonBlank);

function validateHeader(name, value) {
    if (!nonBlank(name) || !nonBlank(value)) throw new ApiError(400, "Header name and value are required.");
    try {
        validateHeaderName(name);
        validateHeaderValue(name, value);
    } catch {
        throw new ApiError(400, "Invalid webhook header.");
    }
}

function webhookSettings(body) {
    const {
        webhook_name, description, status, webhook_url, http_method, payload_format,
        authentication_type, secret_token, signature_header_name, payload, header = [],
        form_flow, user_raw_payload, mapped_json, data_destination = "extranal"
    } = body;

    // Older webhooks omit the destination. The editor uses "extranal" for external delivery.
    const isInbox = data_destination === "inbox";
    const is_mapped = !isInbox && (body.is_mapped ?? false);

    if (!nonBlank(webhook_name) || !nonBlank(description)) {
        throw new ApiError(400, "Webhook name, description are required.");
    }

    if (!isInbox) {
        if (!nonBlank(webhook_url)) {
            throw new ApiError(400, "Webhook URL is required.");
        }

        try {
            parseWebhookUrl(webhook_url);
        } catch {
            throw new ApiError(400, "Enter a valid HTTPS webhook URL without credentials or a custom port.");
        }

        if (authentication_type === "signature") validateHeader(signature_header_name, secret_token);

        if (authentication_type === "bearer_token") {
            validateHeader("Authorization", nonBlank(secret_token) && secret_token.trim().replace(/^Bearer(?:\s+|$)/i, ""));
        }

        if (!Array.isArray(header)) throw new ApiError(400, "Invalid webhook headers.");

        const names = new Set();

        for (const h of header) {
            validateHeader(h?.header_name, h?.header_value);
            const name = h.header_name.toLowerCase();
            if (names.has(name)) throw new ApiError(400, "Header names must be unique.");
            names.add(name);
        }
    }

    if (!Array.isArray(payload) || !payload.length) {
        throw new ApiError(400, "At least one payload field is required.");
    }

    const fields = new Set();
    for (const field of payload) {
        if (!nonBlank(field?.field_name) || !nonBlank(field.field_label) || !nonBlank(field.placeholder)) {
            throw new ApiError(400, "Each field requires a name, label and placeholder.");
        }
        if (fields.has(field.field_name)) throw new ApiError(400, "Field names must be unique.");
        fields.add(field.field_name);

        if (["select", "radio", "checkbox", "multi-select"].includes(field.type) && !choices(field).length) {
            throw new ApiError(400, "At least one option is required.");
        }

        if (field.type === "time" && field.min_time && field.max_time && field.min_time > field.max_time) {
            throw new ApiError(400, "Minimum time cannot exceed maximum time.");
        }

        if (["date", "date-time"].includes(field.type) && field.min_date && field.max_date &&
            new Date(field.min_date) > new Date(field.max_date)) {
            throw new ApiError(400, "Minimum date cannot exceed maximum date.");
        }

        if (["text", "number"].includes(field.type)) {
            const min = Number(field.min_len || 0);
            const max = Number(field.max_len || Number.MAX_SAFE_INTEGER);

            if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || max < 1 || min > max) {
                throw new ApiError(400, "Invalid minimum or maximum length.");
            }
        }

        if (field.type === "file" && field.file_size && !(Number(field.file_size) > 0)) {
            throw new ApiError(400, "Enter a valid file size.");
        }
    }

    if (is_mapped) {
        if (payload_format === "form_data") throw new ApiError(400, "Mapping requires JSON.");

        buildMappedPayload(body, {}, fields);
    }

    return {
        webhook_name: webhook_name.trim(), description, status, webhook_url: nonBlank(webhook_url) ? webhook_url.trim() : "",
        http_method, payload_format, authentication_type, secret_token, signature_header_name,
        payload, header, form_flow, is_mapped,
        user_raw_payload: is_mapped ? user_raw_payload : "",
        mapped_json: is_mapped ? mapped_json : "", data_destination
    };
}

function serializeLead(payload, result) {
    const lead = Object.create(null);
    for (const { field_name: name, type } of payload) {
        if (!Object.hasOwn(result, name)) continue;
        lead[name] = result[name];
        if (type === "file" && result[name]) {
            for (const suffix of ["_name", "_mimetype", "_ext"]) {
                const key = name + suffix;
                if (typeof result[key] === "string") lead[key] = result[key];
            }
        }
    }

    return JSON.stringify(lead);
}

function localDateTime(date) {
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 19);
}

function mappingValue(field, result, names) {
    if (field.is_empty || !field.map_with) return "";
    if (field.is_field || !["other", "timestamp"].includes(field.map_with)) {
        if (!names.has(field.map_with)) throw new ApiError(400, "Unknown mapped field.");
        return Object.hasOwn(result, field.map_with) ? result[field.map_with] : "";
    }
    if (field.map_with === "other") return field.default_value;

    const now = new Date();

    switch (field.default_value) {
        case "time": return now.toTimeString().split(" ")[0];
        case "iso": return now.toISOString();
        case "datetime-local": return localDateTime(now);
        default: return now.toISOString().slice(0, 10);
    }
}

// The editor stores one row per node in depth-first order. Use the original
// structure so array indices and literal dots in keys survive the round trip.
function buildMappedPayload(hook, result, names) {
    let root, mapping;
    try {
        root = JSON.parse(hook.user_raw_payload);
        mapping = JSON.parse(hook.mapped_json);
    } catch {
        throw new ApiError(400, "Invalid JSON mapping.");
    }
    if (!root || typeof root !== "object" || !Array.isArray(mapping) || !mapping.length) {
        throw new ApiError(400, "Invalid JSON mapping.");
    }

    let index = 0;
    function visit(container) {
        for (const [key, value] of Object.entries(container)) {
            const field = mapping[index++];
            if (!field || typeof field.field_name !== "string" || ["__proto__", "constructor", "prototype"].includes(key)) {
                throw new ApiError(400, "Invalid JSON mapping.");
            }
            if (value !== null && typeof value === "object") {
                visit(value);
            } else {
                container[key] = mappingValue(field, result, names);
            }
        }
    }

    visit(root);

    if (index !== mapping.length) throw new ApiError(400, "Invalid JSON mapping.");

    return root;
}

class WebHookController {
    static async addHook(req, res) {
        const { propertyId } = req.body;

        if (!mongoose.isObjectIdOrHexString(propertyId))
            throw new ApiError(400, "Invalid property id.");

        const settings = webhookSettings(req.body);
        await ownedProperty(propertyId, req.data.id);

        const duplicate = await webhookModel.exists({
            webhook_name: settings.webhook_name, property_id: propertyId, is_del: false
        });

        if (duplicate)
            throw new ApiError(409, "Webhook already exists.");

        const insert = await webhookModel.create({
            property_id: propertyId, ...settings
        });

        return res.status(200).json({ msg: "Webhook created successfully", data: insert });
    }

    static async updateHook(req, res) {
        const { id, propertyId } = req.body;

        if (!mongoose.isObjectIdOrHexString(id))
            throw new ApiError(400, "Invalid webhook id.");

        const filter = { _id: id, property_id: await ownedProperty.scope(req.data.id, propertyId), is_del: false };
        const hook = await webhookModel.findOne(filter);
        if (!hook) {
            throw new ApiError(404, "Webhook not found.");
        }

        const settings = webhookSettings(req.body);
        const duplicate = await webhookModel.exists({
            property_id: hook.property_id,
            webhook_name: settings.webhook_name,
            _id: { $ne: id }, is_del: false
        });

        if (duplicate)
            throw new ApiError(409, "Webhook already exists.");

        const update = await webhookModel.updateOne(filter, { $set: settings }, { runValidators: true });
        if (!update.matchedCount)
            throw new ApiError(404, "Webhook not found.");


        return res.status(200).json({ msg: "Webhook updated successfully" });
    }

    static async getAllHook(req, res) {
        const { propertyId } = req.body;
        const data = req.data; // from auth middleware;

        const filterData = { property_id: await ownedProperty.scope(data.id, propertyId), is_del: false };

        const webhooks = await webhookModel.find(filterData)
            .select("property_id webhook_name webhook_url status data_destination")
            .sort({ _id: -1 }).lean();

        // The admin dashboard plots all deliveries, while recent activity is paginated.
        if (!propertyId && webhooks.length) {
            const totals = await webhookLogModel.aggregate([
                {
                    $match: {
                        property_id: filterData.property_id,
                        webhook_id: { $in: webhooks.map(h => h._id) }
                    }
                },
                { $group: { _id: "$webhook_id", count: { $sum: 1 } } }
            ]);

            const counts = new Map(totals.map(row => [String(row._id), row.count]));
            for (const hook of webhooks) hook.deliveryCount = counts.get(String(hook._id)) ?? 0;
        }

        return res.status(200).json({ data: webhooks });
    }

    static async getSingleHook(req, res) {
        const { id } = req.params;
        const data = req.data; // from auth middleware;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid webhook id.");

        const webhook = await webhookModel.findOne({
            _id: id,
            is_del: false,
            property_id: await ownedProperty.scope(data.id)
        }).lean();

        if (!webhook) throw new ApiError(404, "Webhook not found.");
        // HTML datetime-local values were parsed in the server's local time on save.
        for (const field of webhook.payload) {
            if (field.type !== "date-time") continue;
            if (field.min_date) field.min_date = localDateTime(field.min_date);
            if (field.max_date) field.max_date = localDateTime(field.max_date);
        }
        return res.status(200).json({ data: webhook });
    }

    static async deleteHook(req, res) {
        const { id } = req.params;
        const data = req.data; // from auth middleware;

        if (!mongoose.isObjectIdOrHexString(id)) throw new ApiError(400, "Invalid webhook id.");

        const webhook = await webhookModel.updateOne({ _id: id, property_id: await ownedProperty.scope(data.id), is_del: false }, {
            $set: {
                is_del: true
            }
        })

        if (webhook.modifiedCount === 0) {
            throw new ApiError(404, "Webhook not found.");
        }

        return res.status(200).json({
            msg: "Webhook deleted successfully"
        });
    }

    static async getAllLog(req, res) {
        const { propertyId, date } = req.query;

        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 10);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1) {
            throw new ApiError(400, "Invalid page or limit.");
        }
        const skip = (page - 1) * limit;

        const data = req.data; // from auth middleware;

        const filterData = { property_id: await ownedProperty.scope(data.id, propertyId) };

        if (date) {
            if (Number.isNaN(Date.parse(date))) throw new ApiError(400, "Invalid date.");
            filterData.createdAt = {
                $gte: new Date(date),
                $lt: new Date(new Date(date).getTime() + 24 * 60 * 60 * 1000)
            }
        }

        const logs = await webhookLogModel.find(filterData)
            .populate({ path: 'webhook_id', select: 'webhook_name', match: { property_id: filterData.property_id } })
            .skip(skip)
            .limit(limit)
            .sort({ createdAt: -1, _id: -1 })


        return res.status(200).json({ data: logs });
    }

    static async webhookReport(req, res) {
        const { propertyId } = req.query;
        const data = req.data; // from auth middleware;

        const property = await ownedProperty(propertyId, data.id);
        const filter = { property_id: property._id };
        const [activeHooks, totals] = await Promise.all([
            webhookModel.countDocuments({ ...filter, status: "true", is_del: false }),
            webhookLogModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: null,
                        totalDelivery: { $sum: 1 },
                        successDelivery: { $sum: { $cond: ["$status", 1, 0] } }
                    }
                }
            ])
        ]);
        const { totalDelivery = 0, successDelivery = 0 } = totals[0] || {};
        const failDelivery = totalDelivery - successDelivery;

        const successPercentage = totalDelivery
            ? Math.round((successDelivery / totalDelivery) * 100)
            : 0;

        const failPercentage = totalDelivery ? 100 - successPercentage : 0;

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

            const payload = hook.payload || [];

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
                        if (f.type === "number" && (!["number", "string"].includes(typeof value) ||
                            !String(value).trim() || !Number.isFinite(Number(value)))) {
                            return res.status(422).json({ err: "Invalid number" });
                        }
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
                        if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
                            return res.status(422).json({ err: "Invalid time" });
                        }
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
                        if (!choices(f).includes(value)) {
                            return res.status(422).json({ err: `Invalid ${f.field_label}` });
                        }

                        break;

                    case "multi-select":
                    case "checkbox":
                        if (!Array.isArray(value)) {
                            return res.status(422).json({ err: `${f.field_label} must be an array` });
                        }

                        const options = choices(f);
                        if (value.some(v => !options.includes(v))) {
                            return res.status(422).json({ err: `Invalid ${f.field_label}` });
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


            if (hook.data_destination === "inbox") {
                try {
                    await leadInboxModel.create({
                        property_id: property._id,
                        webhook_id: hook._id,
                        lead_data: serializeLead(payload, result)
                    });
                } catch {
                    return res.status(500).json({ err: "Could not save the form submission." });
                }

                return res.status(200).json({ msg: "Webhook submitted successfully" });
            }

            let headers = {};
            let body;
            if (hook.payload_format === "json") {
                headers["Content-Type"] = "application/json";
                body = {};
            }
            else if (hook.payload_format === "form_data") {
                body = new FormData();
            }


            //Authentication
            if (hook.authentication_type === "bearer_token") {
                headers["Authorization"] = `Bearer ${hook.secret_token.trim().replace(/^Bearer\s+/i, "")}`;
            }

            if (hook.authentication_type === "signature") {
                headers[hook.signature_header_name] = hook.secret_token;
            }

            // Attach Fields;
            for (const field of hook.payload) {
                let value;
                let filename;

                if (Object.hasOwn(result, field.field_name)) {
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
                        body.append(field.field_name, value ?? "");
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
                data: hook.is_mapped ? buildMappedPayload(hook, result, new Set(payload.map(f => f.field_name))) : body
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

    static async getLeadInbox(req, res) {
        const { property_id, webhook_id } = req.body;
        const data = req.data;

        if (!property_id || !webhook_id) {
            throw new ApiError(400, "Required fields are empty!")
        }

        await ownedProperty(property_id, data.id);

        // Get leads;
        const leads = await leadInboxModel.find({
            property_id, webhook_id
        }).populate('webhook_id').limit(2);
        const totalLeads = await leadInboxModel.countDocuments({ property_id, webhook_id })

        return res.status(200).json({
            data: leads,
            total_leads: totalLeads
        });
    }
}


module.exports = WebHookController;
