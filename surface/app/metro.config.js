// Metro bundles the one canonical form from surface/shared, which the exporter and the
// Worker import too (surface/README.md). Nothing else outside the app is watched.
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders || []), path.resolve(__dirname, "../shared")];

// Package assets export under /assets/vendor/, never /assets/node_modules/ (scripts/asset-path.js).
config.transformer.assetPlugins = [...(config.transformer.assetPlugins || []), path.resolve(__dirname, "scripts/asset-path.js")];

// The dev fixture (src/dev/fixture.ts, with src/dev/acts.tsx) is sample data for dev and tests; a production build
// resolves both to an empty module, so they never ship (scripts/check-dist.mjs checks dist for its mark).
if (process.env.NODE_ENV === "production") {
  const upstream = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, name, platform) => {
    if (/(^|\/)dev\/(fixture|acts)$/.test(name)) return { type: "empty" };
    return upstream ? upstream(context, name, platform) : context.resolveRequest(context, name, platform);
  };
}
module.exports = config;
