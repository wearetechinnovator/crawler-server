const { KokoroTTS } = require('kokoro-js');
const axios = require('axios')
const FormData = require("form-data");
const { SarvamAIClient } = require("sarvamai");
const fs = require("node:fs")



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

// Eleven Labs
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

// Sarvam AI
const getSpeach3 = async (text) => {
    try {
        const client = new SarvamAIClient({
            apiSubscriptionKey: "sk_67lkar37_4S8xYCLHQk7YIxgTRdY9S4oX",
        });

        const response = await client.textToSpeech.convertStream({
            text: text,
            target_language_code: "en-IN",
            speaker: "ritu",
            model: "bulbul:v3",
            pace: 1,
            speech_sample_rate: 22050,
        });

        const audio = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync("output.mp3", audio);

        return audio;

    } catch (err) {
        return null;
    }
}

// Gemini
const getSpeach4 = async (text) => {
    const fs = require('fs');

    // Raw 24kHz PCM Audio-কে Playable WAV File-এ কনভার্ট করার হেলপার ফাংশন
    function pcmToWavBuffer(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
        const dataSize = pcmBuffer.length;
        const header = Buffer.alloc(44);

        header.write("RIFF", 0);
        header.writeUInt32LE(36 + dataSize, 4);
        header.write("WAVE", 8);
        header.write("fmt ", 12);
        header.writeUInt32LE(16, 16);
        header.writeUInt16LE(1, 20); // Raw PCM
        header.writeUInt16LE(numChannels, 22);
        header.writeUInt32LE(sampleRate, 24);
        header.writeUInt32LE((sampleRate * numChannels * bitsPerSample) / 8, 28);
        header.writeUInt16LE((numChannels * bitsPerSample) / 8, 32);
        header.writeUInt16LE(bitsPerSample, 34);
        header.write("data", 36);
        header.writeUInt32LE(dataSize, 40);

        return Buffer.concat([header, pcmBuffer]);
    }

    try {
        const apiKey = process.env.GEMINI_API_KEY || "AQ.Ab8RN6IPU6dIrMjnKSXyOdWLwTpQsOX8fndStMoQTid4h4jHAg";
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${apiKey}`;

        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [
                    {
                        parts: [{ text: text }]
                    }
                ],
                generationConfig: {
                    responseModalities: ["AUDIO"],
                    speechConfig: {
                        voiceConfig: {
                            prebuiltVoiceConfig: {
                                voiceName: "Kore" // Female Voice Persona
                            }
                        }
                    }
                }
            })
        });

        const data = await response.json();
        const part = data.candidates?.[0]?.content?.parts?.[0];

        if (!part?.inlineData?.data) {
            throw new Error(data.error?.message || "Gemini API থেকে অডিও পাওয়া যায়নি");
        }

        const rawAudioBuffer = Buffer.from(part.inlineData.data, "base64");
        const mimeType = part.inlineData.mimeType || "";

        // অডিওটি PCM ফরম্যাটে থাকলে WAV ফরম্যাটে কনভার্ট করা হচ্ছে
        const audioBuffer = (mimeType.includes("pcm") || mimeType.includes("L16") || mimeType.includes("raw"))
            ? pcmToWavBuffer(rawAudioBuffer, 24000, 1, 16)
            : rawAudioBuffer;

        // অডিও ফাইল তৈরি হচ্ছে output.wav নামে
        fs.writeFileSync("output.wav", audioBuffer);


        return audioBuffer;

    } catch (err) {
        console.error("Gemini TTS Error:", err);
        return null;
    }
}


module.exports = {
    getSpeach,
    getSpeach2,
    getSpeach3,
    getSpeach4
}