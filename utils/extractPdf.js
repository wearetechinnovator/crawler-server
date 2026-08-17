const fs = require("fs/promises");
const { PDFParse } = require("pdf-parse");

const extractPdf = async (filePath) => {
    try {
        const buffer = await fs.readFile(filePath);

        const parser = new PDFParse({ data: buffer });
        const result = await parser.getText();

        await parser.destroy();

        return result.text;
    } catch (error) {
        console.error("PDF extraction error:", error);
        throw error;
    }
};


module.exports = {
    extractPdf
};