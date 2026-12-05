import { createHash } from "node:crypto";
import { z } from "zod";

export const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);
export const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const deploymentId = z.string().regex(/^dpl_[A-Za-z0-9]{1,80}$/);
export const origin = z.string().regex(/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/);
export const verification = z.strictObject({
  schemaVersion: z.literal(2), deploymentId, targetDigest: hex, authOrigin: origin,
  migrations: z.array(z.strictObject({ hash: hex, createdAt: z.number().int().positive() })).max(512),
});

export function connectionIdentity(connectionString, pooled) {
  const url = new URL(connectionString);
  const [endpoint, ...suffix] = url.hostname.split(".");
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hash ||
    !/^ep-[a-z0-9-]+$/.test(endpoint) || endpoint.endsWith("-pooler") !== pooled ||
    !/^(?:[a-z0-9-]+\.)+neon\.tech$/.test(suffix.join(".")) ||
    (url.port && url.port !== "5432") || !url.password || url.search !== "?sslmode=require") {
    throw new Error("unsupported connection");
  }
  return { host: url.hostname, port: 5432, database: identifier.parse(url.pathname.slice(1)),
    role: identifier.parse(url.username) };
}

export function targetDigest({ host, port, database, role }) {
  return createHash("sha256").update(JSON.stringify([host, port, database, role])).digest("hex");
}
