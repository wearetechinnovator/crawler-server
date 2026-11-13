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

const resolvePublicWebhookTarget = async (target, lookup = dns.lookup) => {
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

const createPinnedLookup = (hostname, addresses) => (requestedHostname, options, callback) => {
    if (typeof options === "function") {
        callback = options;
        options = {};
    }
    options = options || {};

    if (normalizeHostname(requestedHostname) !== hostname) {
        const error = new Error("Unexpected webhook destination hostname");
        error.code = "ENOTFOUND";
        callback(error);
        return;
    }

    const matchingAddresses = options.family
        ? addresses.filter(({ family }) => family === options.family)
        : addresses;

    if (!matchingAddresses.length) {
        const error = new Error("Webhook destination has no matching public address");
        error.code = "ENOTFOUND";
        callback(error);
        return;
    }

    if (options.all) {
        callback(null, matchingAddresses);
        return;
    }

    const [{ address, family }] = matchingAddresses;
    callback(null, address, family);
};

const requestWebhook = async ({ url: target, ...requestOptions }) => {
    const { url, hostname, addresses } = await resolvePublicWebhookTarget(target);
    const agent = new https.Agent({
        keepAlive: false,
        lookup: createPinnedLookup(hostname, addresses)
    });

    try {
        return await axios({
            ...requestOptions,
            url: url.href,
            httpsAgent: agent,
            proxy: false,
            maxRedirects: 0,
            maxBodyLength: 25 * 1024 * 1024,
            maxContentLength: 1024 * 1024,
            timeout: 10000,
            validateStatus: () => true
        });
    } finally {
        agent.destroy();
    }
};

module.exports = {
    isPublicAddress,
    requestWebhook,
    resolvePublicWebhookTarget
};
