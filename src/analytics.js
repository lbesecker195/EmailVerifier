/**
 * SeriouslySimpleAnalytics (https://seriouslysimpleanalytics.com/llms.txt): one GET per event,
 * never awaited, never allowed to fail a request. Event names and verdicts only — never an
 * address, a name, a company or a key.
 */
export function createAnalytics(config, fetchImpl = globalThis.fetch) {
  const enabled = Boolean(config.ssaUid);
  function ping(event, params = {}) {
    if (!enabled) return false;
    try {
      const url = new URL('/api/ping', config.ssaUrl);
      url.searchParams.set('uid', config.ssaUid);
      url.searchParams.set('type', 'ai');
      url.searchParams.set('project', 'email-verifier');
      url.searchParams.set('name', 'email-verifier');
      url.searchParams.set('event', event);
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v).slice(0, 40));
      const pending = fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(2000) });
      if (pending?.catch) pending.catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return { enabled, ping };
}
