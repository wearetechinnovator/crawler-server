const mongoose = require("mongoose");

const customEqualizerSchema = new mongoose.Schema({
    user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    property_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'property',
        required: true,
        index: true
    },
    equalizer_name: { type: String, required: true, trim: true },
    behaves_with_human: String,
    response_length: String,
    response_creativity: String
},{timestamps: true});

customEqualizerSchema.index({ user_id: 1, property_id: 1, equalizer_name: 1 }, { unique: true });

const customEqualizerModel = new mongoose.model('custom_qualizers', customEqualizerSchema);

module.exports = customEqualizerModel;
