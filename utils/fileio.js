const fs = require("node:fs/promises");

const deleteFile = async (filePath) => {
    try {
        await fs.unlink(filePath);
        return true;
    } catch (err) {
        console.error("Error deleting file:", err);
        return false;
    }
};

const readFile = async (filePath) => {
    return await fs.readFile(filePath, "utf-8");
};

module.exports = {
    deleteFile,
    readFile
};