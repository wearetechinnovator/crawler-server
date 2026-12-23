const DEFAULT_CRAWL_PAGES = 150;

function isValidPageLimit(value) {
    return Number.isSafeInteger(value) && value >= 1;
}

module.exports = { DEFAULT_CRAWL_PAGES, isValidPageLimit };
