const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: String,
    phone: {
        type: Number,
        unique: true,
        index: true
    },
    password: String,
    profile_img: String,
    vector_collection_name: String,
    selected_property: String
},{timestamps: true});

const userModel = mongoose.model('user', userSchema);

module.exports = userModel;