const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: String,
    phone: Number,
    email: {
        type: String,
        unique: true,
        index: true
    },
    password: String,
    sessionVersion: { type: Number, default: 0 },
    profile_img: String,
    vector_collection_name: String,
    selected_property: String
}, { timestamps: true });

const userModel = mongoose.model('user', userSchema);

module.exports = userModel;
