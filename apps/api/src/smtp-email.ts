import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailMessage, EmailSender } from './email.js';

export interface SmtpEmailConfig {
  host: string;
  port: number;
  from: string;
  user?: string | undefined;
  password?: string | undefined;
  secure?: boolean | undefined;
}

/**
 * SMTP transactional email sender (Mailpit locally, real SMTP provider in prod).
 * Never logs SMTP credentials or email contents containing tokens.
 */
export class SmtpEmailSender implements EmailSender {
  private readonly transporter: Transporter;
  private readonly from: string;

  public constructor(config: SmtpEmailConfig) {
    this.from = config.from;
    const auth =
      config.user !== undefined && config.password !== undefined
        ? { user: config.user, pass: config.password }
        : undefined;
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure ?? config.port === 465,
      ...(auth ? { auth } : {}),
    });
  }

  public async send(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
  }

  public close(): void {
    this.transporter.close();
  }
}
