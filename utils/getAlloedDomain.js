const propertyModel = require("../models/property.model");


module.exports = async () => {
    const propertyData = await propertyModel.find({ is_del: false }, { allowed_origins: 1 });
    let domains = [];

    propertyData.forEach((p, _) => {
        domains = [...domains, ...p.allowed_origins];
    })

    return domains;
}