import crypto from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppConfig } from './config.js';

export interface ObjectStore {
  ensureBucket(bucket: string): Promise<void>;
  putObject(bucket: string, key: string, body: Buffer | string, contentType: string): Promise<{ sha256: string; key: string }>;
  getObject(bucket: string, key: string): Promise<Buffer>;
  getSignedReadUrl(bucket: string, key: string, expiresInSeconds?: number): Promise<string>;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function createObjectStore(config: AppConfig): ObjectStore {
  const client = new S3Client({
    endpoint: config.s3Endpoint,
    region: config.s3Region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.s3AccessKey,
      secretAccessKey: config.s3SecretKey,
    },
  });

  const publicClient = new S3Client({
    endpoint: config.s3PublicEndpoint,
    region: config.s3Region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.s3AccessKey,
      secretAccessKey: config.s3SecretKey,
    },
  });

  return {
    async ensureBucket(bucket: string) {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
      }
    },

    async putObject(bucket: string, key: string, body: Buffer | string, contentType: string) {
      const buf = typeof body === 'string' ? Buffer.from(body) : body;
      const hash = sha256Hex(buf);
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buf,
          ContentType: contentType,
          Metadata: { sha256: hash },
        })
      );
      return { sha256: hash, key };
    },

    async getObject(bucket: string, key: string): Promise<Buffer> {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const bytes = await res.Body?.transformToByteArray();
      if (!bytes) throw new Error(`Empty object: ${bucket}/${key}`);
      return Buffer.from(bytes);
    },

    async getSignedReadUrl(bucket: string, key: string, expiresInSeconds = 300): Promise<string> {
      return getSignedUrl(
        publicClient,
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { expiresIn: expiresInSeconds }
      );
    },
  };
}
