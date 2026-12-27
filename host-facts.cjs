'use strict';
// Production module 2: the trusted readHostFacts fact source.
// Contract (implemented by the sibling material store):
//   (subject) => receipt, synchronous; the receipt has exactly 12 keys; the time window must satisfy
//   observed_at <= now < valid_until and observed_at < valid_until; the five subject fields must be
//   equal by value and both host ids must equal the policy (the policy equality is finally checked
//   by the sibling store); echoing the arguments back as evidence is forbidden.
// Design: the fact records that were measured and written to disk are read once at construction
//   time into memory; lookups at call time are pure memory (no network, browser, CDP or I/O).
//   The evidence points at the on-disk original: all 12 receipt fields come from the record, and
//   the five subject fields must match the record by value before the receipt is returned; without
//   a matching record the call is rejected (the arguments are never echoed back as proof). The two
//   host ids are carried by the record; the implementation hardcodes nothing and never echoes the
//   policy.
// Deployment boundary: the record content (measured host ids, subject scope, evidence_id/version,
//   time window) is written by the deployment's measurement flow; this module only reads the
//   records and checks format and time window. It invents no facts, enables nothing by default and
//   uploads nothing.
const fs = require('node:fs');
const os = require('node:os');
const { canonical, sha256, UID_RE, HEX64_RE, BG_RE, TARGET_RE, isPosInt, isId, isHost, isRoute, fail, exactKeys } = require('./shared.cjs');

const RECEIPT_KEYS = ['v', 'user_id', 'route', 'route_digest', 'browser_generation', 'target_id', 'browserHostId', 'consumerHostId',
  'evidence_id', 'evidence_version', 'observed_at', 'valid_until'];
const SUBJECT_KEYS = ['user_id', 'route', 'route_digest', 'browser_generation', 'target_id'];
const DEFAULT_MAX_WINDOW_MS = 300000; // recommended window of at most 5 minutes; a safety upper bound, not a business value.

const subjectKey = s => canonical({ user_id: s.user_id, route: s.route, route_digest: s.route_digest, browser_generation: s.browser_generation, target_id: s.target_id });

// Validate one record at construction time and mint a frozen receipt (all 12 keys come from the record).
function compileRecord(record, maxWindowMs, nativeHost) {
  if (!exactKeys(record, RECEIPT_KEYS)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (record.v !== 1) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (typeof record.user_id !== 'string' || !UID_RE.test(record.user_id)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (!isRoute(record.route)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (typeof record.route_digest !== 'string' || !HEX64_RE.test(record.route_digest)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (typeof record.browser_generation !== 'string' || !BG_RE.test(record.browser_generation)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (typeof record.target_id !== 'string' || !TARGET_RE.test(record.target_id)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (!isHost(record.browserHostId) || !isHost(record.consumerHostId)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  // The consumer is this machine (consumerHostId === os.hostname() is legitimate); a record that claims another consumer host is untrue and is rejected.
  if (record.consumerHostId !== nativeHost) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (!isId(record.evidence_id) || !isId(record.evidence_version)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (!isPosInt(record.observed_at) || !isPosInt(record.valid_until)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (!(record.observed_at < record.valid_until)) throw fail('M2_HOST_FACT_RECORD_INVALID');
  if (record.valid_until - record.observed_at > maxWindowMs) throw fail('M2_HOST_FACT_RECORD_INVALID');
  // The 12 receipt fields are taken one by one from the record (not from the arguments, not from the policy). Frozen, plain prototype, own data properties => passes the sibling exact()/data().
  const receipt = Object.freeze({
    v: 1, user_id: record.user_id, route: record.route, route_digest: record.route_digest,
    browser_generation: record.browser_generation, target_id: record.target_id,
    browserHostId: record.browserHostId, consumerHostId: record.consumerHostId,
    evidence_id: record.evidence_id, evidence_version: record.evidence_version,
    observed_at: record.observed_at, valid_until: record.valid_until,
  });
  return { key: subjectKey(record), receipt };
}

// createHostFactsReader(factsConfig) -> readHostFacts(subject). Reads and validates at construction time; pure memory at call time.
function createHostFactsReader(factsConfig) {
  if (!factsConfig || typeof factsConfig !== 'object' || Array.isArray(factsConfig)) throw fail('M2_HOST_FACTS_CONFIG_REQUIRED');
  const recordPath = factsConfig.recordPath;
  if (typeof recordPath !== 'string' || !recordPath.length) throw fail('M2_HOST_FACTS_RECORD_PATH_REQUIRED');
  const maxWindowMs = factsConfig.maxWindowMs === undefined ? DEFAULT_MAX_WINDOW_MS : factsConfig.maxWindowMs;
  if (!isPosInt(maxWindowMs) || maxWindowMs > DEFAULT_MAX_WINDOW_MS) throw fail('M2_HOST_FACTS_WINDOW_INVALID');
  const nativeHost = os.hostname();

  let raw;
  try { raw = fs.readFileSync(recordPath, 'utf8'); } catch { throw fail('M2_HOST_FACTS_RECORD_UNREADABLE'); }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw fail('M2_HOST_FACTS_RECORD_INVALID'); }
  // The record file is a JSON array (each entry has exactly 12 keys). An empty array means "no admitted facts" => every call is rejected.
  if (!Array.isArray(parsed)) throw fail('M2_HOST_FACTS_RECORD_INVALID');
  const bySubject = new Map();
  for (const record of parsed) {
    const { key, receipt } = compileRecord(record, maxWindowMs, nativeHost);
    if (bySubject.has(key)) throw fail('M2_HOST_FACTS_RECORD_INVALID'); // several records for one subject = ambiguous, rejected.
    bySubject.set(key, receipt);
  }

  // Call time: synchronous, pure memory, no I/O. No match or an expired window => throws a synchronous error (the sibling store maps it to M2_HOST_UNVERIFIED).
  return function readHostFacts(subject) {
    if (!subject || typeof subject !== 'object' || Array.isArray(subject)) throw fail('M2_HOST_UNVERIFIED');
    if (!exactKeys(subject, SUBJECT_KEYS)) throw fail('M2_HOST_UNVERIFIED');
    const receipt = bySubject.get(subjectKey(subject));
    // Never echo the arguments: without a matching independent on-disk record the call is rejected; a receipt is never assembled from the arguments.
    if (!receipt) throw fail('M2_HOST_UNVERIFIED');
    const now = Date.now();
    if (!(receipt.observed_at <= now && now < receipt.valid_until && receipt.observed_at < receipt.valid_until)) throw fail('M2_HOST_UNVERIFIED');
    return receipt; // record-driven frozen receipt (the five subject fields matched by value; both host ids, evidence and window all come from the record).
  };
}

module.exports = { createHostFactsReader, RECEIPT_KEYS, SUBJECT_KEYS, DEFAULT_MAX_WINDOW_MS };
