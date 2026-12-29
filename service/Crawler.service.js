const { chromium } = require("playwright");
const cheerio = require("cheerio");
const crypto = require("crypto");
const PQueue = require("p-queue").default;
const { getIO } = require("../socket/socket");
const { isWwwRedirect } = require("../utils/websiteUrl");
const { DEFAULT_CRAWL_PAGES, isValidPageLimit } = require("../utils/crawlPageLimit");

const browserCheckTitle = /^(checking your browser\b|just a moment\s*\.*$|performing security verification\b)/i;
const loadingText = /^loading[\s.\u2026]*$/i;

class Crawler {
    constructor(options = {}) {
        this.propertyId = options.propertyId;
        this.sourceId = options.sourceId;

        this.startUrl = this.normalizeUrl(options.startUrl);
        this.host = new URL(this.startUrl).host;
        this.canonicalOrigin = null;

        this.maxPages = options.maxPages === undefined ? DEFAULT_CRAWL_PAGES : options.maxPages;
        if (!isValidPageLimit(this.maxPages)) {
            throw new RangeError("Invalid page limit");
        }

        if (this.maxPages > 500) {
            this.maxPages = 500;
        }

        this.chunkSize = options.chunkSize ?? 1200;
        this.chunkOverlap = options.chunkOverlap ?? 200;
        if (!Number.isInteger(this.chunkSize) || !Number.isInteger(this.chunkOverlap) ||
            this.chunkOverlap < 0 || this.chunkOverlap >= this.chunkSize) {
            throw new RangeError("Chunk overlap must be nonnegative and smaller than chunk size");
        }

        this.visited = new Set();
        this.scheduled = new Set([this.startUrl]);

        this.queue = new PQueue({
            concurrency: options.concurrency || 3
        });

        this.finalChunks = [];

        this.allUrls = [];

        this.browser = null;
        this.context = null;

        this.siteInfoSend = false;

    }

    async init() {
        const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
        try {
            this.browser = await chromium.launch({ headless: true, executablePath });
        } catch (err) {
            if (executablePath || !err.message.includes("Executable doesn't exist")) throw err;
            // Use installed Chrome if the Playwright browser isn't installed.
            this.browser = await chromium.launch({ headless: true, channel: "chrome" });
        }

        this.context = await this.browser.newContext({ serviceWorkers: "block" });

        await this.context.route("**/*", async (route) => {
            const resourceType = route.request().resourceType();

            if (["image", "stylesheet", "font", "media"].includes(resourceType) ||
                (resourceType === "document" && !this.isValidUrl(route.request().url()))) {
                await route.abort();
            } else {
                await route.continue();
            }
        });
    }

    async close() {
        if (this.context) {
            await this.context.close();
        }

        if (this.browser) {
            await this.browser.close();
        }
    }

    normalizeUrl(url, base) {
        try {
            const parsed = new URL(url, base);
            // HashRouter paths are distinct pages. Section anchors share a document.
            if (!/^#!?\//.test(parsed.hash)) parsed.hash = "";
            return parsed.href === parsed.origin + "/" ? parsed.origin : parsed.href;
        } catch {
            return null;
        }
    }

    isValidUrl(url) {
        try {
            const parsed = new URL(url);
            if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
                (parsed.host !== this.host && parsed.origin !== this.canonicalOrigin)) {
                return false;
            }

            if (parsed.pathname.match(/\.(jpg|jpeg|png|gif|svg|pdf|zip|mp4|mp3|ico|webp)$/i)) {
                return false;
            }

            return true;
        } catch {
            return false;
        }
    }

    extractText(html) {
        const $ = cheerio.load(html);

        $("script").remove();
        $("style").remove();
        $("noscript").remove();
        $("br, p, div, li, td, th, h1, h2, h3, h4, h5, h6, section, article").after(" ");

        const text = $("body")
            .text()
            .replace(/\s+/g, " ")
            .trim();
        return loadingText.test(text) ? "" : text;
    }

