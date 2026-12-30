import { gunzipSync, gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "./database.types";

/**
 * Private artifact storage, matching supabase/migrations/20261209000001_storage.sql.
 *
 * Object paths are `<organization id>/<analysis id>/<file name>`, which is what
 * the storage policies key on. Callers pass the tail of the path; this module
 * prefixes the tenant and analysis so a caller cannot accidentally write into
 * another organization's folder.
 *
 * Writes use the service role. Reads from a browser go through a signed URL.
 */

type Db = SupabaseClient<Database>;

export type ArtifactBucket = "wiki" | "lessons" | "diagrams" | "exports";

export type ArtifactRow = Database["public"]["Tables"]["artifacts"]["Row"];

export interface UploadArtifactInput {
  organizationId: string;
  analysisId: string;
  bucket: ArtifactBucket;
  /** Path below `<org>/<analysis>/`, e.g. `overview.md`. */
  fileName: string;
  content: Uint8Array | string;
  mimeType: string;
  metadata?: Json;
}

function fail(operation: string, message: string): never {
  throw new Error(`${operation} failed: ${message}`);
}

function objectPath(organizationId: string, analysisId: string, fileName: string): string {
  return `${organizationId}/${analysisId}/${fileName.replace(/^\/+/, "")}`;
}

/**
 * Upload an object and record it. The row is written first so a failed upload
 * leaves nothing behind; a failed row insert removes the object again.
 */
export async function uploadArtifact(
  db: Db,
  input: UploadArtifactInput,
): Promise<ArtifactRow> {
  const raw =
    typeof input.content === "string" ? new TextEncoder().encode(input.content) : input.content;
  // Text artifacts compress well; gzip only when it actually wins (>512 B).
  const textLike =
    typeof input.content === "string" ||
    /^(text\/|application\/(json|markdown|xml|x-mermaid|javascript))/i.test(input.mimeType);
  let body = raw;
  let compressed = false;
  if (textLike && raw.byteLength >= 512) {
    const zipped = gzipSync(raw);
    if (zipped.byteLength < raw.byteLength) {
      body = new Uint8Array(zipped);
      compressed = true;
    }
  }
  const metadata =
    input.metadata === undefined || input.metadata === null
      ? compressed
        ? { encoding: "gzip" }
        : null
      : compressed && typeof input.metadata === "object" && !Array.isArray(input.metadata)
        ? { ...(input.metadata as Record<string, Json>), encoding: "gzip" }
        : input.metadata;
  const path = objectPath(input.organizationId, input.analysisId, input.fileName);

  const { error: uploadError } = await db.storage.from(input.bucket).upload(path, body, {
    contentType: input.mimeType,
    upsert: true,
  });
  if (uploadError) fail("storage upload", uploadError.message);

  const { data, error } = await db
    .from("artifacts")
    .upsert(
      {
        organization_id: input.organizationId,
        analysis_id: input.analysisId,
        bucket: input.bucket,
        path,
        mime_type: input.mimeType,
        size_bytes: body.byteLength,
        metadata,
      },
      { onConflict: "organization_id,bucket,path" },
    )
    .select()
    .single();

  if (error) {
    await db.storage.from(input.bucket).remove([path]);
    fail("artifacts upsert", error.message);
  }

  return data;
}

export async function downloadArtifact(
  db: Db,
  bucket: ArtifactBucket,
  path: string,
): Promise<Uint8Array> {
  const { data, error } = await db.storage.from(bucket).download(path);
  if (error) fail("storage download", error.message);
  const bytes = new Uint8Array(await data.arrayBuffer());
  // Transparent gzip decoding: gzip streams start with 0x1f 0x8b.
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      return new Uint8Array(gunzipSync(bytes));
    } catch {
      return bytes;
    }
  }
  return bytes;
}

/**
 * A short-lived URL for a private object. The caller must already have checked
 * that the path belongs to the requesting organization; the storage policy
 * enforces the same rule for direct reads.
 */
export async function getArtifactSignedUrl(
  db: Db,
  bucket: ArtifactBucket,
  path: string,
  expiresInSeconds = 3600,
): Promise<string> {
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
  if (error) fail("createSignedUrl", error.message);
  return data.signedUrl;
}

export async function deleteArtifact(
  db: Db,
  bucket: ArtifactBucket,
  path: string,
): Promise<void> {
  const { error: storageError } = await db.storage.from(bucket).remove([path]);
  if (storageError) fail("storage remove", storageError.message);

  const { error } = await db
    .from("artifacts")
    .delete()
    .eq("bucket", bucket)
    .eq("path", path);
  if (error) fail("artifacts delete", error.message);
}

/** List an analysis's artifacts. RLS limits this to the caller's organization. */
export async function listArtifacts(
  db: Db,
  analysisId: string,
): Promise<ArtifactRow[]> {
  const { data, error } = await db
    .from("artifacts")
    .select("id, organization_id, analysis_id, bucket, path, mime_type, size_bytes, metadata, created_at")
    .eq("analysis_id", analysisId)
    .order("created_at", { ascending: false });

  if (error) fail("artifacts select", error.message);
  return data ?? [];
}
