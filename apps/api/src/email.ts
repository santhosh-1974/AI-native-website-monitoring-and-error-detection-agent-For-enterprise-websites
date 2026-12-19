export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/**
 * In-memory email sink for automated tests and local fallback when SMTP is not active.
 * Never logs raw tokens in production.
 */
export class MemoryEmailSender implements EmailSender {
  public readonly sent: EmailMessage[] = [];

  public async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  public clear(): void {
    this.sent.length = 0;
  }
}
