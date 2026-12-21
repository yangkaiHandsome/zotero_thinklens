import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const { version } = pkg;
const id = "thinklens@thinklens.cn";
const repo = "https://github.com/yangkaiHandsome/zotero_thinklens";
const file = `zotero-thinklens-${version}.xpi`;
const archive = "dist/" + file;
const bytes = readFileSync(archive);
assert(bytes.equals(readFileSync("dist/zotero-thinklens.xpi")), "XPI copies differ");
assert.equal(pkg.config.addonID, id);
assert.equal(pkg.config.releaseUrl, repo + "/releases/latest/download/zotero-thinklens.xpi");
execFileSync("unzip", ["-tq", archive]);
const entries = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).split("\n");
const read = name => execFileSync("unzip", ["-p", archive, name], {
  encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
const manifest = JSON.parse(read("manifest.json"));
assert.deepEqual(manifest, JSON.parse(readFileSync("addon/manifest.json", "utf8")));
assert.equal(manifest.version, version);
assert.equal(manifest.manifest_version, 2);
const zotero = manifest.applications.zotero;
assert.equal(zotero.id, id);
assert.equal(zotero.update_url, repo + "/releases/latest/download/update.json");
for (const name of ["bootstrap.js", "LICENSE", "PRIVACY.md", ...Object.values(manifest.icons)]) {
  assert(entries.includes(name), "Missing XPI file " + name);
}
for (const name of entries) {
  assert.doesNotMatch(name, /(^|\/)\.|\.(map|pem|key|p12|log|pdf|sqlite|zip|xpi)$/i);
}
assert.match(read("prefs.js"), /pref\("extensions\.thinklens\.serverUrl", "https:\/\/thinklens\.cn"\)/);
assert.match(read("prefs.js"), /folderMappingMode", "root"/);
for (const entry of entries.filter(name => /\.(js|json|md|xhtml|ftl|txt)$/i.test(name))) {
  assert.doesNotMatch(read(entry), /https?:\/\/(?:dev|staging|test)\.thinklens\.cn\b|tl_pat_[a-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY/i);
}
assert.match(read("THIRD_PARTY_NOTICES.txt"), /pdf-lib /);
assert.doesNotMatch(read("content/scripts/thinklens.js"), /sourceMappingURL=|__THINKLENS_PLUGIN_VERSION__/);
const { strict_min_version, strict_max_version } = zotero;
assert.match(strict_min_version, /^\d+\.\d+$/);
assert.match(strict_max_version, /^\d+\.\d+\.\*$/);
assert.deepEqual(JSON.parse(readFileSync("dist/update.json", "utf8")), {
  addons: {
    [id]: {
      updates: [{
        version,
        update_link: repo + "/releases/download/v" + version + "/" + file,
        update_hash: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        applications: { zotero: { strict_min_version, strict_max_version } },
      }],
    },
  },
});
console.log("Verified XPI contents, identity, distribution URLs, compatibility and SHA-256.");
