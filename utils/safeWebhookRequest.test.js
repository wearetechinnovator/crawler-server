const assert = require("node:assert/strict");
const test = require("node:test");
const {
    isPublicAddress,
    requestWebhook,
    resolvePublicWebhookTarget
} = require("./safeWebhookRequest");

test("rejects non-HTTPS and non-default-port destinations", async () => {
    await assert.rejects(
        resolvePublicWebhookTarget("http://hooks.example/submit"),
        /not allowed/
    );
    await assert.rejects(
        resolvePublicWebhookTarget("https://hooks.example:8443/submit"),
        /not allowed/
    );
});

test("rejects credentials and private or special IP addresses", async () => {
    await assert.rejects(
        resolvePublicWebhookTarget("https://user:pass@hooks.example/submit"),
        /not allowed/
    );
    assert.equal(isPublicAddress("127.0.0.1"), false);
    assert.equal(isPublicAddress("10.0.0.1"), false);
    assert.equal(isPublicAddress("::ffff:127.0.0.1"), false);
    assert.equal(isPublicAddress("8.8.8.8"), true);
});

test("never sends requests to a private literal address", async () => {
    await assert.rejects(
        requestWebhook({
            url: "https://127.0.0.1/secret",
            method: "POST",
            data: {}
        }),
        /public IP addresses/
    );
});

test("rejects a hostname with any non-public DNS answer", async () => {
    await assert.rejects(
        resolvePublicWebhookTarget(
            "https://hooks.example/submit",
            async () => [
                { address: "203.0.113.10", family: 4 }
            ]
        ),
        /public IP addresses/
    );
});

test("returns only validated public addresses for the pinned connection", async () => {
    const target = await resolvePublicWebhookTarget(
        "https://hooks.example/submit",
        async () => [{ address: "8.8.8.8", family: 4 }]
    );

    assert.equal(target.hostname, "hooks.example");
    assert.equal(target.addresses[0].address, "8.8.8.8");
});

test("webhook requests preserve multipart bodies, pin the destination and return errors", async t => {
    const axios = require("axios");
    const form = new FormData();
    form.append("name", "Visitor");
    t.mock.method(axios, "request", async options => {
        assert.equal(options.data, form);
        assert.equal(options.maxRedirects, 0);
        assert.equal(options.proxy, false);
        assert.deepEqual(options.headers, { "X-Test": "ok" });
        options.httpsAgent.options.lookup("8.8.8.8", { all: true }, (err, addresses) => {
            assert.ifError(err);
            assert.deepEqual(addresses, [{ address: "8.8.8.8", family: 4 }]);
        });
        return { status: 422, data: "invalid" };
    });
    const result = await requestWebhook({
        url: "https://8.8.8.8/submit", method: "post", data: form,
        headers: { Host: "ignored", "X-Test": "ok" }
    });
    assert.equal(result.status, 422);
});

test("delivery failures propagate to the webhook controller", async t => {
    t.mock.method(require("axios"), "request", async () => { throw new Error("offline"); });
    await assert.rejects(requestWebhook({ url: "https://8.8.8.8/", method: "put" }), /offline/);
});
