const mongoose = require('mongoose');


const propertySchema = new mongoose.Schema({
    user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'user',
        required: true,
        index: true
    },
    name: String,
    business_type: String,
    custom_type: String,
    secure_key: String,
    // After a transfer, keep using the original property-filtered vector index.
    vector_collection_name: { type: String, select: false },
    property_phone: String,
    property_whatsapp: String,
    property_email: String,
    allowed_domains: Array,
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
