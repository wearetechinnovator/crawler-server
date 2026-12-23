const mongoose = require('mongoose');


const propertySchema = new mongoose.Schema({
    user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true
    },
    name: String,
    business_type: String,
    custom_type: String,
    secure_key: String,
    property_phone: String,
    property_whatsapp: String,
    property_email: String,
    public_key: {
        type: String,
        index: true
    },
    is_del: {
        type: Boolean,
        default: false
    }
}, { timestamps: true });

const propertyModel = mongoose.model('property', propertySchema);

module.exports = propertyModel;