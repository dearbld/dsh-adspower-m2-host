'use strict';
// Production module 1: the native `adspowerM2Bootstrap` provider (a root ctx service).
// Contract (implemented by the sibling package's runtime and material module):
//   - `source` itself must pass data(): own data properties protocol='adspower-m2-bootstrap/v1'
//     and resolve:function;
//   - resolve(bootstrapId, resourceRootHash) returns `actual` synchronously; `actual` passes data(),
//     has no `then`, has own enabled===true, never carries bootstrapId/resourceRootHash back and
//     has exactly the 7 whitelisted keys;
//   - the authority is produced by createMaterialAuthority(policies, {readHostFacts}).
// Module identity (hard requirement): the sibling material module keeps its authorities and stores
//   in module-private WeakSets. This provider must load the SAME copy of m2-materials.cjs as the
//   dsh-adspower plugin (same absolute path = same require cache = same WeakSet), otherwise the
//   store rejects the authority with M2_AUTHORITY_REQUIRED.
//   By default this package resolves `dsh-adspower/m2-materials.cjs` by name (both packages must
//   live in the same node_modules tree); config.materialsModule accepts an explicit path to the
//   very same file.
// Deployment boundary: policies (including materials[]/business/effectEvidenceId/caller/validUntil),
//   the host fact records, the preview evidence records, budgets, adapter id/version and rootDir
//   all come from the deployment configuration. This module only reads them and fails closed on a
//   missing key; it never invents business values, never enables anything by default and never
//   uploads anything.
const os = require('node:os');
const { sha256, canonical, BOOTSTRAP_ID_RE, HEX64_RE, PROTOCOL, isPosInt, isId, fail } = require('./shared.cjs');
const { createHostFactsReader } = require('./host-facts.cjs');
const { createAdapter } = require('./adapter.cjs');

// The provider mints the marker deterministically from rootDir: the deployment computes the same
//   marker with the same function and the same rootDir, and the runtime re-checks it on resolve.
//   resourceRootHash = SHA256(rootDir) (computed, never hand-written);
//   bootstrapId = 'm2b_' + the first 32 hex characters of SHA256(PROTOCOL + '\0' + rootDir)
//   (minted by the provider, format ^m2b_[a-f0-9]{32}$).
function mintMarker(rootDir) {
  if (typeof rootDir !== 'string' || !rootDir.length) throw fail('M2_BOOTSTRAP_ROOT_REQUIRED');
  return Object.freeze({
    bootstrapId: 'm2b_' + sha256(PROTOCOL + '\u0000' + rootDir).slice(0, 32),
    resourceRootHash: sha256(rootDir),
  });
}

// Load m2-materials (module identity): an explicit path wins, otherwise resolve by name; validate
//   the exported functions; fail closed when the module is unavailable.
function loadMaterials(config) {
  let mod;
  if (config.materialsModule !== undefined) {
    if (typeof config.materialsModule !== 'string' || !config.materialsModule.length) throw fail('M2_MATERIALS_MODULE_INVALID');
    try { mod = require(config.materialsModule); } catch { throw fail('M2_MATERIALS_MODULE_UNRESOLVED'); }
  } else {
    let resolved;
    try { resolved = require.resolve('dsh-adspower/m2-materials.cjs'); } catch { throw fail('M2_MATERIALS_MODULE_UNRESOLVED'); }
    mod = require(resolved);
  }
  if (!mod || typeof mod.createMaterialAuthority !== 'function' || typeof mod.createMaterialStore !== 'function') throw fail('M2_MATERIALS_MODULE_INVALID');
  return mod;
}

function requireString(value, code) { if (typeof value !== 'string' || !value.length) throw fail(code); return value; }

