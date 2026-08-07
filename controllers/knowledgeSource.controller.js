const knowledgeSourceModel = require("../models/knowledgeSource.model");
const ApiError = require("../utils/ApiError");
const Qdrantclient = require("../db/qdrant");
const userModel = require("../models/user.model");


class KnowledgeSourceController {
    static async getSource(req, res) {
        const { propertyId } = req.query;
        const data = req.data; // from auth middleware

        const page = req.query?.page || 1;
        const limit = req.query?.limit || 10;
        const skip = (Number(page) - 1) * Number(limit);

        if (!propertyId) {
            throw new ApiError(400, "Property id is required.");
        }

        const sourceData = await knowledgeSourceModel.find({ property_id: propertyId, user_id: data.id })
            .skip(skip)
            .limit(limit)
            .sort({ _id: -1 })


        return res.status(200).json({ data: sourceData });
    }


    static async deleteSource(req, res) {
        const { sourceId, propertyId, type } = req.body;
        const data = req.data; // from auth middleware

        if (!propertyId || !sourceId) {
            throw new ApiError(400, "sourceId and proeprtyId is required.");
        }

        const userData = await userModel.findOne({ _id: data.id });

        await Qdrantclient.delete(
            userData.vector_collection_name,
            {
                filter: {
                    must: [
                        {
                            key: "metadata.propertyId",
                            match: {
                                value: String(propertyId)
                            }
                        },
                        {
                            key: "metadata.type",
                            match: {
                                value: type
                            }
                        },
                        {
                            key: "metadata.knowledgeId",
                            match: {
                                value: String(sourceId)
                            }
                        }
                    ]
                }
            }
        );

        await knowledgeSourceModel.deleteOne({ _id: sourceId });

        return res.status(200).json({ msg: "Knowledge Source delete successfully" });

    }


}

module.exports = KnowledgeSourceController;