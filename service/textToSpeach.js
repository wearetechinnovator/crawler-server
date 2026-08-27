const { KokoroTTS } = require('kokoro-js');
const axios = require('axios')
const FormData = require("form-data");



function createWavBuffer(samples, sampleRate = 24000) {
    const buffer = Buffer.alloc(44 + samples.length * 2);

    // RIFF header
    buffer.write("RIFF", 0);
    buffer.writeUInt32LE(36 + samples.length * 2, 4);
    buffer.write("WAVE", 8);

    // fmt chunk
    buffer.write("fmt ", 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20); // PCM
    buffer.writeUInt16LE(1, 22); // mono
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);

    // data chunk
    buffer.write("data", 36);
    buffer.writeUInt32LE(samples.length * 2, 40);

    // Float32 → Int16
    for (let i = 0; i < samples.length; i++) {
        const sample = Math.max(-1, Math.min(1, samples[i]));

        buffer.writeInt16LE(
            sample < 0
                ? sample * 0x8000
                : sample * 0x7fff,
            44 + i * 2
        );
    }

    return buffer;
}


const getSpeach = async (text) => {
    try {
        const tts = await KokoroTTS.from_pretrained(
            "onnx-community/Kokoro-82M-ONNX",
            {
                dtype: "q8"
            }
        );

        const audio = await tts.generate(text, {
            voice: "af_heart"
        });

        // Convert generated audio to WAV Buffer
        const wavBuffer = createWavBuffer(
            audio.audio,
            audio.sampling_rate || 24000
        );

        return wavBuffer;
    } catch (err) {
        console.log("Generate Speak Error:", err);
        return null;
    }

}

const getSpeach2 = async (text) => {
    try {
        const voiceId = "gHu9GtaHOXcSqFTK06ux";

        const response = await axios.post(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
            {
                text,
                model_id: "eleven_flash_v2_5",
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.75
                }
            },
            {
                headers: {
                    "xi-api-key": process.env.ELEVENLABS_API_KEY,
                    "Content-Type": "application/json",
                    Accept: "audio/mpeg"
                },
                responseType: "arraybuffer"
            }
        );

        return Buffer.from(response.data);
    } catch (err) {
        console.log(err);
        return null;
    }
}

module.exports = {
    getSpeach,
    getSpeach2
}