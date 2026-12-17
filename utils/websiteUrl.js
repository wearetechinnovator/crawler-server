const { isIP } = require("node:net");

function isWwwRedirect(source, target) {
    if (target.protocol !== "https:" || source.port !== target.port || target.username || target.password) {
        return false;
    }
    const base = source.hostname.replace(/^www\./, "");
    if (!base.includes(".") || isIP(base)) return false;
    const alias = source.hostname === base ? "www." + base : base;
    return target.hostname === alias;
}

module.exports = { isWwwRedirect };
