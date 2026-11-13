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
