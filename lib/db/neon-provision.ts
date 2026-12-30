import { Pool } from "pg";
import { applyNeonSchema } from "./schema.ts";

// One-click provisioning: when the deployment holds a Neon API key, a user can
// get their own database without visiting the Neon console. A schema-only
// branch of the app's Neon project is created per user (no data copied from
// the parent), then the app's schema is applied to it.

const API = "https://console.neon.tech/api/v2";

export function provisionConfigured(): boolean {
  return Boolean(process.env.NEON_API_KEY?.trim() && process.env.NEON_PROJECT_ID?.trim());
}

type Branch = { id: string; primary?: boolean; default?: boolean; name?: string };

async function neonApi<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.NEON_API_KEY?.trim();
  if (!key) throw new Error("NEON_API_KEY is not configured");
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `Neon API returned ${response.status}`);
  }
  return (await response.json()) as T;
}

async function wipeBranch(url: string): Promise<void> {
  // A plain branch copies the parent's data. Truncate every table so the user
  // starts from an empty schema instead of inheriting other tenants' rows.
  const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
  try {
    const result = await pool.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' and tablename <> 'neon_migrations'",
    );
    const tables = result.rows.map((row) => '"' + row.tablename + '"');
    if (tables.length > 0) await pool.query(`truncate table ${tables.join(", ")} cascade`);
  } finally {
    await pool.end();
  }
}

export async function createUserBranch(userId: string): Promise<{ url: string; branchId: string; tables: number }> {
  const projectId = process.env.NEON_PROJECT_ID?.trim();
  if (!projectId) throw new Error("NEON_PROJECT_ID is not configured");
  const listed = await neonApi<{ branches: Branch[] }>(`/projects/${projectId}/branches`);
  const parent = listed.branches.find((branch) => branch.primary || branch.default) ?? listed.branches[0];
  if (!parent) throw new Error("the Neon project has no branch to branch from");

  const name = `user-${userId.slice(0, 16)}-${Date.now().toString(36)}`;
  const created = await neonApi<{ branch: { id: string } }>(`/projects/${projectId}/branches`, {
    method: "POST",
    body: JSON.stringify({
      endpoints: [{ type: "read_write" }],
      branch: { name, parent_id: parent.id },
    }),
  });

  const connection = await neonApi<{ uri: string }>(
    `/projects/${projectId}/connection_uri?branch_id=${encodeURIComponent(created.branch.id)}&database_name=neondb&role_name=neondb_owner&pooled=false`,
  );

  // The compute may take a few seconds to accept connections.
  let lastFailure = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await wipeBranch(connection.uri);
      const schema = await applyNeonSchema(connection.uri);
      if (!schema.failed) return { url: connection.uri, branchId: created.branch.id, tables: schema.tables };
      lastFailure = schema.failed;
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`provisioning failed: ${lastFailure}`);
}

