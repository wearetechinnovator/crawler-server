const dns = require("node:dns").promises;
const https = require("node:https");
const axios = require("axios");
const ipaddr = require("ipaddr.js");

const normalizeHostname = (hostname) =>
    hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");

const isPublicAddress = (address) => {
    try {
        return ipaddr.process(address).range() === "unicast";
    } catch {
        return false;
    }
};

const parseWebhookUrl = target => {
    let url;

    try {
        url = new URL(target);
    } catch {
        throw new Error("Invalid webhook destination");
    }

    if (
        url.protocol !== "https:" ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.port
    ) {
        throw new Error("Webhook destination is not allowed");
    }

    if (url.href.length > 2048) {
        throw new Error("Webhook destination is too long");
    }

    return url;
};

const resolvePublicWebhookTarget = async (target, lookup = dns.lookup) => {
    const url = parseWebhookUrl(target);
    const hostname = normalizeHostname(url.hostname);
    let addresses;

    try {
        addresses = await lookup(hostname, { all: true, verbatim: true });
    } catch {
        throw new Error("Webhook destination could not be resolved");
    }

    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
        throw new Error("Webhook destination must resolve to public IP addresses");
    }

    return { url, hostname, addresses };
};

const requestWebhook = async ({ url, method, headers = {}, data }) => {
    const target = await resolvePublicWebhookTarget(url);
    const verb = String(method).toUpperCase();
    if (!["POST", "PUT", "PATCH"].includes(verb)) throw new Error("Unsupported webhook method");

    // Use the verified addresses for the actual connection, preserving the TLS hostname.
    const httpsAgent = new https.Agent({
        keepAlive: false,
        lookup(host, options, done) {
            if (normalizeHostname(host) !== target.hostname) return done(new Error("Unexpected webhook host"));
            const matches = target.addresses.filter(a => !options.family || a.family === options.family);
            if (!matches.length) return done(new Error("Webhook address unavailable"));
            if (options.all) return done(null, matches);
            done(null, matches[0].address, matches[0].family);
        }
    });
    const reserved = new Set(["host", "content-length", "transfer-encoding", "connection", "proxy-authorization"]);
    const safeHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => !reserved.has(key.toLowerCase())));
    try {
        const response = await axios.request({
            url: target.url.href, method: verb, headers: safeHeaders, data, httpsAgent,
            proxy: false, maxRedirects: 0, timeout: 15000, maxContentLength: 1024 * 1024,
            validateStatus: () => true
        });
        return { status: response.status, statusText: response.statusText, data: response.data };
    } finally {
        httpsAgent.destroy();
    }
};

module.exports = {
    isPublicAddress,
    parseWebhookUrl,
    requestWebhook,
    resolvePublicWebhookTarget
};
