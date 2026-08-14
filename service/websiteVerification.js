const axios = require('axios');
const Constant = require("../utils/Constant");
const propertyModel = require("../models/property.model");
const knowledgeSourceModel = require('../models/knowledgeSource.model');


const websiteVerification = async ({ sourceId }) => {
    try {
        // Get Property;
        const knowledgeSource = await knowledgeSourceModel.findOne({ _id: sourceId });

        const ORIGIN = knowledgeSource.name;
        const FILE_NAME = Constant.VERIFICATION_FILE;
        
        // Check secure key exist or not
        const response = await axios.get(`${ORIGIN}/${FILE_NAME}`);
        const secureData = response?.data.secure_key;

        if (!secureData) {
            return {
                verify: false,
                msg: "Invalid website!"
            }
        }

        if (knowledgeSource.secure_key !== secureData) {
            return {
                verify: false,
                msg: "Invalid Secure key or invalid website!"
            }
        }

        return true;

    } catch (err) {
        return {
            verify: false,
            msg: "Invalid Secure key or invalid website!"
        }
    }
}

module.exports = {
    websiteVerification
}