const cron = require("node-cron");
const groqKeyTableModel = require("../models/groqKeyTable.model");


const activeGroqKey = () => {
    cron.schedule('5 * * * *', async () => {
        try {
            const inactiveAt = new Date();
            inactiveAt.setHours(inactiveAt.getHours() - 5);

           await groqKeyTableModel.updateMany({
                status: 'inactive',
                inactive_at: { $lte: inactiveAt }
            }, {
                $set: {
                    status: 'active',
                }
            });
        } catch (error) {
            console.error('Error fetching inactive keys:', error);
        }
    });
}

module.exports = {
    activeGroqKey
}