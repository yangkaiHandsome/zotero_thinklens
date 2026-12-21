import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const addonSrcDir = path.join(rootDir, "addon");
const buildDir = path.join(rootDir, "build", "addon");
const distDir = path.join(rootDir, "dist");

const args = new Set(process.argv.slice(2));
const isDev = args.has("--dev");
const makeXpi = args.has("--xpi") || !isDev;
if (isDev && makeXpi) throw new Error("Development builds cannot be packaged");

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const version = pkg.version;

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) throw new Error("Unexpected symlink: " + srcPath);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function main() {
  fs.rmSync(buildDir, { recursive: true, force: true });
  copyDirRecursive(addonSrcDir, buildDir);

  // Validate the source manifest before generating any release assets.
  const manifestPath = path.join(buildDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.version !== version || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("Expected matching stable x.y.z versions in package.json and addon/manifest.json");
  }
  fs.copyFileSync(path.join(rootDir, "LICENSE"), path.join(buildDir, "LICENSE"));
  fs.copyFileSync(path.join(rootDir, "PRIVACY.md"), path.join(buildDir, "PRIVACY.md"));
  const notices = [];
  for (const [name, meta] of Object.entries(JSON.parse(fs.readFileSync(path.join(rootDir, "package-lock.json"), "utf8")).packages)) {
    if (!name || meta.dev || meta.optional) continue;
    const dir = path.join(rootDir, name);
    const license = fs.readdirSync(dir).find(file => /^license(\.(md|txt))?$/i.test(file));
    if (!license) throw new Error("Missing license for " + name);
    notices.push(name.replace(/^node_modules\//, "") + " " + meta.version + "\n" +
      fs.readFileSync(path.join(dir, license), "utf8").trim());
  }
  fs.writeFileSync(path.join(buildDir, "THIRD_PARTY_NOTICES.txt"), notices.join("\n\n") + "\n");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const outScriptPath = path.join(buildDir, "content", "scripts", "thinklens.js");
  fs.mkdirSync(path.dirname(outScriptPath), { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(rootDir, "src", "index.ts")],
    outfile: outScriptPath,
    bundle: true,
    format: "iife",
    target: ["firefox115"],
    platform: "browser",
    sourcemap: isDev ? "inline" : false,
    minify: !isDev,
    legalComments: "eof",
    define: {
      __THINKLENS_PLUGIN_VERSION__: JSON.stringify(version),
      __THINKLENS_ADDON_ID__: JSON.stringify(pkg.config.addonID),
    },
  });

  console.log(`[build] Bundled addon -> ${buildDir}`);

  if (makeXpi) {
    fs.mkdirSync(distDir, { recursive: true });
    const xpiName = `zotero-thinklens-${version}.xpi`;
    const xpiPath = path.join(distDir, xpiName);
    const latestPath = path.join(distDir, "zotero-thinklens.xpi");
    fs.rmSync(xpiPath, { force: true });
    fs.rmSync(latestPath, { force: true });

    execFileSync("zip", ["-X", "-r", "-q", xpiPath, "."], { cwd: buildDir });
    fs.copyFileSync(xpiPath, latestPath);

    const sha256 = crypto
      .createHash("sha256")
      .update(fs.readFileSync(xpiPath))
      .digest("hex");

    console.log(`[build] Packaged XPI -> ${xpiPath}`);
    console.log(`[build] SHA-256 -> sha256:${sha256}`);

    const updateLink = pkg.repository.url.replace(/\.git$/, "") +
      `/releases/download/v${version}/${xpiName}`;
    const updateJson = {
      addons: {
        [pkg.config.addonID]: {
          updates: [
            {
              version,
              update_link: updateLink,
              update_hash: `sha256:${sha256}`,
              applications: {
                zotero: {
                  strict_min_version: manifest.applications.zotero.strict_min_version,
                  strict_max_version: manifest.applications.zotero.strict_max_version,
                },
              },
            },
          ],
        },
      },
    };
    const updatePath = path.join(distDir, "update.json");
    fs.writeFileSync(updatePath, JSON.stringify(updateJson, null, 2) + "\n", "utf8");
    console.log(`[build] Wrote update.json -> ${updatePath}`);
  }
}

main().catch((err) => {
  console.error("[build] Failed:", err);
  process.exit(1);
});
