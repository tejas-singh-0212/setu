// Sample afterProbe hook (C2) — template for hook authors; log-only so it
// never double-penalises health (runProbe already updates health_score).
// Silent unless LOG_PROBE_HOOK=1: the loader runs every file in this folder
// after every probe, and a template must not fill the server log in normal use.
// Copy this file, rename it, and edit run(ctx).

module.exports = {
  name: 'sample-after-probe',
  run: async (ctx) => {
    if (process.env.LOG_PROBE_HOOK !== '1') return
    const { monitor, probe } = ctx
    // ctx = { monitor, probe, payload, pool }
    // payload = parsed JSON response body for API monitors (else null)
    console.log(
      `[hook] after-probe monitor="${monitor.name}" ok=${probe.ok} latency=${probe.latency_ms}ms`
    )
  },
}
