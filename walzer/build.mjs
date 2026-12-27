// Run "node walzer/build.mjs /path/to/walzer" with the upstream revision below
// checked out and its lockfile installed (npm ci --ignore-scripts).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { cp, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const revision = "45fb9de26cd9ab716c5fda67b9acb0ff6dddb4ea";
const upstream = resolve(process.argv[2] || ".");
if (execFileSync("git", ["rev-parse", "HEAD"], { cwd: upstream, encoding: "utf8" }).trim() !== revision)
  throw new Error("Check out DominikScholz/walzer at " + revision);
const require = createRequire(join(upstream, "package.json"));
const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")));
const dir = fileURLToPath(new URL(".", import.meta.url));
const alias = {
  "./javascript-parser.js": require.resolve("@lezer/javascript"),
  "walzer-parser": require.resolve("@lezer/javascript"),
  "walzer-src": join(upstream, "src"),
  "walzer-web": join(upstream, "web"),
};
const options = { platform: "browser", resolve: { alias } };
const worker = await rolldown({ ...options, input: join(dir, "compiler-worker.mjs") });
const { output: [compiler] } = await worker.generate({ format: "iife", minify: true });
await worker.close();
const bundle = await rolldown({
  ...options,
  transform: { define: { "import.meta.env.BASE_URL": JSON.stringify("../") } },
  input: { spectrum: join(upstream, "src/ui/visualizer.ts"), "waveform.worker": join(upstream, "web/waveform.worker.ts"), "random-tracks": join(dir, "random-tracks.mjs"), player: join(dir, "entry.mjs"), "tail.worker": join(upstream, "src/backends/tail.worker.ts") },
  plugins: [{
    name: "walzer-compiler",
    resolveId: id => id === "virtual:compiler-script" ? "\0compiler" : null,
    load: id => id === "\0compiler" ? "export default " + JSON.stringify(compiler.code) : null,
  }],
});
await bundle.write({ dir: join(dir, "runtime"), format: "esm", minify: true, entryFileNames: "[name].js" });
await bundle.close();
await cp(join(upstream, "public/engine"), join(dir, "engine"), { recursive: true });
execFileSync("patch", ["-s", "-i", join(dir, "transport.patch"), join(dir, "engine/worklet.js")]);
await mkdir(join(dir, "notices"), { recursive: true });
for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.txt", "public/THIRD_PARTY_NOTICES.txt"])
  await cp(join(upstream, name), join(dir, "notices", name.replace("public/", "engine-")));
