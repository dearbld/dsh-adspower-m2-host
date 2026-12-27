'use strict';
// Production module 3: the production adapter {id, version, detectType, verifyPreview}
//   (exactly four keys, as required by the sibling material module).
// detectType contract: async (bytesCopy) => mime; the type is decided from the real byte magic
//   (never from the file extension or a model-supplied MIME); the return value must be inside
//   policy.allowedTypes, otherwise it throws (-> M2_TYPE_REJECTED). The caller zeroes the copy
//   after use; this module does not depend on the bytes afterwards and keeps no reference.
// verifyPreview contract: async ({material, business, signal, dispatchRead}) => receipt; only these
//   four capabilities are used (no path, bytes, Page, CDP, eval or model callback); read-only I/O
//   must go through dispatchRead; the receipt has exactly 6 keys
//   {v:1, unique:true, evidenceId, material, business, businessVersion}; material/business must be
//   canonically equal and businessVersion equal.
// Preview oracle (fail closed): verifyPreview reads an independent preview-evidence record through
//   dispatchRead (written by the deployment's own observation flow) and strictly checks uniqueness
//   and that the material/business/adapter versions match. No evidence => throws
//   M2_PREVIEW_UNVERIFIED; evidence that does not match, is ambiguous or covers several previews
//   => unique:false (-> M2_PREVIEW_MISMATCH). An outcome such as "input set", "HTTP 200" or generic
//   text is never reported as preview_verified. The record format is documented in the README; the
//   writing side belongs to the deployment, this module never creates evidence.
// Deployment boundary: allowedTypes comes from the policy and the evidence content comes from the
//   deployment; this module invents no business value, enables nothing by default and uploads
//   nothing.
const fs = require('node:fs');
const path = require('node:path');
const { canonical, HEX64_RE, MIME_RE, ROUTE, isId, fail, exactKeys } = require('./shared.cjs');

// Real byte-magic table (the type is decided from the bytes only, never from the extension or a model MIME). Returns the mime on a hit, null otherwise.
function detectMagic(b) {
  if (!b || typeof b.length !== 'number') return null;
  const at = (i, ...vals) => b.length > i + vals.length - 1 && vals.every((v, k) => b[i + k] === v);
  const ascii = (i, s) => { if (b.length < i + s.length) return false; for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; };
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(0, '%PDF-')) return 'application/pdf';
  if (at(0, 0x42, 0x4d)) return 'image/bmp';
  if ((at(0, 0x49, 0x49) && at(2, 0x2a, 0x00)) || (at(0, 0x4d, 0x4d) && at(2, 0x00, 0x2a))) return 'image/tiff';
  return null;
}

// Preview-evidence record check: field-by-field agreement with context.material (summary) and
//   context.business, plus uniqueness. Returns {ok:true} or {ok:false}. Record format: see README.
function previewRecordMatches(record, material, business) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { ok: false };
  if (record.v !== 1 || record.unique !== true || record.previewCount !== 1) return { ok: false };
  if (!isId(record.evidenceId)) return { ok: false };
  if (typeof record.businessVersion !== 'string' || !isId(record.businessVersion)) return { ok: false };
  if (record.materialSha256 !== material.sha256 || record.materialVersion !== material.materialVersion) return { ok: false };
  if (record.policyId !== material.policyId || record.policyVersion !== material.policyVersion) return { ok: false };
  if (record.adapterId !== material.adapterId || record.adapterVersion !== material.adapterVersion) return { ok: false };
  if (record.route !== material.route || record.route !== ROUTE) return { ok: false };
  if (canonical(record.business) !== canonical(business)) return { ok: false };
  return { ok: true };
}

// createAdapter({id, version, allowedTypes, previewEvidenceRoot}) -> frozen four-key adapter.
function createAdapter(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw fail('M2_ADAPTER_CONFIG_REQUIRED');
  const { id, version, allowedTypes, previewEvidenceRoot } = options;
  if (!isId(id) || !isId(version)) throw fail('M2_ADAPTER_CONFIG_REQUIRED');
  // Mirrors the sibling policy check: besides the MIME regex there is a v.length > 127 upper bound (the regex alone admits up to 129 characters, so the bound is stated explicitly).
  if (!Array.isArray(allowedTypes) || !allowedTypes.length || allowedTypes.some(t => typeof t !== 'string' || !MIME_RE.test(t) || t.length > 127) || new Set(allowedTypes).size !== allowedTypes.length) throw fail('M2_ADAPTER_CONFIG_REQUIRED');
  if (typeof previewEvidenceRoot !== 'string' || !previewEvidenceRoot.length || !path.isAbsolute(previewEvidenceRoot)) throw fail('M2_ADAPTER_CONFIG_REQUIRED');
  const allowed = Object.freeze([...allowedTypes]);

  // detectType: async, real magic; reads the bytes synchronously (before the first await), keeps no reference to the copy; throws when the type is not in allowedTypes.
  async function detectType(bytesCopy) {
    const mime = detectMagic(bytesCopy);
    if (mime === null || !allowed.includes(mime)) throw fail('M2_TYPE_REJECTED');
    return mime;
  }

  // verifyPreview: uses only material/business/signal/dispatchRead; all read-only I/O goes through dispatchRead; the context is never enumerated (out-of-contract keys are never touched).
  async function verifyPreview(context) {
    if (!context || typeof context !== 'object') throw fail('M2_PREVIEW_UNVERIFIED');
    const material = context.material, business = context.business, signal = context.signal, dispatchRead = context.dispatchRead;
    if (!material || typeof material !== 'object' || !business || typeof business !== 'object' || typeof dispatchRead !== 'function') throw fail('M2_PREVIEW_UNVERIFIED');
    if (typeof material.sha256 !== 'string' || !HEX64_RE.test(material.sha256)) throw fail('M2_PREVIEW_UNVERIFIED');
    if (signal && signal.aborted === true) throw fail('M2_PREVIEW_UNVERIFIED');

    // Read-only I/O must go through dispatchRead: `send` reads the independent preview-evidence record (file name = material sha256, hex only, no traversal).
    const send = async () => {
      const file = path.join(previewEvidenceRoot, material.sha256 + '.json');
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
      try { return JSON.parse(raw); } catch { return null; }
    };
    const record = await dispatchRead(send); // a rejected inner Promise rejects this function => the host maps it to M2_PREVIEW_UNVERIFIED.
    if (signal && signal.aborted === true) throw fail('M2_PREVIEW_UNVERIFIED');
    // No independent evidence => fail closed (an outcome such as "input set" or generic text is never reported as verified).
    if (record === null || record === undefined) throw fail('M2_PREVIEW_UNVERIFIED');

    const matched = previewRecordMatches(record, material, business);
    // The receipt has exactly 6 keys; material/business are taken from the context (canonical equality is finally checked by the host tool).
    const evidenceId = isId(record.evidenceId) ? record.evidenceId : 'preview-unverified';
    const businessVersion = typeof record.businessVersion === 'string' ? record.businessVersion : '';
    if (!matched.ok) {
      // Evidence exists but does not match, is ambiguous, covers several previews or belongs to another account => unique:false (the host maps it to M2_PREVIEW_MISMATCH).
      return Object.freeze({ v: 1, unique: false, evidenceId, material: { ...material }, business: { ...business }, businessVersion });
    }
    return Object.freeze({ v: 1, unique: true, evidenceId: record.evidenceId, material: { ...material }, business: { ...business }, businessVersion: record.businessVersion });
  }

  return Object.freeze({ id, version, detectType, verifyPreview });
}

module.exports = { createAdapter, detectMagic, previewRecordMatches };
