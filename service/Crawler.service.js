const { chromium } = require("playwright");
const cheerio = require("cheerio");
const crypto = require("crypto");
const PQueue = require("p-queue").default;
const { getIO } = require("../socket/socket");

class Crawler {
    constructor(options = {}) {
        this.propertyId = options.propertyId;
        this.sourceId = options.sourceId;

        this.startUrl = options.startUrl;
        this.host = new URL(this.startUrl).host;

        this.maxPages = options.maxPages || 100;

        this.chunkSize = options.chunkSize ?? 1200;
        this.chunkOverlap = options.chunkOverlap ?? 200;
        if (!Number.isInteger(this.chunkSize) || !Number.isInteger(this.chunkOverlap) ||
            this.chunkOverlap < 0 || this.chunkOverlap >= this.chunkSize) {
            throw new RangeError("Chunk overlap must be nonnegative and smaller than chunk size");
        }

        this.visited = new Set();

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
        this.browser = await chromium.launch({
            headless: true,
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined
        });

        this.context = await this.browser.newContext();

        await this.context.route("**/*", async (route) => {
            const resourceType = route.request().resourceType();

            if (["image","stylesheet", "font","media"].includes(resourceType)) {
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

    normalizeUrl(url) {
        try {
            const parsed = new URL(url);
            parsed.hash = "";
            return parsed.toString().replace(/\/$/, "");
        } catch {
            return null;
        }
    }

    isValidUrl(url) {
        try {
            const parsed = new URL(url);
            if (parsed.host !== this.host) {
                return false;
            }

            if (
                parsed.pathname.match(
                    /\.(jpg|jpeg|png|gif|svg|pdf|zip|mp4|mp3|ico|webp)$/i
                )
            ) {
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

        return $("body")
            .text()
            .replace(/\s+/g, " ")
            .trim();
    }

    async autoScroll(page) {
        try {
            await page.evaluate(() => {
                window.scrollTo(
                    0,
                    document.body.scrollHeight
                );
            });

            await page.waitForTimeout(1000);
        } catch {
            //
        }
    }

    chunkText(text, url) {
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
            const response = await page.goto(url, {
                waitUntil: "domcontentloaded",
                timeout: 30000
            });


            if (!response?.ok()) throw new Error("Page did not load successfully");
            const title = await page.title();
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
                        title, favicon
                    }
                })

                this.siteInfoSend = true;
            }


            console.log("Page title", title);
            console.log("Page favicon", favicon);

            await this.autoScroll(page);

            const html = await page.content();

            const text = this.extractText(html);

            if (text) {
                const pageChunks = this.chunkText(text, url);
                this.finalChunks.push(
                    ...pageChunks
                );
            }

            const time = Date.now() - startTime;

            this.allUrls.push({
                url: url,
                time: time
            });

            const links = await page.$$eval("a", (elements) => elements.map((a) => a.href).filter(Boolean));

            for (const link of links) {
                const normalized = this.normalizeUrl(link);
                if (normalized && this.isValidUrl(normalized) && !this.visited.has(normalized)) {
                    this.queue.add(() =>
                        this.crawlPage(normalized)
                    ).catch(error => console.error("Page failed", error.message));
                }
            }
        } catch (err) {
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

            console.log(`Crawled ${this.visited.size} pages`);

            console.log(`Generated ${this.finalChunks.length} chunks`);

            return {
                chunks: this.finalChunks,
                count: this.visited.size,
                urls: this.allUrls
            };
        } finally {
            this.siteInfoSend = false; // For send site info data via Socket;
            await this.close();
        }
    }
}

module.exports = Crawler;