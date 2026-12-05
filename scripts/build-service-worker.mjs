import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const hash = createHash("sha256");
async function includeDirectory(directory) {
  const entries = (await readdir(directory, { withFileTypes: true }))
    .sort((left, right) => left.name.localeCompare(right.name, "en"));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (path === join("public", "service-worker.js")) continue;
    if (entry.isDirectory()) await includeDirectory(path);
    else if (entry.isFile()) hash.update(path).update("\0").update(await readFile(path)).update("\0");
  }
}

await includeDirectory("src");
await includeDirectory("public");
for (const path of ["next.config.ts", "package-lock.json"]) {
  hash.update(path).update("\0").update(await readFile(path)).update("\0");
}
const release = hash.digest("hex");
const template = await readFile("src/service-worker.js", "utf8");
await writeFile("public/service-worker.js", `${template}\n// Application release: ${release}\n`);
