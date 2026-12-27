'use strict';
// Shared format guards (not one of the three production modules). The regular expressions and the
//   canonical form mirror the contract implemented by the sibling package `dsh-adspower`
//   (`m2-materials.cjs`, `m1-runtime.cjs`, `bound-page-tools.cjs`).
// Format guards only: they produce no business value, enable nothing by default and upload nothing.
const { createHash } = require('node:crypto');

// canonical: same construction as the sibling package (sorted keys, JSON.stringify).
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';

const sha256 = value => createHash('sha256').update(value).digest('hex');

// Controlled id (mirrors the sibling ID_RE; also used for evidence_id/evidence_version and adapter id/version).
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
// Host name (mirrors the sibling host()).
const HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,252}$/;
// receipt.user_id (mirrors the sibling store check).
const UID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const BG_RE = /^bg_[a-f0-9]{24}$/;
const TARGET_RE = /^[A-Za-z0-9_-]{1,128}$/;
// allowedTypes element (mirrors the sibling policy check).
const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;
// marker (mirrors the sibling runtime marker format).
const BOOTSTRAP_ID_RE = /^m2b_[a-f0-9]{32}$/;
const ROUTE = 'bound-cdp-bytes/v1';
const PROTOCOL = 'adspower-m2-bootstrap/v1';

const isPosInt = v => Number.isSafeInteger(v) && v >= 1;
const isId = v => typeof v === 'string' && ID_RE.test(v) && !v.includes('..');
const isHost = v => typeof v === 'string' && HOST_RE.test(v);
// route: non-empty, at most 64 characters, no control characters (mirrors the sibling store check).
const isRoute = v => typeof v === 'string' && v.length >= 1 && v.length <= 64 && !/[\x00-\x20\x7f]/.test(v);

// Safe-code error: only the code is exposed, never host/route/evidence payloads.
function fail(code) { const e = new Error(code); e.code = code; return e; }

// Exactly N keys + null/Object.prototype prototype + own string enumerable data properties
//   (no getters, no Symbols, no non-enumerable properties).
// Mirrors the guard semantics of the sibling exact() for this package's construction-time
//   self-check; admission in production is still decided by the sibling exact().
function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto && Object.getPrototypeOf(proto) !== null) return false;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) return false;
  for (const key of own) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !keys.includes(key) || !d.enumerable || !Object.hasOwn(d, 'value')) return false;
  }
  return true;
}

module.exports = { canonical, sha256, ID_RE, HOST_RE, UID_RE, HEX64_RE, BG_RE, TARGET_RE, MIME_RE, BOOTSTRAP_ID_RE, ROUTE, PROTOCOL, isPosInt, isId, isHost, isRoute, fail, exactKeys };
