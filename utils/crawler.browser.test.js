const test = require("node:test");
const assert = require("node:assert/strict");
const Crawler = require("../service/Crawler.service");

const startUrl = "https://example.org";

// Serve all requests locally in Playwright, including the same-URL reload.
function createCrawler(respond, options = {}) {
    const crawler = new Crawler({ startUrl, maxPages: 2, ...options });
    const init = crawler.init.bind(crawler);
    crawler.init = async () => {
        await init();
        await crawler.context.route("**/*", route => {
            const path = new URL(route.request().url()).pathname;
            return route.fulfill({ contentType: "text/html", ...respond(path) });
        });
    };
    crawler.sendProgress = () => {};
    crawler.sendViaSocket = () => {};
    return crawler;
}

test("crawler waits for a browser check reload and follows a delayed client-rendered link", async t => {
    let visits = 0;
    const crawler = createCrawler(path => {
        if (path === "/about") return { body: "<h1>About us</h1>" };
        if (path !== "/") return { status: 404 };
        if (++visits === 1) return {
            status: 403,
            body: `<title>Checking your browser before accessing. Just a moment...</title>
                Please wait<script>setTimeout(() => location.reload(), 300)</script>`
        };
        return {
            body: `<title>Home</title><main>Loading...</main>
                <script>setTimeout(() => {
                    document.querySelector("main").innerHTML = '<a href="/about">Training courses</a>';
                }, 1600)</script>`
        };
    });
    const events = t.mock.method(crawler, "sendViaSocket");
    const result = await crawler.start();
    assert.equal(visits, 2);
    assert.equal(events.mock.callCount(), 1);
    const { data } = events.mock.calls[0].arguments[0];
    assert.equal(data.status, 200);
    assert.equal(data.title, "Home");
    assert.deepEqual(result.urls.map(p => p.url), [startUrl, startUrl + "/about"]);
    assert.deepEqual(result.chunks.map(c => c.content), ["Training courses", "About us"]);
});

test("crawler reports a real HTTP failure even when a subrequest succeeds", async () => {
    const crawler = createCrawler(path => path === "/" ? {
        status: 403, body: '<title>Forbidden</title>Access denied<script src="/app.js"></script>'
    } : { contentType: "application/javascript", body: "void 0" });
    await assert.rejects(crawler.start(), /Failed to crawl https:\/\/example\.org: HTTP 403/);
    assert.equal(crawler.finalChunks.length, 0);
});

test("a visible homepage with only section anchors waits for the blog and follows all five articles", async () => {
    const articles = Array.from({ length: 5 }, (_, i) => "/blog/post-" + i);
    const crawler = createCrawler(path => {
        if (path === "/") return {
            body: `<main>Portfolio <a href="/">Home</a><a href="/#about">About</a>
                <a href="https://outside.example/blog">External</a></main>
                <script>setTimeout(() => {
                    document.querySelector("main").insertAdjacentHTML("beforeend", '<a href="/blog">Blog</a>');
                }, 1800)</script>`
        };
        if (path === "/blog") return {
            body: articles.map(slug => `<a href="${slug}">Article</a>`).join("")
        };
        return { body: `<main>${path}</main><a href="/blog">All articles</a>` };
    }, { maxPages: 10, concurrency: 5 });
    const result = await crawler.start();
    assert.deepEqual(result.urls.map(p => p.url).sort(), ["", "/blog", ...articles].map(path => startUrl + path));
    assert.equal(new Set(result.chunks.map(c => c.meta.url)).size, 7);
});

test("homepage recovers a server-rendered link removed during hydration and respects the page limit", async () => {
    const crawler = createCrawler(path => {
        if (path !== "/") return { body: "<main>Article list</main>" };
        return { body: `<main>Portfolio</main>
            <nav><a href="/#contact">Contact</a><a href="https://other.example">External</a>
            <a href="https://[bad">Broken</a><a href="/blog">Blog</a><a href="/extra">Extra</a></nav>
            <script>document.querySelector('nav').remove()</script>` };
    });
    const result = await crawler.start();
    assert.deepEqual(result.urls.map(p => p.url), [startUrl, startUrl + "/blog"]);
});

test("hash routes load separately while section anchors stay on the same page", async () => {
    const crawler = createCrawler(() => ({
        body: `<main>Home <a href="#contact">Contact</a><a href="#/blog">Blog</a></main>
            <script>if (location.hash === "#/blog") document.querySelector("main").textContent = "Article list"</script>`
    }));
    const result = await crawler.start();
    assert.equal(result.chunks[1].meta.url, startUrl + "/#/blog");
    assert.equal(result.chunks[1].content, "Article list");
});
