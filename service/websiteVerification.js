const axios = require('axios');
const Constant = require("../utils/Constant");
const { isWwwRedirect } = require("../utils/websiteUrl");

const websiteVerification = async (knowledgeSource) => {
    try {
        const url = new URL("/" + Constant.VERIFICATION_FILE, knowledgeSource.name);
        const response = await axios.get(url.href, {
            timeout: 10000,
            maxContentLength: 65536,
            // Allow an HTTPS upgrade and the site's canonical www redirect.
            maxRedirects: url.protocol === "http:" ? 2 : 1,
            beforeRedirect(options) {
                const target = new URL(options.href);
                const upgrade = url.protocol === "http:" && target.protocol === "https:" && target.host === url.host;
                if ((!upgrade && !isWwwRedirect(url, target)) || target.pathname !== url.pathname ||
                    target.username || target.password || target.search || target.hash) throw new Error("Invalid verification redirect");
            }
        });
        return !!knowledgeSource.secure_key && response.data?.secure_key === knowledgeSource.secure_key;
    } catch {
        return false;
    }
}

module.exports = {
    websiteVerification
}
