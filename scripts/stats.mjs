// Read only public GitHub counts. Never contact the plugin or its users.
const repo = "yangkaiHandsome/zotero_thinklens";
async function read(path) {
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub API HTTP ${response.status} (${path})`);
  return response.json();
}

const info = await read("");
const rows = [];
for (let page = 1; ; page++) {
  const releases = await read(`/releases?per_page=100&page=${page}`);
  for (const { tag_name, assets } of releases) {
    const row = { version: tag_name, xpi: 0, updateJson: 0 };
    for (const asset of assets) {
      if (asset.name.endsWith(".xpi")) row.xpi += asset.download_count;
      if (asset.name === "update.json") row.updateJson += asset.download_count;
    }
    rows.push(row);
  }
  if (releases.length < 100) break;
}
console.log(new Date().toISOString(), repo, "Stars", info.stargazers_count, "Forks", info.forks_count);
console.table(rows);
console.log("GitHub XPI 累计下载次数", rows.reduce((sum, row) => sum + row.xpi, 0));
console.log("不含独立镜像和官网本地下载，重复下载与自动更新可能计入。无法据此推算安装人数。");
