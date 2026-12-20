import { describe, expect, it } from 'vitest';
import { S3ArtifactStorage } from './s3-storage.js';
import { SmtpEmailSender } from './smtp-email.js';

const S3_ENDPOINT = process.env['TEST_S3_ENDPOINT'];
const SMTP_HOST = process.env['TEST_SMTP_HOST'];
const MAILPIT_API = process.env['TEST_MAILPIT_API'];

const describeS3 = S3_ENDPOINT ? describe : describe.skip;
const describeSmtp = SMTP_HOST && MAILPIT_API ? describe : describe.skip;

describeS3('S3ArtifactStorage (live MinIO)', () => {
  it('uploads, downloads, presigns, and deletes objects by prefix', async () => {
    const storage = new S3ArtifactStorage({
      endpoint: S3_ENDPOINT ?? '',
      region: 'us-east-1',
      bucket: 'pn-artifacts-test',
      accessKeyId: process.env['TEST_S3_ACCESS_KEY'] ?? '',
      secretAccessKey: process.env['TEST_S3_SECRET_KEY'] ?? '',
      forcePathStyle: true,
    });
    try {
      await storage.ensureBucketExists();
      const key = `orgs/test-org/runs/${String(Date.now())}/shot.png`;
      const payload = Buffer.from('synthetic-png-bytes');
      await storage.putObject(key, payload, 'image/png');

      const downloaded = await storage.getObject(key);
      expect(downloaded?.toString('utf8')).toBe('synthetic-png-bytes');

      const signedUrl = await storage.createSignedDownloadUrl(key, 60);
      const res = await fetch(signedUrl);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('synthetic-png-bytes');

      const deleted = await storage.deleteByPrefix(`orgs/test-org/runs/`);
      expect(deleted).toBeGreaterThanOrEqual(1);
      expect(await storage.getObject(key)).toBeNull();
    } finally {
      storage.close();
    }
  });
});

describeSmtp('SmtpEmailSender (live Mailpit)', () => {
  it('delivers email via SMTP and verifies receipt via Mailpit API', async () => {
    const sender = new SmtpEmailSender({
      host: SMTP_HOST ?? '',
      port: Number(process.env['TEST_SMTP_PORT'] ?? 1025),
      from: 'noreply@product-name.test',
    });
    const subject = `Phase4B smoke ${String(Date.now())}`;
    try {
      await sender.send({
        to: 'engineer@example.test',
        subject,
        text: 'Hello from live SMTP integration test.',
      });
    } finally {
      sender.close();
    }

    const res = await fetch(`${MAILPIT_API ?? ''}/api/v1/messages`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { messages?: Array<{ Subject?: string }> };
    expect(data.messages?.some((m) => m.Subject === subject)).toBe(true);
  });
});
