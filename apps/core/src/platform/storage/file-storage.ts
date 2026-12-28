import type { Readable } from 'node:stream';

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { OnApplicationShutdown } from '@nestjs/common';

import type { StorageConfig } from '../config/config.js';

const uploadSeconds = 10 * 60;
const downloadSeconds = 5 * 60;
const neutralType = 'application/octet-stream';

export interface SignedUpload {
  url: string;
  fields: Record<string, string>;
  expiresAt: Date;
}

/**
 * Files in Amazon S3, or anything that speaks its protocol. They travel directly between the browser and the
 * storage. Uploads arrive in one bucket and only scanned files are copied to the other, which is the only one
 * that downloads come from.
 */
export class FileStorage implements OnApplicationShutdown {
  readonly #client: S3Client;
  /** Signs addresses that browsers use, which can differ from ours. It makes no requests itself. */
  readonly #signer: S3Client;

  constructor(private readonly config: StorageConfig) {
    const { STORAGE_ACCESS_KEY_ID: accessKeyId, STORAGE_SECRET_ACCESS_KEY: secretAccessKey } = config;
    const connect = (endpoint: string | undefined): S3Client => {
      const options: S3ClientConfig = {
        region: config.STORAGE_REGION,
        requestHandler: { connectionTimeout: 3_000, socketTimeout: 30_000 },
      };
      // Without an address this is Amazon S3, and without keys the server's own role is used.
      if (endpoint) Object.assign(options, { endpoint, forcePathStyle: true });
      if (accessKeyId && secretAccessKey) options.credentials = { accessKeyId, secretAccessKey };
      return new S3Client(options);
    };
    this.#client = connect(config.STORAGE_URL);
    this.#signer = connect(config.STORAGE_PUBLIC_URL ?? config.STORAGE_URL);
  }

  /** The storage itself refuses another size, another key, or a late upload. */
  async signUpload(key: string, sizeBytes: number): Promise<SignedUpload> {
    const { url, fields } = await createPresignedPost(this.#signer, {
      Bucket: this.config.STORAGE_UPLOADS_BUCKET,
      Key: key,
      Expires: uploadSeconds,
      Fields: { 'Content-Type': neutralType },
      Conditions: [
        ['content-length-range', sizeBytes, sizeBytes],
        ['eq', '$Content-Type', neutralType],
      ],
    });
    return { url, fields, expiresAt: inSeconds(uploadSeconds) };
  }

  /** Always saved to disk under this name, never shown: a browser must not run a page someone uploaded. */
  async signDownload(key: string, fileName: string): Promise<{ url: string; expiresAt: Date }> {
    const command = new GetObjectCommand({
      Bucket: this.config.STORAGE_FILES_BUCKET,
      Key: key,
      ResponseContentDisposition: attachmentNamed(fileName),
      ResponseContentType: neutralType,
    });
    const url = await getSignedUrl(this.#signer, command, { expiresIn: downloadSeconds });
    return { url, expiresAt: inSeconds(downloadSeconds) };
  }

  /** The ETag names these exact bytes. Null if nothing was uploaded. */
  async findUpload(key: string): Promise<{ etag: string } | null> {
    try {
      const { ETag } = await this.#client.send(
        new HeadObjectCommand({ Bucket: this.config.STORAGE_UPLOADS_BUCKET, Key: key }),
      );
      if (!ETag) throw new Error('The storage returned no ETag');
      return { etag: ETag };
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null;
      throw error;
    }
  }

  /** Fails if the upload was replaced since. */
  async readUpload(key: string, etag: string): Promise<Readable> {
    const { Body } = await this.#client.send(
      new GetObjectCommand({ Bucket: this.config.STORAGE_UPLOADS_BUCKET, Key: key, IfMatch: etag }),
    );
    return Body as Readable;
  }

  /** A file that passed the scan. */
  async read(key: string): Promise<Uint8Array> {
    const { Body } = await this.#client.send(
      new GetObjectCommand({ Bucket: this.config.STORAGE_FILES_BUCKET, Key: key }),
    );
    if (!Body) throw new Error('The storage returned no content');
    return await Body.transformToByteArray();
  }

  /** Publishes an upload. Fails if it was replaced since, so what was scanned is what people get. */
  async acceptUpload(key: string, etag: string): Promise<void> {
    await this.#client.send(
      new CopyObjectCommand({
        Bucket: this.config.STORAGE_FILES_BUCKET,
        Key: key,
        CopySource: `${this.config.STORAGE_UPLOADS_BUCKET}/${key}`,
        CopySourceIfMatch: etag,
      }),
    );
  }

  async deleteUpload(key: string): Promise<void> {
    await this.#client.send(
      new DeleteObjectCommand({ Bucket: this.config.STORAGE_UPLOADS_BUCKET, Key: key }),
    );
  }

  /** From both buckets. Deleting what is not there succeeds. */
  async delete(key: string): Promise<void> {
    await this.deleteUpload(key);
    await this.#client.send(new DeleteObjectCommand({ Bucket: this.config.STORAGE_FILES_BUCKET, Key: key }));
  }

  onApplicationShutdown(): void {
    this.#client.destroy();
    this.#signer.destroy();
  }
}

const inSeconds = (seconds: number): Date => new Date(Date.now() + seconds * 1000);

/** The plain name is for old clients. RFC 6266 lets the encoded one hold any character. */
export function attachmentNamed(fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
