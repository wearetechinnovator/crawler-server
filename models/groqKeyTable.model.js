const mongoose = require("mongoose");

const groqKeyTableSchema = new mongoose.Schema({
    key: String,
    status: {
        type: String,
        enum: ['active', 'inactive'],
        default: 'active'
    },
    inactive_at: Date,
    in_operation: {
        type: String,
        enum: ['yes', 'no'],
        default: 'no'
    },
    no_of_user: Number,
    is_del:{
        type: Boolean,
        default: false
    }
}, { timestamps: true });


const groqKeyTableModel = mongoose.model('groq_key_table', groqKeyTableSchema);

module.exports = groqKeyTableModel;