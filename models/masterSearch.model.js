const mongoose = require("mongoose");

const masterSearchSchema = new mongoose.Schema({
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
    trigger_class: {
        type: String,
        default: null
    },
    default_search_field_class: {
        type: String,
        default: null
    },
    is_floating_searach: {
        type: Boolean,
        default: false
    },
    suggest_questions: {
        type: [String],
        default: []
    },
    window_type: {
        type: String,
        enum: ['full', 'small'],
        default: 'full'
    }
}, { timestamps: true });

masterSearchSchema.pre("init", function (data) {
    // Reuse old names as classes until the property saves its new settings.
    // An explicitly cleared class must not restore a previous ID.
    if (data.trigger_class === undefined && data.trigger_id) {
        data.trigger_class = data.trigger_id.trim().replace(/^#/, "");
    }
    if (data.default_search_field_class === undefined && data.default_search_field_id) {
        data.default_search_field_class = data.default_search_field_id.trim().replace(/^#/, "");
    }
    delete data.trigger_id;
    delete data.default_search_field_id;

    // Only legacy records stored the whole list as a comma-separated string.
    if (typeof data.suggest_questions === "string") {
        data.suggest_questions = data.suggest_questions.split(",").map(q => q.trim()).filter(Boolean);
    } else if (data.suggest_questions == null) {
        data.suggest_questions = [];
    }
});

const masterSearchModel = new mongoose.model("master_search_config", masterSearchSchema)

module.exports = masterSearchModel;