// createBootstrapProvider(config) -> {source, marker}. Full validation at construction time plus minting authority/adapter/actual (fail fast).
function createBootstrapProvider(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw fail('M2_BOOTSTRAP_CONFIG_REQUIRED');
  const rootDir = requireString(config.rootDir, 'M2_BOOTSTRAP_ROOT_REQUIRED');
  if (!Array.isArray(config.policies) || !config.policies.length) throw fail('M2_BOOTSTRAP_POLICIES_REQUIRED');
  if (!config.adapter || typeof config.adapter !== 'object') throw fail('M2_BOOTSTRAP_ADAPTER_REQUIRED');
  const adapterId = requireString(config.adapter.id, 'M2_BOOTSTRAP_ADAPTER_REQUIRED');
  const adapterVersion = requireString(config.adapter.version, 'M2_BOOTSTRAP_ADAPTER_REQUIRED');
  if (!config.preview || typeof config.preview !== 'object') throw fail('M2_BOOTSTRAP_PREVIEW_REQUIRED');
  const previewEvidenceRoot = requireString(config.preview.evidenceRoot, 'M2_BOOTSTRAP_PREVIEW_REQUIRED');
  if (!config.budgets || typeof config.budgets !== 'object') throw fail('M2_BOOTSTRAP_BUDGETS_REQUIRED');
  const { maxStoreBytes, maxMaterials, maxEnvelopeBytes } = config.budgets;
  if (!isPosInt(maxStoreBytes) || !isPosInt(maxMaterials) || !isPosInt(maxEnvelopeBytes)) throw fail('M2_BOOTSTRAP_BUDGETS_REQUIRED');

  const materials = loadMaterials(config);
  // Trusted fact source (records are read into memory at construction time; lookups are pure memory).
  const readHostFacts = createHostFactsReader(config.facts);
  // Production call site required by the contract: createMaterialAuthority(policies, {readHostFacts}) (nativeOptions has exactly one key).
  const authority = materials.createMaterialAuthority(config.policies, { readHostFacts });

  // allowedTypes is the union of all policies (detectType guard; the per-policy final check stays in the sibling store).
  const allowedTypes = [...new Set(config.policies.flatMap(p => Array.isArray(p.allowedTypes) ? p.allowedTypes : []))];
  if (!allowedTypes.length) throw fail('M2_BOOTSTRAP_POLICIES_REQUIRED');
  // Adapter id/version must match every policy (wiring consistency, fail fast; the sibling store re-checks it in prepare).
  for (const p of config.policies) {
    if (!p || p.adapterId !== adapterId || p.adapterVersion !== adapterVersion) throw fail('M2_BOOTSTRAP_ADAPTER_MISMATCH');
  }
  const adapter = createAdapter({ id: adapterId, version: adapterVersion, allowedTypes, previewEvidenceRoot });

  const hostId = os.hostname(); // the sibling store requires hostId === os.hostname().
  // actual: exactly the 7 whitelisted keys, own enabled===true, no then and no marker echo; a frozen plain object passes data().
  const actual = Object.freeze({ enabled: true, authority, adapter, hostId, maxStoreBytes, maxMaterials, maxEnvelopeBytes });
  const marker = mintMarker(rootDir);

  // resolve: synchronous; checks the incoming marker against the self-minted values and
  //   SHA256(rootDir); a mismatch throws a synchronous error.
  //   Why throw: the sibling runtime wraps resolve in try/catch and maps any synchronous throw to
  //   M2_BOOTSTRAP_MISMATCH; throwing is explicit and always synchronous (never returns a Promise)
  //   and returns nothing that could be misread as a contract value.
  function resolve(bootstrapId, resourceRootHash) {
    if (typeof bootstrapId !== 'string' || !BOOTSTRAP_ID_RE.test(bootstrapId) ||
        typeof resourceRootHash !== 'string' || !HEX64_RE.test(resourceRootHash) ||
        bootstrapId !== marker.bootstrapId || resourceRootHash !== marker.resourceRootHash) {
      throw fail('M2_BOOTSTRAP_MISMATCH');
    }
    return actual;
  }

  // source: own data properties protocol/resolve; a frozen plain object passes data(); no tracker, so the framework returns it as-is (never Proxy-wrapped).
  const source = Object.freeze({ protocol: PROTOCOL, resolve });
  return Object.freeze({ source, marker });
}

module.exports = { createBootstrapProvider, mintMarker, loadMaterials };
