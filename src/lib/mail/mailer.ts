import nodemailer from "nodemailer";

export interface MailPayload {
  to: string;
  subject: string;
  text: string;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export async function sendMail(payload: MailPayload): Promise<void> {
  const host = requireEnv("SMTP_HOST");
  const port = Number(requireEnv("SMTP_PORT"));
  const user = requireEnv("SMTP_USER");
  const pass = requireEnv("SMTP_PASS");
  const from = requireEnv("EMAIL_FROM");

  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("SMTP_PORT must be a positive integer.");
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
  });
}

export async function sendPasswordResetCodeEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendMail({
    to,
    subject: "StillTrue password reset code",
    text: [
      "You requested a password reset for your StillTrue account.",
      "",
      `Your single-use reset code is: ${code}`,
      "",
      "This code expires in 15 minutes and can be tried at most 5 times.",
      "If you did not request this reset, you can ignore this email.",
    ].join("\n"),
  });
}
