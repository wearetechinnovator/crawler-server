const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fileTypeFromBuffer } = require("file-type");
const ApiError = require("./ApiError");

const uploads = path.join(__dirname, "..", "uploads");

async function discard(filename, prefix) {
    if (!filename?.startsWith(prefix + "_") || path.basename(filename) !== filename) return;
    try {
        await fs.unlink(path.join(uploads, filename));
    } catch (error) {
        if (error.code !== "ENOENT") console.error("Image cleanup failed", error.code);
    }
}

// Keep the original file until the database has accepted its replacement.
async function saveImage({ previous = "", image, remove, prefix, maxBytes }, persist) {
    if (!remove && (!image || image === previous)) {
        await persist(undefined);
        return previous;
    }

    let filename = "";
    if (!remove) {
        const match = typeof image === "string" && image.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i);
        if (!match) throw new ApiError(422, "Invalid image format");
        const buffer = Buffer.from(match[1], "base64");
        if (maxBytes && buffer.length > maxBytes) throw new ApiError(422, "Image is too large");
        const detected = await fileTypeFromBuffer(buffer).catch(() => null);
        if (!["jpg", "png", "webp"].includes(detected?.ext)) throw new ApiError(422, "Unsupported image");
        filename = prefix + "_" + randomUUID() + "." + detected.ext;
        await fs.mkdir(uploads, { recursive: true });
        await fs.writeFile(path.join(uploads, filename), buffer, { flag: "wx" });
    }
    try {
        await persist(filename);
    } catch (error) {
        await discard(filename, prefix);
        throw error;
    }
    await discard(previous, prefix);
    return filename;
}

module.exports = saveImage;
