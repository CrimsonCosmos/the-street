/**
 * S3-backed upload path for plaza .glb objects - replaces Vercel Blob
 * (app/api/street-objects/upload/route.ts, Turso path). Uses a presigned
 * POST so the file goes browser -> S3 directly instead of being proxied
 * through a Vercel function (avoids paying Vercel compute/duration for a
 * 25MB file transfer, and S3->CloudFront egress is free - see the earlier
 * system-design discussion on why this replaced Cloudflare R2).
 *
 * A presigned POST's Conditions can enforce size, but not file *content* -
 * unlike the Turso/Blob path's magic-byte check (done inline, before the
 * bytes ever left the client's request), here the server never sees the
 * bytes during upload. verifyMagicBytes runs AFTER the upload lands,
 * fetching only the first 4 bytes via a ranged GetObject rather than
 * re-downloading the whole file, and deletes the object if it fails - same
 * security property as before, just checked at a different point in the flow.
 */
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { s3, requiredEnv } from "./awsClients";
import crypto from "crypto";

export const MAX_SIZE_BYTES = 25 * 1024 * 1024;
const GLB_MAGIC = new Uint8Array([0x67, 0x6c, 0x54, 0x46]); // ASCII "glTF"
const PRESIGNED_POST_EXPIRES_SECONDS = 120;

function bucketName(): string {
  return requiredEnv("STREET_OBJECTS_BUCKET_NAME");
}

export async function createPlazaUploadPost(): Promise<{ url: string; fields: Record<string, string>; key: string }> {
  const key = `street-objects/${crypto.randomUUID()}.glb`;
  const { url, fields } = await createPresignedPost(s3(), {
    Bucket: bucketName(),
    Key: key,
    Conditions: [
      ["content-length-range", 1, MAX_SIZE_BYTES],
      { "Content-Type": "model/gltf-binary" },
    ],
    Fields: { "Content-Type": "model/gltf-binary" },
    Expires: PRESIGNED_POST_EXPIRES_SECONDS,
  });
  return { url, fields, key };
}

export async function verifyGlbMagicBytes(key: string): Promise<boolean> {
  try {
    const result = await s3().send(
      new GetObjectCommand({ Bucket: bucketName(), Key: key, Range: "bytes=0-3" })
    );
    const bytes = await result.Body?.transformToByteArray();
    if (!bytes || bytes.length < 4) return false;
    return GLB_MAGIC.every((b, i) => bytes[i] === b);
  } catch {
    return false;
  }
}

export async function deletePlazaObject(key: string): Promise<void> {
  await s3()
    .send(new DeleteObjectCommand({ Bucket: bucketName(), Key: key }))
    .catch((err) => console.error("Failed to delete plaza object from S3:", key, err));
}

export function objectUrlForKey(key: string): string {
  return `https://${requiredEnv("STREET_OBJECTS_CDN_DOMAIN")}/${key}`;
}
