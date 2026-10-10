const test = require("node:test");
const assert = require("node:assert/strict");
const manifest = require("../manifest.json");
const pkg = require("../package.json");

test("manifest.json y package.json comparten versión", () => {
  assert.equal(manifest.version, pkg.version);
});
