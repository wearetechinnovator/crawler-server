const test = require("node:test");
const assert = require("node:assert/strict");
const XLSX = require("xlsx");
const { saveFile } = require("./saveFile");
const { deleteFile } = require("./fileio");
const { extractExcel } = require("./extractExcel");
const Crawler = require("../service/Crawler.service");
const { websiteVerification } = require("../service/websiteVerification");
const axios = require("axios");

test("only a start-page redirect can authorize the HTTPS www alias", () => {
    const startUrl = "https://example.org";
    const crawler = new Crawler({ startUrl });
    const request = (url, from = null) => ({ url: () => url, redirectedFrom: () => from });
    const start = request(startUrl + "/");
    const alias = "https://www.example.org";
    assert.equal(crawler.isValidUrl(alias), false);
    crawler.acceptCanonicalRedirect(request(alias));
    crawler.acceptCanonicalRedirect(request(alias, request("https://third.example", start)));
    crawler.acceptCanonicalRedirect(request(alias, request(startUrl + "/unrelated")));
    assert.equal(crawler.isValidUrl(alias), false);
    crawler.acceptCanonicalRedirect(request(alias + "/", start));
    assert.equal(crawler.isValidUrl(alias + "/courses"), true);
    for (const url of ["http://www.example.org", alias + ":8443", alias + ".evil.com", "https://blog.example.org"]) {
        assert.equal(crawler.isValidUrl(url), false);
    }
});

test("verification redirects preserve the file path and still require the correct key", async t => {
    const site = { name: "https://example.org", secure_key: "expected" };
    let target = "https://www.example.org/crawlbot-ai.json";
    let key = "wrong";
    t.mock.method(axios, "get", async (_, options) => {
        assert.ok(options.maxRedirects >= 1);
        options.beforeRedirect({ href: target });
        return { data: { secure_key: key } };
    });
    assert.equal(await websiteVerification(site), false);
    key = "expected";
    assert.equal(await websiteVerification(site), true);
    for (target of ["https://www.example.org/other", "https://other.org/crawlbot-ai.json",
        "http://www.example.org/crawlbot-ai.json", "https://www.example.org/crawlbot-ai.json?key=x"]) {
        assert.equal(await websiteVerification(site), false);
    }
});

test("crawler chunks stop at the end of the page and allow zero overlap", () => {
    const options = { startUrl: "https://example.org", chunkSize: 6 };
    const overlapping = new Crawler({ ...options, chunkOverlap: 2 });
    assert.deepEqual(overlapping.chunkText("abcdefghij").map(c => c.content), ["abcdef", "efghij"]);
    assert.deepEqual(overlapping.chunkText("  ").length, 0);
    const separate = new Crawler({ ...options, chunkOverlap: 0 });
    assert.deepEqual(separate.chunkText("abcdefgh").map(c => c.content), ["abcdef", "gh"]);
    assert.throws(() => new Crawler({ ...options, chunkOverlap: 6 }), RangeError);
});

test("crawler preserves significant URL parts and restricts navigation to the website", () => {
    const startUrl = "https://example.org/";
    const crawler = new Crawler({ startUrl });
    assert.equal(crawler.normalizeUrl(startUrl + "#home"), crawler.startUrl);
    assert.equal(crawler.normalizeUrl(startUrl + "docs/#title"), startUrl + "docs/");
    assert.equal(crawler.normalizeUrl(startUrl + "?path=/"), startUrl + "?path=/");
    assert.equal(crawler.isValidUrl("ftp://example.org"), false);
    assert.equal(crawler.isValidUrl("https://user@example.org"), false);
    assert.equal(crawler.isValidUrl("https://other.org"), false);
    assert.equal(crawler.isValidUrl(startUrl + "page"), true);
    assert.equal(crawler.extractText("<h1>Hi</h1><p>Test<br>text</p>"), "Hi Test text");
});

test("crawler defaults to 500 pages only when no limit was provided", () => {
    const startUrl = "https://example.org";
    assert.equal(new Crawler({ startUrl }).maxPages, 500);
    assert.equal(new Crawler({ startUrl, maxPages: 1 }).maxPages, 1);
    for (const maxPages of [null, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => new Crawler({ startUrl, maxPages }), RangeError);
    }
});

test("Excel uploads accept legacy workbooks and reject renamed files", async t => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ City: "Agra" }]), "Cities");
    for (const ext of ["xls", "xlsx", "csv"]) {
        const data = XLSX.write(book, { bookType: ext, type: "base64" });
        const file = await saveFile("data:application/octet-stream;base64," + data, "excel", [ext], "cities." + ext);
        assert.equal(file.success, true);
        t.after(() => deleteFile(file.file));
        const sheets = await extractExcel(file.file);
        assert.deepEqual(Object.values(sheets)[0], [{ City: "Agra" }]);
    }
    const fake = await saveFile("data:text/plain;base64,SGVsbG8=", "excel", ["xls"], "fake.xls");
    assert.equal(fake.success, false);
});
