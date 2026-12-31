const widgetSettingModel = require("../models/widgetSettings.model");
const ApiError = require("../utils/ApiError");
const saveImage = require("../utils/managedImage");
const ownedProperty = require("../utils/ownedProperty");
const checkWidgetApiKey = require("../utils/checkWidgetApiKey");


class WidgetController {
    static async verifyOrigin(req, res) {
        const { apiKey } = req.body;
        const origin = req.get("Origin");


        if (!apiKey) {
            throw new ApiError(400, "API key is required");
        }

        if (!origin || origin === "null") {
            throw new ApiError(403, "Invalid origin");
        }

        const propertyData = await checkWidgetApiKey(apiKey);
        const allowedOrigins = propertyData.allowed_origins || [];

        if (!allowedOrigins.includes(origin)) {
            throw new ApiError(403, "Invalid origin, this origin not allowed for embed this chatbot")
        }

        return res.status(200).json({ success: true });
    }

    static async updateSetting(req, res) {
        const {
            propertyId,
            launcher_button_color, launcher_button_icon, launcher_button_position, launcher_button_offset,
            launcher_button_size, launcher_button_shadow, launcher_icon_color, launcher_border_radius,

            initial_message, suggested_questions,

            message_font_size, message_font_family, message_line_height, place_holder_text, send_button_icon,
            input_area_bg, header_logo, bot_name, subtitle, online_status, minimize_button, close_button,
            header_bg, header_text_bg, window_width, window_height, bot_bubble_bg, bot_bubble_text, user_bubble_bg,
            user_bubble_text, bubble_radius, bubble_spacing, remove_logo, show_window_shadow, window_animation,
            show_window_bg_img,

            whatsapp_number, phone_number, email, contact_icon_bg, contact_icon_fg,

            speak_volume, speak_pitch, speak_rate
        } = req.body;
        const data = req.data; // from auth middleware;

        await ownedProperty(propertyId, data.id);

        const filter = { property_id: propertyId };
        const widgetSetting = await widgetSettingModel.findOne(filter);
        const savedLogo = await saveImage({
            previous: widgetSetting?.header_logo, image: header_logo,
            remove: remove_logo === true, prefix: "LOGO"
        }, async filename => {
            const changes = {
                launcher_button_color, launcher_button_icon, launcher_button_position, launcher_button_offset,
                launcher_button_size, launcher_button_shadow, launcher_icon_color, launcher_border_radius,

                initial_message, suggested_questions,

                message_font_size, message_font_family, message_line_height, place_holder_text, send_button_icon,
                input_area_bg, bot_name, subtitle, online_status, minimize_button,
                close_button, header_bg, header_text_bg, window_width, window_height, bot_bubble_bg, bot_bubble_text,
                user_bubble_bg, user_bubble_text, bubble_radius, bubble_spacing, show_window_shadow, window_animation,
                show_window_bg_img,

                whatsapp_number, phone_number, email, contact_icon_bg, contact_icon_fg,

                speak_volume, speak_pitch, speak_rate
            };
            if (filename !== undefined) changes.header_logo = filename;
            await widgetSettingModel.updateOne(filter, { $set: changes }, { upsert: true });
        });

        return res.status(200).json({ msg: "Widget updated successfully", header_logo: savedLogo });

    }

    static async getSetting(req, res) {
        const { propertyId } = req.params;
        const data = req.data; // from auth middleware;

        await ownedProperty(propertyId, data.id);
        const getSetting = await widgetSettingModel.findOne({ property_id: propertyId });

        return res.status(200).json({ data: getSetting || {} });
    }

    static async getSettingForWidget(req, res) {
        const { apiKey } = req.params;

        if (!apiKey) throw new ApiError(401, "Invalid API key");

        const property = await checkWidgetApiKey(apiKey)


        const propertyId = property._id;
        const getSetting = await widgetSettingModel.findOne({
            property_id: propertyId
        });

        const settings = getSetting || new widgetSettingModel();
        const publicSettings = settings.toObject();
        for (const key of ["_id", "__v", "user_id", "property_id"]) delete publicSettings[key];

        return res.status(200).json({ data: publicSettings });
    }
}


module.exports = WidgetController;