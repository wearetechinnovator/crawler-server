const DEFAULT_CRAWL_PAGES = 500;

function isValidPageLimit(value) {
    return Number.isSafeInteger(value) && value >= 1;
}

module.exports = { DEFAULT_CRAWL_PAGES, isValidPageLimit };
