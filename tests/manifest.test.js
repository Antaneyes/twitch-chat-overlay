const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const manifest = require("../manifest.json");
const pkg = require("../package.json");

const root = path.resolve(__dirname, "..");

test("manifest.json y package.json comparten versión", () => {
  assert.equal(manifest.version, pkg.version);
});

test("todos los archivos declarados en manifest.json existen", () => {
  const files = [
    manifest.action?.default_popup,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    ...(manifest.content_scripts || []).flatMap((script) => [...(script.js || []), ...(script.css || [])])
  ].filter(Boolean);
  for (const file of files) {
    assert.equal(fs.existsSync(path.join(root, file)), true, `Falta el archivo declarado en manifest.json: ${file}`);
  }
});

test("todas las referencias internas T.* entre módulos de content/ están exportadas", () => {
  const overlayScripts = (manifest.content_scripts?.[0]?.js || []).filter((file) => file.startsWith("content/"));
  const exported = new Set();
  const used = new Set();
  for (const file of overlayScripts) {
    const src = fs.readFileSync(path.join(root, file), "utf8");
    for (const match of src.matchAll(/globalThis\.__tco\s*=\s*\{([^}]+)\}/g))
      for (const key of match[1].matchAll(/\b([a-zA-Z0-9_]+)\b/g)) exported.add(key[1]);
    for (const match of src.matchAll(/Object\.assign\(T,\s*\{([^}]+)\}\)/g))
      for (const key of match[1].matchAll(/\b([a-zA-Z0-9_]+)\b/g)) exported.add(key[1]);
    for (const match of src.matchAll(/\bT\.([a-zA-Z0-9_]+)\b/g)) used.add(match[1]);
  }
  const missing = [...used].filter((key) => !exported.has(key));
  assert.deepEqual(missing, []);
});

test("firefox-overrides.json incluye ajustes de Gecko requeridos", () => {
  const overrides = require("../manifests/firefox-overrides.json");
  const gecko = overrides.browser_specific_settings?.gecko;
  assert.ok(gecko?.id);
  assert.ok(gecko?.strict_min_version);
  assert.ok(Array.isArray(gecko?.data_collection_permissions?.required));
});
