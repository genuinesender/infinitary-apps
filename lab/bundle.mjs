// bundle.mjs SOURCE OUT LAB: this version's own stand-ins as one file.
import { copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const [folder, out, lab] = process.argv.slice(2);
const req = createRequire(path.join(folder, "package.json"));
let esbuild;
try { esbuild = req("esbuild"); } catch { esbuild = createRequire(req.resolve("vite"))("esbuild"); }
copyFileSync(path.join(lab, "stand-in.ts"), path.join(folder, "tests/e2e/lab-stand-in.ts"));
const stub = path.join(lab, "stub.cjs");
await esbuild.build({
  entryPoints: [path.join(folder, "tests/e2e/lab-stand-in.ts")], bundle: true, platform: "node", format: "esm", outfile: out,
  tsconfig: path.join(folder, "tsconfig.json"), logLevel: "error",
  alias: { "@shared": path.join(folder, "src/shared"), "@core": path.join(folder, "src/core"), electron: stub, "better-sqlite3": stub, koffi: stub },
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
});
