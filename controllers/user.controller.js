const propertyModel = require("../models/property.model");
const userModel = require("../models/user.model");
const ApiError = require("../utils/ApiError");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const saveImage = require("../utils/managedImage");
const ownedProperty = require("../utils/ownedProperty");
const crypto = require("crypto");
const Qdrantclient = require("../db/qdrant");
const { ensureCrawlIndexes } = require("../service/crawlIndex");
const { authenticateAdmin } = require("../middlewares/auth.middleware");
const { recoveryEmail, sendCode, verifyCode, consumeResetKey } = require("../service/passwordRecovery");

const emailCollation = { locale: "en", strength: 2 };

class UserController {
    static async createUser(req, res) {
        const { name, phone, password, confirm_password } = req.body;
        const parsedEmail = recoveryEmail.safeParse(req.body.email);
        if (!parsedEmail.success) throw new ApiError(400, "Enter a valid email address.");
        const email = parsedEmail.data;

        if (!name || !phone || !password || !confirm_password) {
            throw new ApiError(400, "All fields are required");
        }

        if (password !== confirm_password) {
            throw new ApiError(400, "Password and confirm password do not match");
        }

        const existingUser = await userModel.findOne({ email }).collation(emailCollation);
        if (existingUser) {
            throw new ApiError(400, "User with this email already exists");
        }

        // Hashing password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);


        // Create Qdrant(vector) Collection;
        const collectionName = `${name}_${crypto.randomUUID()}`;

        await Qdrantclient.createCollection(collectionName, {
            vectors: {
                size: 384,
                distance: "Cosine"
            }
        })

        await ensureCrawlIndexes(Qdrantclient, collectionName);

        const user = await userModel.create({
            name, phone, password: hashedPassword,
            vector_collection_name: collectionName,
            email
        });

        if (!user) throw new ApiError(500, "User creation failed");

        return res.status(201).json({
            msg: "User created successfully",
            data: {
                _id: user._id, name: user.name,
                phone: user.phone, email: user.email
            }
        });
    }

    static async updateUser(req, res) {
        const { name, profile_img, removeImg, phoneNumber } = req.body;
        console.log(phoneNumber)
        const data = req.data; // from auth middleware;

        const userData = await userModel.findById(data.id);
        if (!userData)
            throw new ApiError(404, "User not found");

        if (typeof name !== "string" || !name.trim())
            throw new ApiError(400, "Name is required");

        const fileName = await saveImage({
            previous: userData.profile_img, 
            image: profile_img, remove: removeImg === true,
            prefix: "DP", maxBytes: 800 * 1024
        }, async filename => {
            const changes = { name, phone: phoneNumber };
            if (filename !== undefined) changes.profile_img = filename;

            const updated = await userModel.updateOne({ _id: data.id }, { $set: changes });
            if (!updated.matchedCount) throw new ApiError(404, "User not found");
        });

        return res.status(200).json({
            msg: "User updated successfully",
            data: {
                name: name,
                profile_img: fileName,
                phone: phoneNumber
            }
        });

    }

    static async getUser(req, res) {
        if (req.params.id && req.params.id !== req.data.id) throw new ApiError(404, "User not found");
        const data = req.data; // from auth middleware;

        const user = await userModel.findById(data.id).select("-password");
        if (!user) {
            throw new ApiError(404, "User not found");
        }

        return res.status(200).json({
            msg: "User fetched successfully",
            data: user
        });
    }

    static async login(req, res) {
        const { email, password } = req.body;

        if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
            throw new ApiError(400, "Email and password are required");
        }

        const user = await userModel.findOne({ email: email.trim() }).collation(emailCollation);
        if (!user) {
            throw new ApiError(404, "Invalid email or password");
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            throw new ApiError(400, "Invalid email or password");
        }

        // Get Properties count;
        const propertiesCount = await propertyModel.countDocuments({ is_del: false, user_id: user._id })

        const token = jwt.sign({ id: user._id, sessionVersion: user.sessionVersion }, process.env.JWT_SECRET);

