import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { Problem } from '../shared/contracts.js';

export const openAiIssuer = 'https://auth.openai.com';

export function openAiIdentity(request: typeof fetch) {
  const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', openAiIssuer), {
    [customFetch]: (url, options) => request(url, { ...options, redirect: 'error' }),
    timeoutDuration: 10_000,
  });
  return async (idToken: string, clientId: string, nonce: string) => {
    try {
      const { payload } = await jwtVerify(idToken, keys, {
        issuer: openAiIssuer, audience: clientId, algorithms: ['RS256'],
        requiredClaims: ['sub', 'exp', 'iat', 'nonce'], clockTolerance: 5,
      });
      if (payload.nonce !== nonce || typeof payload.sub !== 'string' || !payload.sub ||
          (payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== clientId) throw Error();
      const label = typeof payload.email === 'string' ? payload.email : typeof payload.name === 'string' ? payload.name : 'ChatGPT';
      return { subject: payload.sub, label: label.slice(0, 254) };
    } catch { throw new Problem(401, 'chatgpt_identity'); }
  };
}
