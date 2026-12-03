// Metro bundles the one canonical form from surface/shared, which the exporter and the
// Worker import too (surface/README.md). Nothing else outside the app is watched.
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders || []), path.resolve(__dirname, "../shared")];

// The dev fixture (src/dev/fixture.ts) holds real item text from the prototype; a production build
// resolves it to an empty module, so it never ships (scripts/check-dist.mjs checks dist for its mark).
if (process.env.NODE_ENV === "production") {
  const upstream = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, name, platform) => {
    if (/(^|\/)dev\/fixture$/.test(name)) return { type: "empty" };
    return upstream ? upstream(context, name, platform) : context.resolveRequest(context, name, platform);
  };
}
module.exports = config;
