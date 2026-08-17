const fs = require("fs/promises");
const path = require("path");
const { fileTypeFromBuffer } = require("file-type");
const ApiError = require("../utils/ApiError");
const crypto = require("crypto");


// allowFormat: pdf | txt;
const saveFile = async (base64Data, type, allowFormat, filename) => {
    try {
        const matches = base64Data.match(/^data:(.+);base64,(.+)$/);

        if (!matches) {
            return {
                success: false,
                err: "Unsupported or invalid file."
            };
        }

        const buffer = Buffer.from(matches[2], "base64");

        // Text / manual doesn't need binary detection
        if (type !== "txt" && type !== "manual") {

            const detected = await fileTypeFromBuffer(buffer);

            if (type === "excel") {
                const extension = path.extname(filename).toLowerCase().replace(".", "");

                if (!allowFormat.includes(extension)) {
                    return {
                        success: false,
                        err: "Unsupported or invalid file type."
                    };
                }

                // CSV doesn't have a binary signature
                if (extension !== "csv" && !detected) {
                    return {
                        success: false,
                        err: "Unsupported or invalid file type."
                    };
                }

                // For binary Excel files, verify actual detected extension
                if (extension !== "csv" && detected.ext !== extension) {
                    return {
                        success: false,
                        err: "File extension does not match file content."
                    };
                }
            }

            if (type === "pdf") {
                if (!detected) {
                    return {
                        success: false,
                        err: "Unsupported or invalid file type."
                    };
                }

                if (!allowFormat.includes(detected.ext)) {
                    return {
                        success: false,
                        err: "Unsupported or invalid file type."
                    };
                }
            }
        }

        const filePath = path.join(__dirname, "..", "temp", `${crypto.randomUUID()}-${filename}`);

        await fs.writeFile(filePath, buffer);

        return {
            success: true,
            file: filePath
        };

    } catch (err) {
        return {
            success: false,
            err: err.message
        };
    }
};

module.exports = {
    saveFile,
};