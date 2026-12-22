// A Metro asset plugin: an asset exported from a package (expo-router's own images, say) is served
// from /assets/node_modules/<package>/..., and Cloudflare Pages deploys skip every node_modules path, so
// it would 404. On export only (the location carries export_path), its address moves to
// /assets/vendor/<package>/...; the bundle and the written file use the same address. Dev's own
// addresses (unstable_path) are left as they are, since the dev server finds files by them.
function assetPath(asset) {
  const loc = asset.httpServerLocation;
  if (typeof loc === "string" && loc.includes("export_path=")) asset.httpServerLocation = vendored(loc);
  return asset;
}

const vendored = (loc) => loc.replace(/(^|\/)node_modules(\/|$)/g, "$1vendor$2");

module.exports = assetPath;
module.exports.vendored = vendored;
