const mongoose = require('mongoose');

const webhookSchema = new mongoose.Schema({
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
    webhook_name: String,
    description: String,
    status: {
        type: String,
        default: 'true'
    },
    webhook_url: String,
    http_method: {
        type: String,
        enum: ['post', 'patch', 'put'],
        default: 'post'
    },
    payload_format: {
        type: String,
        enum: ['json', 'form_data'],
        default: 'json'
    },
    authentication_type: {
        type: String,
        enum: ['signature', 'bearer_token', 'none']
    },
    form_flow:{
        type: String,
        // `0` for One Question at a Time 
        // `1` Show Entire Form
        enum: ['0', '1'] ,
        default: '1'
    },
    secret_token: String,
    signature_header_name: String,
    payload: [
        {
            field_name: String,
            field_label: String,
            type: {
                type: String,
                default: 'text'
            },
            is_required: {
                type: String,
                default: 'no'
            },
            placeholder: String,
            set_of_value: [String],
            file_type: String,
            file_size: Number,
            min_date: Date,
            max_date: Date,
            min_time: String,
            max_time: String,
            max_len: Number,
            min_len: Number
        }
    ],
    header: [
        {
            header_name: String,
            header_value: String
        }
    ],
    is_mapped: {
        type: Boolean,
        default: false
    },
    user_raw_payload:String,
    mapped_json: String,
    is_del: {
        type: Boolean,
        default: false
    }
}, { timestamps: true });

const webhookModel = new mongoose.model('webhooks', webhookSchema);

module.exports = webhookModel;
