const nodemailer = require("nodemailer");
const { z } = require("zod");

const OTP_VALIDITY_MINUTES = 5;
const emailAddress = z.string().trim().max(254).email();

async function sendOtpEmail(email, otp) {
    const recipient = emailAddress.safeParse(email);

    if (!recipient.success) throw new Error("A valid recipient email is required");

    if ((typeof otp !== "string" && typeof otp !== "number") || !/^\d{6}$/.test(otp)) {
        throw new Error("A six-digit OTP is required");
    }

    const user = process.env.APP_EMAIL?.trim();
    const pass = process.env.APP_PASS?.replace(/\s/g, "");
    
    if (!user || !pass) throw new Error("Missing APP_EMAIL or APP_PASS");

    const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user, pass }
    });

    const expiry = `This code expires in ${OTP_VALIDITY_MINUTES} minutes. Do not share it with anyone.`;
    
    return transporter.sendMail({
        from: { name: "Echo", address: user },
        to: { address: recipient.data },
        subject: "Your Echo password reset code",
        text: `Your Echo password reset code is ${otp}.\n\n${expiry}`,
        html: `
            <div style="max-width:460px;margin:24px auto;padding:28px;font:16px/1.5 Arial,sans-serif;color:#16233f;border:1px solid #e1e7f5;border-radius:16px">
                <h1 style="font-size:22px;margin:0">Reset your Echo password</h1>
                <p>Enter this verification code to reset your password.</p>
                <p style="padding:16px;text-align:center;background:#eef2ff;color:#304bd6;border-radius:10px;font:bold 30px monospace;letter-spacing:6px">${otp}</p>
                <p>${expiry}</p>
            </div>`
    });
}

module.exports = { sendOtpEmail, OTP_VALIDITY_MINUTES };
