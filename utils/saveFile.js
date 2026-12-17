const fs = require("fs/promises");
const path = require("path");
const { fileTypeFromBuffer } = require("file-type");
const { CFB } = require("xlsx");
const crypto = require("crypto");


// allowFormat: pdf | txt;
const saveFile = async (base64Data, type, allowFormat, filename) => {
    try {
        const matches = typeof base64Data === "string" && base64Data.match(/^data:([^,]*);base64,([A-Za-z0-9+/]+={0,2})$/);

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
                const legacyExcel = extension === "xls" && detected.ext === "cfb" &&
                    CFB.read(buffer, { type: "buffer" }).FileIndex.some(entry => ["Workbook", "Book"].includes(entry.name));
                if (extension !== "csv" && detected.ext !== extension && !legacyExcel) {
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

        const temp = path.join(__dirname, "..", "temp");
        await fs.mkdir(temp, { recursive: true });
        const extension = type === "excel" ? path.extname(filename).toLowerCase() : (type === "pdf" ? ".pdf" : ".txt");
        const filePath = path.join(temp, crypto.randomUUID() + extension);

        await fs.writeFile(filePath, buffer);

        return {
            success: true,
            file: filePath
        };

    } catch (err) {
        return {
            success: false,
            err: "Unable to process the uploaded file."
        };
    }
};

module.exports = {
    saveFile,
};