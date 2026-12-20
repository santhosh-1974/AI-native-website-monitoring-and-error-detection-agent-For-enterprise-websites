import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { assertSafeStorageKey, type ArtifactStorage } from './storage.js';

export interface S3ArtifactStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/**
 * Private S3-compatible artifact storage (MinIO locally, S3/R2/etc in prod).
 * Always issues short-lived presigned URLs; bucket must stay private.
 */
export class S3ArtifactStorage implements ArtifactStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  public constructor(config: S3ArtifactStorageConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  public async ensureBucketExists(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
  }

  public async putObject(key: string, data: Buffer, contentType: string): Promise<void> {
    const safeKey = assertSafeStorageKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: data,
        ContentType: contentType,
      }),
    );
  }

  public async getObject(key: string): Promise<Buffer | null> {
    const safeKey = assertSafeStorageKey(key);
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: safeKey }),
      );
      if (!response.Body) {
        return null;
      }
      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'name' in err &&
        ((err as { name?: unknown }).name === 'NoSuchKey' ||
          (err as { name?: unknown }).name === 'NotFound')
      ) {
        return null;
      }
      throw err;
    }
  }

  public async deleteObject(key: string): Promise<void> {
    const safeKey = assertSafeStorageKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: safeKey }));
  }

  public async deleteByPrefix(prefix: string): Promise<number> {
    const safePrefix = assertSafeStorageKey(prefix);
    let deleted = 0;
    let continuationToken: string | undefined;

    do {
      const list = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: safePrefix,
          ContinuationToken: continuationToken,
        }),
      );
      const keys = (list.Contents ?? [])
        .map((obj) => obj.Key)
        .filter((k): k is string => typeof k === 'string' && k.length > 0);
      if (keys.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })) },
          }),
        );
        deleted += keys.length;
      }
      continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);

    return deleted;
  }

  public async createSignedDownloadUrl(key: string, ttlSeconds: number): Promise<string> {
    const safeKey = assertSafeStorageKey(key);
    const boundedTtl = Math.min(Math.max(1, ttlSeconds), 300);
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: safeKey }), {
      expiresIn: boundedTtl,
    });
  }

  public close(): void {
    this.client.destroy();
  }
}
