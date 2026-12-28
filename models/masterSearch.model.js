const mongoose = require("mongoose");

const masterSearchSchema = new mongoose.Schema({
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
    is_master_search_enable:{
        type: Boolean,
        default: false
    },
    trigger_id: {
        type: String,
        default: null
    },
    default_search_field_id: {
        type: String,
        default: null
    },
    is_floating_searach: {
        type: Boolean,
        default: false
    },
    window_type: {
        type: String,
        enum: ['full', 'small'],
        defualt: 'full'
    }
}, { timestamps: true });

const masterSearchModel = new mongoose.model("master_search_config", masterSearchSchema)

module.exports = masterSearchModel;