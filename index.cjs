'use strict';
// dsh-adspower-m2-host — host-side bootstrap provider for the AdsPower M2 material extension
// (plugin entry point).
//
// Shape: a plain DSH/Cordis plugin, `module.exports = { name, inject, apply(ctx, config) }`.
// Duty: at apply time, build the bootstrap provider and register it as a root ctx service with
//   `ctx.provide('adspowerM2Bootstrap', source)`. The isolate symbol minted by `provide` lives on
//   the root ctx, so the service is visible to the whole tree; `ctx.get` strictly requires the
//   providing fiber to be active, so this plugin must be mounted and activated BEFORE
//   dsh-adspower (see README, "Mount order").
// Boundary: this package only provides a service. It registers no tool, starts no process, opens
//   no listener and writes nothing to disk at apply time.
// Fail closed: every configuration value is supplied by the deployment. A missing or invalid key
//   makes `apply` throw; there is no default-on path, no placeholder value and no self-approval.
const { createBootstrapProvider } = require('./bootstrap-provider.cjs');

module.exports = {
  name: 'dsh-adspower-m2-host',
  inject: [], // no hard service dependency; this plugin only provides a service.
  apply(ctx, config) {
    // Full validation at construction time plus minting authority/adapter/actual; a missing config key throws (fail closed).
    const provider = createBootstrapProvider(config || {});
    // Register as a root ctx service; the provide lifecycle is managed by the fiber effect (auto-unregistered on stop/unload).
    ctx.provide('adspowerM2Bootstrap', provider.source);
    // No other side effects: no tools, no processes, no listeners, no disk writes (fact records are read into memory at construction time).
  },
};