    acceptCanonicalRedirect(request) {
        // Trust a www alias only when the verified start URL actually redirects there.
        const source = new URL(this.startUrl);
        const target = new URL(request.url());
        if (!isWwwRedirect(source, target)) return;
        let previous = request.redirectedFrom();
        if (!previous) return;
        while (previous) {
            const hop = new URL(previous.url());
            if (!this.isValidUrl(hop.href) && !isWwwRedirect(source, hop)) return;
            if (!previous.redirectedFrom() && this.normalizeUrl(hop.href) !== this.startUrl) return;
            previous = previous.redirectedFrom();
        }
        this.canonicalOrigin = target.origin;
    }

    checkDocument(url, response) {
        if (!this.isValidUrl(url)) throw new Error("Page left the verified website");
        if (!response) throw new Error("No HTTP response received");
        if (!response.ok()) throw new Error(`HTTP ${response.status()} ${response.statusText()}`);
    }

    async loadPage(page, url) {
        // A browser check can reload the same URL with a different HTTP status.
        let response;
        page.on("response", res => {
            if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) {
                response = res;
            }
        });
        const initial = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        if (url === this.startUrl && initial) this.acceptCanonicalRedirect(initial.request());
        if (!this.isValidUrl(page.url())) throw new Error("Page redirected outside the verified website");

        if (browserCheckTitle.test(await page.title())) {
            try {
                await page.waitForFunction(
                    check => document.readyState !== "loading" && !check.test(document.title),
                    browserCheckTitle, { timeout: 15000, polling: 200 }
                );
            } catch (err) {
                if (err.name !== "TimeoutError") throw err;
                throw new Error(`Browser check did not complete (HTTP ${response?.status()})`);
            }
        }

