const studioApi = 'https://narrowsignal.top/v1/';

// Exercise the release client's fixed URL while keeping fixture traffic on loopback.
export function useStudioFixture(localOrigin) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    if (typeof url === 'string' && url.startsWith(studioApi)) {
      return originalFetch(localOrigin + '/v1/' + url.slice(studioApi.length), options);
    }
    return originalFetch(url, options);
  };
  return () => { globalThis.fetch = originalFetch; };
}