        return res.status(200).json({
            msg: "Login successful",
            data: { token, properties_count: propertiesCount }
        });
    }

    static async changePassword(req, res) {
        const { current_password, new_password } = req.body;
        const data = req.data; // from auth middleware;

        if (typeof current_password !== "string" || !current_password || typeof new_password !== "string" || !new_password.trim()) {
            throw new ApiError(400, "Current and new passwords are required");
        }
        const userData = await userModel.findOne({ _id: data.id });

        if (!userData) {
            throw new ApiError(404, "User not found");
        }

        const isMatch = await bcrypt.compare(current_password, userData.password);
        if (!isMatch) {
            throw new ApiError(400, "Current password is incorrect");
        }

        // Hashing new password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(new_password, salt);


        const updateUser = await userModel.updateOne({ _id: data.id, password: userData.password }, {
            $set: {
                password: hashedPassword
            }
        })

        if (updateUser.modifiedCount === 0) {
            throw new ApiError(500, "Password change failed");
        }

        return res.status(200).json({
            msg: "Password changed successfully"
        });
    }

    static async checkToken(req, res) {
        try {
            const { token } = req.body;

            if (!token) {
                return res.status(401).json({
                    valid: false,
                    message: "Token required"
                });
            }

            const decoded = await authenticateAdmin(token);

            // Get Properties count;
            const propertiesCount = await propertyModel.countDocuments({
                is_del: false, user_id: decoded.id
            })

            return res.status(200).json({
                valid: true,
                user: decoded,
                property_count: propertiesCount || 0
            });

        } catch (error) {
            return res.status(401).json({
                valid: false,
                message: "Invalid or expired token"
            });
        }
    }

    static async switchProperty(req, res) {
        const { propertyId } = req.body;
        const data = req.data;

        if (!propertyId) {
            throw new ApiError(400, "property id required");
        }

        await ownedProperty(propertyId, data.id);
        await userModel.updateOne({ _id: data.id }, {
            $set: {
                selected_property: propertyId
            }
        })


        return res.status(200).json({ msg: 'Switch successfully' })

    }

    static async forgotEmail(req, res) {
        const input = recoveryEmail.safeParse(req.body?.email);
        if (!input.success)
            return res.status(400).json({ err: "Enter a valid email address." });

        try {
            const accounts = await userModel.find({ email: input.data })
                .collation(emailCollation)
                .select("email sessionVersion")
                .limit(2);

            if (accounts.length !== 1) {
                return res.status(404).json({ err: "No matching account found. Check your email and sign-in role." });
            }

            await sendCode("admin", input.data, accounts[0]);
            return res.status(200).json({ msg: "Verification code sent to your email." });
        } catch (err) {
            console.error("Password reset request failed", err.code || err.name);
            return res.status(503).json({ err: "Unable to send the code. Please try again." });
        }
    }

    static async verifyOtp(req, res) {
        try {
            const key = await verifyCode("admin", req.body);

            res.set("Cache-Control", "no-store");
            return res.status(200).json({
                verified: true, key,
                msg: "OTP verified successfully"
            });
        } catch (err) {
            if (err instanceof ApiError)
                return res.status(err.status).json({ verified: false, err: err.message });

            console.error("OTP verification failed", err.code || err.name);

            return res.status(503).json({
                verified: false,
                err: "Unable to verify the code. Please try again."
            });
        }
    }

    static async setNewPassword(req, res) {
        const email = recoveryEmail.safeParse(req.body?.email);
        const { key, new_password } = req.body || {};

        const expired = { err: "Your reset session is invalid or expired. Request a new code." };

        if (!email.success || typeof key !== "string" || !key) return res.status(400).json(expired);

        if (typeof new_password !== "string" || new_password.trim().length < 6 || bcrypt.truncates(new_password)) {
            return res.status(400).json({ err: "Use at least 6 characters and at most 72 bytes." });
        }

        try {
            const grant = await consumeResetKey("admin", email.data, key);
            if (!grant) return res.status(410).json(expired);

            const password = await bcrypt.hash(new_password, 10);
            const updated = await userModel.updateOne({
                _id: grant.id, email: email.data,
                sessionVersion: grant.version === 0 ? { $in: [0, null] } : grant.version
            }, {
                $set: { password }, 
                $inc: { sessionVersion: 1 }
            }, { collation: emailCollation });

            if (!updated.modifiedCount) return res.status(410).json(expired);

            return res.status(200).json({ msg: "Password changed successfully" });
        } catch (err) {
            console.error("Password reset failed", err.code || err.name);
            return res.status(503).json({ err: "Unable to change your password. Request a new code and try again." });
        }
    }
}


module.exports = UserController;
