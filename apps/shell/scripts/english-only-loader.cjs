// D22.W13: for the browser build, src/lib/i18n/system.ts and screens/*.strings.ts are rewritten to its English column (see next.config.mjs).
// The other languages reach the page from the root layout (src/lib/i18n/Messages.tsx). system.ts stays the one source.
const vm = require("node:vm");
const ts = require("typescript");

module.exports = function englishOnly(source) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
  const rows = Object.fromEntries(Object.entries(exports.SYSTEM).map(([key, row]) => [key, [row[0]]]));
  const locales = exports.SYSTEM_LOCALES ? `export const SYSTEM_LOCALES = ${JSON.stringify(exports.SYSTEM_LOCALES)};\n` : "";
  return `${locales}export const SYSTEM = ${JSON.stringify(rows)};\n`;
};
