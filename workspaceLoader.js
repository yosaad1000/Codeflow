export const ANALYSIS_LIMITS = Object.freeze({
  maxFileBytes: 1_000_000,
  maxTotalBytes: 30_000_000,
  maxFiles: 2_500,
});

const INCLUDE_GLOB = "**/*.{c,cc,cpp,cs,css,go,h,html,java,js,jsx,json,md,mjs,php,py,rb,rs,sh,sql,toml,ts,tsx,vue,yaml,yml}";
const EXCLUDE_GLOB = "**/{.git,node_modules,dist,build,coverage,.next,vendor,__pycache__}/**";
const IGNORED_PATH_PARTS = new Set([
  ".git", "node_modules", "dist", "build", "coverage", ".next", "vendor", "__pycache__",
]);

export async function collectWorkspaceFiles(vscode, folders, limits = ANALYSIS_LIMITS) {
  const uris = await vscode.workspace.findFiles(INCLUDE_GLOB, EXCLUDE_GLOB, limits.maxFiles + 1);
  const files = [];
  const sourceUris = new Map();
  let totalBytes = 0;
  let omittedCount = 0;

  for (const uri of uris) {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (!workspaceFolder) continue;

    const relativePath = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
    if (relativePath.split("/").some((part) => IGNORED_PATH_PARTS.has(part))) continue;
    if (files.length >= limits.maxFiles) {
      omittedCount += 1;
      continue;
    }

    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.size > limits.maxFileBytes || totalBytes + stat.size > limits.maxTotalBytes) {
      omittedCount += 1;
      continue;
    }

    const content = await vscode.workspace.fs.readFile(uri);
    if (content.byteLength > limits.maxFileBytes || totalBytes + content.byteLength > limits.maxTotalBytes) {
      omittedCount += 1;
      continue;
    }

    totalBytes += content.byteLength;
    const path = folders.length > 1 ? `${workspaceFolder.name}/${relativePath}` : relativePath;
    files.push({
      path,
      content: new TextDecoder("utf-8").decode(content),
    });
    sourceUris.set(path, uri);
  }

  return {
    files,
    sourceUris,
    name: folders.length === 1 ? folders[0].name : "Workspace",
    omittedCount,
  };
}
