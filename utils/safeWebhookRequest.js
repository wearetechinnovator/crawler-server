const dns = require("node:dns").promises;
const https = require("node:https");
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

const requestWebhook = async ({ url, method, headers, data }) => {
    try {
        return await fetch(url, {
            method: method,
            headers: headers,
            body: JSON.stringify(data)
        })
    } catch (err) {
        return false;
    }

};

module.exports = {
    isPublicAddress,
    requestWebhook,
    resolvePublicWebhookTarget
};
