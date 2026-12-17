const fs = require("fs/promises");
const { PDFParse } = require("pdf-parse");

const extractPdf = async (filePath) => {
    let parser;
    try {
        const buffer = await fs.readFile(filePath);

        parser = new PDFParse({ data: buffer });
        const result = await parser.getText();

        return result.text;
    } catch (error) {
        console.error("PDF extraction error:", error);
        throw error;
    } finally {
        await parser?.destroy();
    }
};


module.exports = {
    extractPdf
};