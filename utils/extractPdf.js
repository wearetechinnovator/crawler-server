const fs = require("fs/promises");
const path = require("path");
const pdf = require("pdf-parse");

const extractPdf = async (filename) => {
    const filePath = path.join(__dirname, "..", "temp", filename);

    const buffer = await fs.readFile(filePath);

    const { text } = await pdf(buffer);

    return text;
};

module.exports = {
    extractPdf,
};