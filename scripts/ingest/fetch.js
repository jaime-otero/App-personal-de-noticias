const USER_AGENT = 'Mozilla/5.0 (compatible; MiDiarioBot/0.1; lector RSS personal)';

// Only a plain 200 counts: res.ok also lets through 2xx like the empty 202 some CDNs send when their
// anti-bot layer wants a challenge solved, and that used to pass as a feed with 0 items.
async function fetchOnce(url, fetchImpl) {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status !== 200) {
    const waf = res.headers.get('x-amzn-waf-action');
    throw Object.assign(new Error(`HTTP ${res.status}${waf ? ` (WAF: ${waf})` : ''}`), { retry: res.status === 429 || res.status >= 500 });
  }
  return res.text();
}

// One more try, a few seconds later, when the failure may pass: an overloaded or rate-limited server, or
// a dropped connection. A timeout is not repeated: it already took 20 s.
export async function fetchText(url, fetchImpl = fetch, waitMs = 3000) {
  try {
    return await fetchOnce(url, fetchImpl);
  } catch (err) {
    if (!(err.retry || (err instanceof TypeError))) throw err;
    await new Promise((r) => setTimeout(r, waitMs));
    return fetchOnce(url, fetchImpl);
  }
}
