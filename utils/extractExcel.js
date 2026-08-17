const fs = require("fs/promises");
const XLSX = require("xlsx");
const { Document } = require("@langchain/core/documents")


const extractExcel = async (filePath) => {
  try {
    const workbook = XLSX.readFile(filePath);

    const allData = {};

    workbook.SheetNames.forEach(sheetName => {
      const worksheet = workbook.Sheets[sheetName];
      allData[sheetName] = XLSX.utils.sheet_to_json(worksheet, { defval: null })
    });

    return allData;
  } catch (error) {
    console.error("EXCEL extraction error:", error);
    throw error;
  }
};

const rowsToBatchedDocuments = (allData, batchSize = 10) => {
  const documents = [];

  Object.entries(allData).forEach(([sheetName, rows]) => {
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      const content = batch
        .map(row => Object.entries(row).map(([k, v]) => `${k}: ${v}`).join(", "))
        .join("\n");

      documents.push(
        new Document({
          pageContent: content,
          metadata: { sheet: sheetName, startRow: i, endRow: i + batch.length - 1 },
        })
      );
    }
  });

  return documents;
};


module.exports = {
  extractExcel,
  rowsToBatchedDocuments
};