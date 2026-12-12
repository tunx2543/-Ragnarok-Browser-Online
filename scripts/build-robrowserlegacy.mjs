import { spawn } from "node:child_process";
import { mkdir, rm, cp, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".build", "robrowserlegacy");
const output = path.join(root, "dist", "robrowser");
const commit = "cc55f447eaca5f27c78e07778b3a02bb79801ec3";
const repository = "https://github.com/MrAntares/roBrowserLegacy.git";

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

await rm(work, { recursive: true, force: true });
await mkdir(path.dirname(work), { recursive: true });
console.log(`Cloning roBrowserLegacy at pinned commit ${commit}`);
await run("git", ["clone", "--filter=blob:none", repository, work], root);
await run("git", ["checkout", "--detach", commit], work);
// The optional ESRGAN plugin is unrelated to browser-client compilation and its GitHub
// dependency currently trips npm's Arborist resolver in clean CI installs. Remove only
// that optional dependency from this disposable checkout; upstream source files stay pinned.
const upstreamPackagePath = path.join(work, "package.json");
const upstreamPackage = JSON.parse(await readFile(upstreamPackagePath, "utf8"));
delete upstreamPackage.optionalDependencies;
await writeFile(upstreamPackagePath, JSON.stringify(upstreamPackage, null, 2) + "\n");
await run("npm", ["install", "--legacy-peer-deps", "--no-audit", "--no-fund"], work);
await run("npm", ["run", "build", "--", "-O", "-T", "-H", "--PWA"], work);

const built = path.join(work, "dist", "Web");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(built, output, { recursive: true });
await writeFile(path.join(output, "Config.local.js"), `/* Runtime-safe starter config. No credentials are embedded. */
window.ROConfigLocal = {
  servers: [],
  remoteClient: window.location.origin + "/"
};
`);
console.log("roBrowserLegacy client copied to dist/robrowser");
console.log("Note: a Remote Client endpoint and real rAthena WebSocket proxy are still required for online gameplay.");
