# dsh-adspower-m2-host

Host-side bootstrap provider for the AdsPower **M2 material extension** of
[`dsh-adspower`](https://github.com/dearbld/dsh-adspower).

`dsh-adspower` can attach the fixed bytes of one approved file to a bound page object
(`m1.m2` / `attach_material`), but the real authority and adapter objects cannot travel through
JSON config: they must be supplied by a host-side provider registered as the DSH service
`adspowerM2Bootstrap`. **This package is that provider.** Without it, every `m2` configuration of
`dsh-adspower` fails closed (`M2_BOOTSTRAP_REQUIRED` / `M2_AUTHORITY_REQUIRED`); with `m2` absent
or `false`, `dsh-adspower` loads no material module at all and never needs this package.

This is an independent community package. It is not affiliated with or endorsed by AdsPower.

## What it does

At `apply` time the plugin builds a provider and registers it as a **root** ctx service. It
registers no tool, starts no process, opens no listener and writes nothing to disk.

| File | Role |
|------|------|
| `index.cjs` | Plugin entry `{ name, inject: [], apply(ctx, config) }`; builds the provider and calls `ctx.provide('adspowerM2Bootstrap', source)`. |
| `bootstrap-provider.cjs` | Provider factory `createBootstrapProvider(config)`, the pure function `mintMarker(rootDir)` and the synchronous `resolve`. |
| `host-facts.cjs` | `createHostFactsReader(factsConfig)` returns the trusted `readHostFacts(subject)` fact source. |
| `adapter.cjs` | `createAdapter(...)` returns the frozen four-key adapter `{ id, version, detectType, verifyPreview }`. |
| `shared.cjs` | Shared format guards (canonical form, hashes, contract regular expressions). |

- `source` is a frozen plain object with exactly two own data properties:
  `protocol: 'adspower-m2-bootstrap/v1'` and `resolve(bootstrapId, resourceRootHash)`.
- `resolve` is **synchronous** and returns the frozen `actual` object — `enabled: true`, `authority`,
  `adapter`, `hostId`, `maxStoreBytes`, `maxMaterials`, `maxEnvelopeBytes` — exactly the seven keys
  the runtime whitelists, with no `then` and no marker echo.
- `authority` is created by `createMaterialAuthority(policies, { readHostFacts })` from the sibling
  package's `m2-materials.cjs`.
- `readHostFacts(subject)` reads the on-disk host fact records **once at construction time**;
  lookups are synchronous and pure memory.
- `adapter.detectType(bytesCopy)` decides the MIME type from the **real byte magic**
  (PNG / JPEG / GIF / WebP / PDF / BMP / TIFF), never from the file extension or a model-supplied
  MIME. `adapter.verifyPreview({ material, business, signal, dispatchRead })` reads an independent
  preview-evidence record through `dispatchRead` and checks uniqueness plus
  material / policy / adapter / business agreement.
- `mintMarker(rootDir)` is exported so a deployment can compute the marker it has to put into the
  `dsh-adspower` configuration: `resourceRootHash = SHA256(rootDir)` and
  `bootstrapId = 'm2b_' + SHA256('adspower-m2-bootstrap/v1\0' + rootDir).slice(0, 32)`.

## Requirements

- Node.js >= 20 and a DSH installation.
- `dsh-adspower` >= 0.3.0 installed in the **same** `node_modules` tree (see *Module identity*).
- A deployment that supplies the full configuration below: approved policies, host fact records,
  preview-evidence records, budgets and the adapter identity.

## Install

Add the package to the same profile as `dsh-adspower`, from a checkout or from your registry — for
example `dsh plugin --profile <name> add <spec>` (the command forwards to pnpm inside the profile
directory), or as a dependency of the profile's `package.json`. Both packages must end up in one
`node_modules` tree.

### From source (currently available)

```bash
dsh plugin --profile web add git+https://github.com/dearbld/dsh-adspower-m2-host.git
```

The spec is the GitHub repository address. DSH runs pnpm in the profile directory to fetch the package from git and checks the package's bundle declaration.

### From npm (not yet published)

```bash
dsh plugin --profile web add dsh-adspower-m2-host
```

This package is not on npm yet; use the source install above. The command will work once the package is published to the npm registry. The `package.json` dependency form resolves from the npm registry too, so it also only works after publication.

## Mount order (required)

**This plugin must be mounted and activated before `dsh-adspower`.**

`dsh-adspower` obtains the service with a synchronous `ctx.get('adspowerM2Bootstrap')` inside its
own `create()`, and `ctx.get` only returns a service while the providing fiber is active. If this
plugin is not active first, `dsh-adspower` cannot obtain the provider and fails with
`M2_BOOTSTRAP_REQUIRED`, which fails the whole `dsh-adspower` load — not just one tool call.

Because `apply` builds the authority immediately (reading `policies`, `facts.recordPath`,
`preview.evidenceRoot` and `budgets`), **mount this plugin only together with a complete
configuration**. An incomplete configuration makes `apply` throw, and the missing provider then
breaks `dsh-adspower` as described above. Configure and mount in one step; never mount first and
configure later.

Minimal composition sketch (list this plugin before `dsh-adspower`):

```yaml
plugins:
  - id: adspower-m2-host
    name: dsh-adspower-m2-host
    config:
      rootDir: /absolute/path/to/coordination-dir
      policies: [ /* approved policy objects */ ]
      facts: { recordPath: /absolute/path/to/host-facts.json }
      adapter: { id: my-adapter, version: adapter-v1 }
      preview: { evidenceRoot: /absolute/path/to/preview-evidence }
      budgets: { maxStoreBytes: 16777216, maxMaterials: 2, maxEnvelopeBytes: 1572864 }
  - id: adspower
    name: dsh-adspower
    config:
      m1:
        enabled: true
        rootDir: /absolute/path/to/coordination-dir
        m2:
          enabled: true
          bootstrapId: m2b_...          # from mintMarker(rootDir)
          resourceRootHash: ...         # SHA256(rootDir)
```

## Module identity (required)

`m2-materials.cjs` keeps its authorities and stores in module-private `WeakSet`s. The authority
minted here is only recognised by a store created by the **same module instance**, so this package
and `dsh-adspower` must load the **same file** (same absolute path ⇒ same require cache ⇒ same
`WeakSet`). By default this package resolves `dsh-adspower/m2-materials.cjs` by name, which is why
both packages have to share one `node_modules` tree. Loading two different copies — for example one
from a source checkout and one from a deployment directory — makes the store reject the authority
with `M2_AUTHORITY_REQUIRED`. `config.materialsModule` accepts an explicit path when you need to
pin the file; it must be the very file `dsh-adspower` loads.

## Configuration

Every value is supplied by the deployment. There is **no default for any business value**.

| Key | Required | Meaning |
|-----|----------|---------|
| `rootDir` | yes | Absolute canonical path; must equal the `rootDir` configured for `dsh-adspower` (`m1.rootDir`). The marker is bound to it. |
| `materialsModule` | no | Absolute path of `m2-materials.cjs`. Omit in production (resolved by name). |
| `policies` | yes | Non-empty array of approved policies (the 25-key policy shape of the sibling material module). |
| `facts.recordPath` | yes | Absolute path of the host fact record file (JSON array, see below). |
| `facts.maxWindowMs` | no | Upper bound for the record time window; default `300000` (5 minutes). A larger value is rejected. |
| `adapter.id` / `adapter.version` | yes | Must equal `adapterId` / `adapterVersion` of every policy. |
| `preview.evidenceRoot` | yes | Absolute directory that holds the preview-evidence records. |
| `budgets.maxStoreBytes` / `budgets.maxMaterials` / `budgets.maxEnvelopeBytes` | yes | Positive safe integers; see the coherence rule below. |

### Budget coherence

The sibling store enforces two byte budgets for every prepared material (`size` = file size):

- `minimumEnvelope = 4 * ceil(size / 3) + byteLength(JSON.stringify({ fileName, mime: policy.allowedTypes[0] })) + 1024`
  must not exceed `maxEnvelopeBytes`, otherwise `M2_ENVELOPE_EXCEEDED`;
- `needed = size * 2 + maxEnvelopeBytes * 4` must fit into `maxStoreBytes - reserved`, otherwise
  `M2_STORE_FULL` (`reserved` accumulates over the uploads of one store).

Size the budgets from your largest single file: `maxEnvelopeBytes >= 4 * ceil(size / 3) + meta + 1024`
and `maxStoreBytes >= size * 2 + maxEnvelopeBytes * 4 + already reserved`. For a 1 MiB maximum file
(`size = 1048576`, about 50 bytes of meta) that means `minimumEnvelope ≈ 1399178` and
`needed ≈ 8388608`, so `maxEnvelopeBytes: 1572864` with `maxStoreBytes: 16777216` passes both
gates. `maxMaterials` only limits the number of records; it never replaces the byte budget.

### Host fact records (`facts.recordPath`)

A JSON array; every entry has exactly these 12 keys:

```json
[{
  "v": 1, "user_id": "<id>", "route": "bound-cdp-bytes/v1",
  "route_digest": "<64 hex>", "browser_generation": "bg_<24 hex>", "target_id": "<cdp target>",
  "browserHostId": "<host running the browser>", "consumerHostId": "<this machine's os.hostname()>",
  "evidence_id": "<controlled id>", "evidence_version": "<controlled id>",
  "observed_at": 1763000000000, "valid_until": 1763000300000
}]
```

The five subject fields (`user_id`, `route`, `route_digest`, `browser_generation`, `target_id`) must
equal the runtime session subject by value. Records are read **once at construction time** and are
never re-read while the plugin runs: after updating the file, reload or restart the plugin,
otherwise the old records stay in effect and expired ones keep failing with `M2_HOST_UNVERIFIED`.
A record whose `consumerHostId` is not this machine's `os.hostname()` is rejected at construction
time, and two records for the same subject are rejected as ambiguous.

### Preview-evidence records (`preview.evidenceRoot/<material sha256>.json`)

```json
{
  "v": 1, "unique": true, "previewCount": 1, "evidenceId": "<controlled id>",
  "materialSha256": "<64 hex>", "materialVersion": "<id>", "policyId": "<id>", "policyVersion": "<id>",
  "adapterId": "<id>", "adapterVersion": "<id>", "businessVersion": "<policy business version>",
  "business": { }, "route": "bound-cdp-bytes/v1"
}
```

These records are written by your own authorised observation flow after the page preview was
actually observed. This package only reads and strictly validates them; it never creates evidence.
Unlike the host fact records, preview evidence is read on **every** `verifyPreview` call (through
`dispatchRead`).

## Security: fail closed

- **No default-on path.** `apply` builds the authority immediately, so any missing or invalid
  configuration key throws. There is no placeholder value, no implicit enablement and no
  self-approval: an incomplete configuration fails the mount instead of running in a degraded mode.
- **Marker binding.** `resolve` returns `actual` only when `bootstrapId` and `resourceRootHash`
  match the values minted from `rootDir`; anything else throws `M2_BOOTSTRAP_MISMATCH`
  synchronously and never returns a Promise.
- **Trusted facts, never echoed.** `readHostFacts` returns a record-driven frozen receipt only when
  an independent on-disk record matches the subject by value and the window
  `observed_at <= now < valid_until` is still open; otherwise it throws `M2_HOST_UNVERIFIED`. A
  receipt is never assembled from the arguments.
- **Type from bytes.** `detectType` uses the byte magic only; a type outside `allowedTypes` throws
  `M2_TYPE_REJECTED`. The caller zeroes the byte copy after use and this package keeps no reference.
- **Preview must be evidenced.** No evidence record ⇒ `M2_PREVIEW_UNVERIFIED`; evidence that does not
  match, is ambiguous or covers several previews ⇒ `unique: false` (`M2_PREVIEW_MISMATCH`). A tool
  outcome such as "input set" or "HTTP 200" is never reported as a verified preview.
- **Only contract capabilities.** `verifyPreview` uses only `material`, `business`, `signal` and
  `dispatchRead`; all read-only I/O goes through `dispatchRead` and the context is never enumerated.
- **No credentials.** This package contains no key, token or password and reads none. If the
  AdsPower Local API key is needed, `dsh-adspower` resolves it through the DSH credentials service.
- **Error codes only.** Failures surface as stable `M2_*` codes; host names, routes and evidence
  payloads are never copied into error messages.

## Tests

The offline contract suite that accompanies the internal source is **not part of this repository**:
it depends on machine-local absolute paths (a source checkout of the sibling package and a local
scratch directory), on a fixed remote host name and on deployment-specific fixture values, so it
cannot be published as it is, and no path-independent subset was kept. The published code is the
same production code. Run `node --check` on every `.cjs` file after a change, and validate the
wiring against your own deployment — mount order, module identity, marker and both record formats —
before enabling `m2`.

## License

[MIT](LICENSE)
