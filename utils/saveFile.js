const fs = require("fs/promises");
const path = require("path");
const { fileTypeFromBuffer } = require("file-type");
const ApiError = require("../utils/ApiError");
const crypto = require("crypto");


// allowFormat: pdf | txt;
const saveFile = async (base64Data, type, allowFormat) => {
    try {
        const matches = base64Data.match(/^data:(.+);base64,(.+)$/);

        if (!matches) {
            return {
                success: false,
                err: 'unsupported or invalid file'
            }
        }

        const buffer = Buffer.from(matches[2], "base64");

        // Detect actual file type from binary
        const detected = await fileTypeFromBuffer(buffer);

        if (type !== 'txt' && type !== 'manual') {
            if (!detected) {
                return {
                    success: false,
                    err: 'unsupported or invalid file type'
                }
            }

            if (allowFormat !== detected.ext) {
                return {
                    success: false,
                    err: 'unsupported or invalid file type'
                }
            }
        }

        const filePath = path.join(__dirname, "..", "temp", `${crypto.randomUUID()}.${allowFormat}`)
        await fs.writeFile(filePath, buffer);

        return {
            success: true,
            file: filePath
        }
    } catch (err) {
        return {
            success: false,
            err: err.message
        }
    }
};

module.exports = {
    saveFile,
};