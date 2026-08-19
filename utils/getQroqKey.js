const groqKeyTableModel = require("../models/groqKeyTable.model");

const getGroqKey = async () => {
    const keyData = await groqKeyTableModel.find({
        status: "active",
        is_del: false
    });

    if (!keyData.length) {
        throw new Error("No active Groq key available");
    }

    const random = Math.floor(Math.random() * keyData.length);
    const selectedKey = keyData[random];

    console.log("********Selected key:", selectedKey.key)
    return selectedKey.key;
};

const updateGroqKey = async (key) => {
    console.log("********inActive key:", key)
    await groqKeyTableModel.updateOne({ key }, {
        $set: {
            status: 'inactive',
            inactive_at: Date.now()
        }
    })
}

module.exports = {
    getGroqKey,
    updateGroqKey
}