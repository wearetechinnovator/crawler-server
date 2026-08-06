const fs = require("fs/promises");
const path = require("path");

const saveFile = async (base64Data, filename) => {
    try {
        const matches = base64Data.match(/^data:(.+);base64,(.+)$/);
        
        if (!matches) {
            throw new Error("Invalid Base64 data");
        }

        const buffer = Buffer.from(matches[2], "base64");

        await fs.writeFile(
            path.join(__dirname, "..", "temp", filename),
            buffer
        );

        return true;
    } catch (err) {
        return false;
    }
};

module.exports = {
    saveFile,
};