        this.checkDocument(page.url(), response);
        await this.waitForContent(page);
        this.checkDocument(page.url(), response);
        const links = await this.discoverLinks(page, response, url === this.startUrl);
        this.checkDocument(page.url(), response);
        return { response, links };
    }

    async waitForContent(page) {
        // Client-rendered pages can still be empty at DOMContentLoaded.
        try {
            await page.waitForFunction(loading => {
                const root = document.querySelector("main") || document.querySelector("#root, #__next") || document.body;
                const text = root?.innerText?.trim();
                return text && !loading.test(text);
            }, loadingText, { timeout: 10000, polling: 200 });
        } catch (err) {
            if (err.name !== "TimeoutError") throw err;
            // A page with no main text can still link to other pages.
        }

        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(1000);
    }

    async discoverLinks(page, response, isStartPage) {
        const links = new Set();
        const current = this.normalizeUrl(page.url());
        const collect = (hrefs, base) => {
            for (const href of hrefs) {
                const url = this.normalizeUrl(href, base);
                if (url && url !== current && !this.scheduled.has(url) && this.isValidUrl(url)) {
                    links.add(url);
                }
            }
        };
        const readLinks = async () => {
            collect(await page.$$eval("a[href], area[href]", nodes => nodes.map(a => a.href)));
        };
        await readLinks();

        if (isStartPage && this.maxPages > 1 && !links.size) {
            // Hydration can replace server-rendered navigation with a temporary shell.
            const html = await response.text().catch(() => "");
            if (html) {
                const $ = cheerio.load(html);
                const base = this.normalizeUrl($("base[href]").first().attr("href") || "", response.url());
                collect($("a[href], area[href]").map((_, el) => $(el).attr("href")).get(), base || response.url());
            }

            // A React shell can show text before its internal links arrive.
            for (let attempt = 0; !links.size && attempt < 8; attempt++) {
                await page.waitForTimeout(500);
                await readLinks();
            }
        }
        return links;
    }

    chunkText(text, url, title) {
        const cleanText = text.replace(/\s+/g, " ").trim();
        const chunks = [];
        let start = 0;

        while (start < cleanText.length) {
            const end = start + this.chunkSize;

            const content = cleanText.slice(start, end);

            chunks.push({
                id: crypto.randomUUID(),
                content,
                meta: {
                    url,
                    title,
                    host: this.host,
                    chunkIndex: chunks.length,
                    crawledAt: new Date().toISOString(),
                }
            });

            if (end >= cleanText.length) break;
            start += this.chunkSize - this.chunkOverlap;
        }

        return chunks;
    }

    sendProgress(propertyId, url) {
        try {
            const io = getIO();
            io.to(`crawl:${propertyId}`).emit("page_crawling", { url, sourceId: this.sourceId });
        } catch (err) {
            console.error("Socket Error:", err.message);
        }
    }

    sendViaSocket({ propertyId, name, data }) {
        try {
            const io = getIO();
            io.to(`crawl:${propertyId}`).emit(name, { ...data, sourceId: this.sourceId });
        } catch (err) {
            console.error("Socket Error:", err.message);
        }
    }

    async crawlPage(url) {
        if (this.visited.has(url)) {
            return;
        }

        if (this.visited.size >= this.maxPages) {
            return;
        }

        this.visited.add(url);

        const startTime = Date.now();

        this.sendProgress(this.propertyId, url);

        const page = await this.context.newPage();

        try {
            const { response, links } = await this.loadPage(page, url);
            const title = await page.title();

            if (browserCheckTitle.test(title)) throw new Error("Browser check did not complete");
            
            const favicon = await page.evaluate(() => {
                const icon =
                    document.querySelector('link[rel="icon"]') ||
                    document.querySelector('link[rel="shortcut icon"]') ||
                    document.querySelector('link[rel*="icon"]');

                return icon?.href || null;
            });

            if (!this.siteInfoSend) {
                this.sendViaSocket({
                    propertyId: this.propertyId,
                    name: "siteInfo",
                    data: {
                        title, favicon, status: response.status(),
                        contentType: response.headers()["content-type"]?.split(";")[0]
                    }
                })

                this.siteInfoSend = true;
            }

            const finalUrl = this.normalizeUrl(page.url());

            if (!this.isValidUrl(finalUrl)) throw new Error("Page left the verified website");

            this.scheduled.add(finalUrl);
            const html = await page.content();
            if (this.allUrls.some(page => page.url === finalUrl)) return;

            const text = this.extractText(html);

            if (text) {
                const pageChunks = this.chunkText(text, finalUrl, title);
                this.finalChunks.push(
                    ...pageChunks
                );
            }

            const time = Date.now() - startTime;

            this.allUrls.push({
                url: finalUrl,
                time: time,
                title: title
            });

            let queued = 0;
            for (const normalized of links) {
                if (this.visited.size + this.queue.size >= this.maxPages) break;
                if (!this.scheduled.has(normalized)) {
                    this.scheduled.add(normalized);
                    queued++;
                    this.queue.add(() =>
                        this.crawlPage(normalized)
                    ).catch(error => console.error("Page failed", error.message));
                }
            }
            if (url === this.startUrl) {
                console.log(`[crawl] ${this.host} -> ${new URL(finalUrl).host}, found ${links.size} internal links, queued ${queued}, limit ${this.maxPages}`);
            }
        } catch (err) {
            if (url === this.startUrl && !this.allUrls.length) {
                throw new Error(`Failed to crawl ${url}: ${err.message}`, { cause: err });
            }
            console.error(`Failed: ${url}`, err.message);
        } finally {
            await page.close();
        }
    }

    async start() {
        try {
            await this.init();
            await this.queue.add(() =>
                this.crawlPage(this.startUrl)
            );

            await this.queue.onIdle();

            console.log(`Crawled ${this.allUrls.length} pages`);

            console.log(`Generated ${this.finalChunks.length} chunks`);

            return {
                chunks: this.finalChunks,
                count: this.allUrls.length,
                urls: this.allUrls
            };
        } finally {
            this.siteInfoSend = false; // For send site info data via Socket;
            await this.close();
        }
    }
}

module.exports = Crawler;
