// electron-builder afterPack hook (macOS only): runs after packaging, before signing.
const fs = require("node:fs");
const path = require("node:path");

// Recursive copy that follows symlinks (fs.cpSync's dereference leaves file links in place on some Node versions).
function copyDereferenced(src, dest) {
  if (fs.statSync(src).isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) copyDereferenced(path.join(src, name), path.join(dest, name));
  } else {
    fs.copyFileSync(src, dest);
  }
}

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const projectDir = context.packager.info.projectDir;
  const bundle = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resources = path.join(bundle, "Contents", "Resources");

  // The generated icns tops out at 256 px; use the full-resolution one for older macOS.
  const icns = path.join(resources, "icon.icns");
  fs.copyFileSync(path.join(projectDir, "build", "icon.icns"), icns);
  console.log(`[after-pack] icon.icns -> ${icns}`);

  // electron-builder never copies a node_modules folder out of extraResources.
  const mods = path.join(projectDir, "runtime", "node_modules");
  if (fs.existsSync(mods)) {
    const dest = path.join(resources, "runtime", "node_modules");
    copyDereferenced(mods, dest);
    console.log(`[after-pack] runtime node_modules -> ${dest}`);
  }
};
