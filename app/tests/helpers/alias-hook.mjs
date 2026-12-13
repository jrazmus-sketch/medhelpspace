/**
 * Lets `node --test` load the app's own TypeScript modules directly.
 *
 * Node 24 strips types natively, but it does not know about two things the
 * bundler handles for us:
 *   - the `@/*` path alias from tsconfig.json (`@/lib/br-date` → `src/lib/br-date`)
 *   - extensionless specifiers (`./derive` → `./derive.ts`)
 *
 * This resolve hook fills both gaps, so the tests import the REAL modules —
 * never a copy that can drift from what ships. No dependency; `registerHooks`
 * is built into node:module.
 *
 * Deliberately narrow: it only rewrites `@/…` specifiers and relative
 * specifiers coming from our own files. Anything inside node_modules is left to
 * Node's own resolver.
 */
import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(HERE, "..", "..", "src");

const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", "/index.ts", "/index.tsx"];

function firstExistingFile(base) {
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? "";
    const fromOurCode = !parent.includes("node_modules");

    // `import "server-only"` only marks a module as server code for the bundler (Next ships the real marker); under plain
    // Node the package does not exist. It is an empty module here, so a server-only module can be loaded by a test
    // (its database and storage seams are then mocked with mock.module).
    if (specifier === "server-only" && fromOurCode) {
      return { url: "data:text/javascript,", shortCircuit: true };
    }

    let base = null;
    if (specifier.startsWith("@/")) {
      base = path.join(SRC_DIR, specifier.slice(2));
    } else if (fromOurCode && specifier.startsWith(".") && parent.startsWith("file:")) {
      base = path.resolve(path.dirname(fileURLToPath(parent)), specifier);
    }

    if (base) {
      const resolved = firstExistingFile(base);
      if (resolved) {
        return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
    }
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      // Next ships CommonJS files (`next/cache.js`) and no "exports" map, so the bare `next/cache` does not resolve
      // under plain Node ESM. Tests that run a server action mock it (`mock.module`) and need the real file.
      if (fromOurCode && specifier.startsWith("next/") && err?.code === "ERR_MODULE_NOT_FOUND") {
        return nextResolve(`${specifier}.js`, context);
      }
      throw err;
    }
  },
});
