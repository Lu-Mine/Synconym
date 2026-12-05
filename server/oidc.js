import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export const OIDC_SESSION_COOKIE = 'sy_lumi_session';
export const OIDC_STATE_COOKIE = 'sy_oidc_state';
const BACKCHANNEL_EVENT_URI = 'http://schemas.openid.net/event/backchannel-logout';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 14;
const STATE_MAX_AGE_SEC = 900;
const CALLBACK_CACHE_TTL_MS = 30_000;

function deriveKey(secret) {
  return crypto.createHash('sha256').update(`synconym-lumi:${secret}`).digest();
}

export function sealPayload(payload, secret) {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

export function unsealPayload(token, secret) {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const result = {};
  if (typeof header !== 'string' || !header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!name) continue;
    try { result[name] = decodeURIComponent(val); } catch { result[name] = val; }
  }
  return result;
}

function serializeCookie(name, value, { maxAge, secure = false, httpOnly = true, sameSite = 'Lax', path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (typeof maxAge === 'number') parts.push(`Max-Age=${maxAge}`);
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function sanitizeRedirectTo(raw, fallback = '/?me') {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback;
  return trimmed;
}

function readBodyText(request, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

export function createOidcController(overrides = {}) {
  const issuer = String(overrides.issuer || process.env.XLUMI_ID_ISSUER || 'https://id.xlumi.cn').replace(/\/+$/, '');
  const clientId = String(overrides.clientId || process.env.XLUMI_ID_CLIENT_ID || 'synconym').trim();
  const clientSecret = String(overrides.clientSecret ?? process.env.XLUMI_ID_CLIENT_SECRET ?? '').trim();
  const sessionSecret = String(overrides.sessionSecret ?? (process.env.SYNCONYM_SESSION_SECRET || clientSecret)).trim();
  const publicUrl = String(overrides.publicUrl ?? process.env.PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  const enabled = typeof overrides.enabled === 'boolean'
    ? overrides.enabled
    : Boolean(clientId && clientSecret && sessionSecret);

  let jwksSet = null;
  const callbackInflight = new Map();
  const callbackCompleted = new Map();
  const getJwks = () => {
    if (overrides.jwks) return overrides.jwks;
    if (!jwksSet) jwksSet = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    return jwksSet;
  };

  const resolveOrigin = (request) => {
    if (publicUrl) return publicUrl;
    const proto = String(request.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = String(request.headers['x-forwarded-host'] || request.headers.host || 'localhost:3200').split(',')[0].trim();
    return `${proto}://${host}`;
  };

  const isSecure = (request) => resolveOrigin(request).startsWith('https://');

  const verifyJwtToken = async (token, options = {}) => {
    if (typeof overrides.verifyJwt === 'function') {
      return overrides.verifyJwt(token, options);
    }
    return jwtVerify(token, getJwks(), { issuer, audience: clientId, ...options });
  };

  const exchangeCode = async ({ code, codeVerifier, redirectUri }) => {
    if (typeof overrides.exchangeCode === 'function') {
      return overrides.exchangeCode({ code, codeVerifier, redirectUri });
    }
    const tokenRes = await fetch(`${issuer}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier
      }).toString(),
      signal: AbortSignal.timeout(8000)
    });
    if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status})`);
    const tokens = await tokenRes.json();
    if (!tokens?.id_token || !tokens?.access_token) throw new Error('Missing tokens');
    const { payload: claims } = await verifyJwtToken(tokens.id_token);

    let userinfo = {};
    const infoRes = await fetch(`${issuer}/api/auth/oauth2/userinfo`, {
      headers: { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(5000)
    });
    if (infoRes.ok) {
      const parsed = await infoRes.json().catch(() => null);
      if (parsed && typeof parsed === 'object') userinfo = parsed;
    } else if (infoRes.status === 401 || infoRes.status === 403) {
      throw new Error(`UserInfo denied (${infoRes.status})`);
    }

    const sub = String(userinfo.sub || claims.sub || '').trim();
    if (!sub) throw new Error('Missing sub claim');
    const usernameRaw = userinfo.preferred_username ?? userinfo.username ?? claims.preferred_username ?? claims.username;
    const nameRaw = userinfo.name ?? claims.name ?? usernameRaw ?? 'xLumi 用户';
    const svRaw = userinfo.session_version ?? claims.session_version;
    // 头像以 userinfo 为准，id_token 兜底；空串或非字符串一律当没有照片。
    const pictureRaw = userinfo.picture ?? claims.picture;
    return {
      sub,
      name: String(nameRaw || 'xLumi 用户'),
      username: typeof usernameRaw === 'string' && usernameRaw ? usernameRaw : null,
      email: typeof (userinfo.email ?? claims.email) === 'string' ? (userinfo.email ?? claims.email) : null,
      picture: typeof pictureRaw === 'string' && pictureRaw.trim() ? pictureRaw.trim() : null,
      sessionVersion: typeof svRaw === 'number' ? svRaw : 1,
      issuedAt: Date.now()
    };
  };

  const exchangeCodeIdempotent = async ({ state, code, codeVerifier, redirectUri }) => {
    const key = `${state}:${code}`;
    const now = Date.now();
    for (const [k, v] of callbackCompleted.entries()) {
      if (now - v.createdAt > CALLBACK_CACHE_TTL_MS) callbackCompleted.delete(k);
    }
    const hit = callbackCompleted.get(key);
    if (hit) return hit.session;
    const existing = callbackInflight.get(key);
    if (existing) return existing;
    const promise = exchangeCode({ code, codeVerifier, redirectUri })
      .then((session) => {
        callbackCompleted.set(key, { session, createdAt: Date.now() });
        return session;
      })
      .finally(() => {
        callbackInflight.delete(key);
      });
    callbackInflight.set(key, promise);
    return promise;
  };

  function resolveUserFromRequest(request, db) {
    if (!enabled || !sessionSecret) return null;
    const cookies = parseCookies(request?.headers?.cookie);
    const token = cookies[OIDC_SESSION_COOKIE];
    if (!token) return null;
    const session = unsealPayload(token, sessionSecret);
    if (!session || typeof session.sub !== 'string' || !session.sub) return null;
    const rev = db?.getLumiRevocation?.(session.sub);
    if (rev) {
      if ((session.issuedAt || 0) <= rev.revoked_before) return null;
      if ((session.sessionVersion || 1) < rev.session_version) return null;
    }
    return session;
  }

  async function handleHttp(request, response, { pathname, searchParams, db, onBackchannelLogout }) {
    if (!pathname.startsWith('/api/auth/')) return false;
    response.setHeader('Cache-Control', 'no-store');

    if (pathname === '/api/auth/session') {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET', 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'Method not allowed' }));
        return true;
      }
      const user = resolveUserFromRequest(request, db);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({
        enabled,
        issuer,
        authenticated: Boolean(user),
        user: user ? { sub: user.sub, name: user.name, username: user.username, email: user.email, picture: user.picture ?? null } : null
      }));
      return true;
    }

    if (pathname === '/api/auth/login') {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' });
        response.end();
        return true;
      }
      const origin = resolveOrigin(request);
      const redirectTo = sanitizeRedirectTo(searchParams.get('redirectTo'), '/?me');
      if (!enabled) {
        response.writeHead(302, { Location: redirectTo });
        response.end();
        return true;
      }
      const state = crypto.randomBytes(24).toString('base64url');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const authUrl = new URL(`${issuer}/api/auth/oauth2/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', `${origin}/api/auth/callback/xlumi`);
      authUrl.searchParams.set('scope', 'openid profile email');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      const sealedState = sealPayload({ state, codeVerifier, redirectTo, exp: Date.now() + STATE_MAX_AGE_SEC * 1000 }, sessionSecret);
      response.writeHead(302, {
        Location: authUrl.toString(),
        'Set-Cookie': serializeCookie(OIDC_STATE_COOKIE, sealedState, { maxAge: STATE_MAX_AGE_SEC, secure: isSecure(request) })
      });
      response.end();
      return true;
    }

    if (pathname === '/api/auth/callback/xlumi') {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' });
        response.end();
        return true;
      }
      const origin = resolveOrigin(request);
      if (!enabled) {
        response.writeHead(302, { Location: '/' });
        response.end();
        return true;
      }
      const cookies = parseCookies(request.headers.cookie);
      const stateCookie = cookies[OIDC_STATE_COOKIE];
      const stored = stateCookie ? unsealPayload(stateCookie, sessionSecret) : null;
      const redirectTo = sanitizeRedirectTo(stored?.redirectTo, '/?me');
      const clearState = serializeCookie(OIDC_STATE_COOKIE, '', { maxAge: 0, secure: isSecure(request) });

      const error = searchParams.get('error');
      const code = searchParams.get('code');
      const state = searchParams.get('state');
      if (error || !code || !state || !stored || stored.state !== state || Date.now() > stored.exp) {
        if (!error && code && state && !stored && resolveUserFromRequest(request, db)) {
          response.writeHead(302, { Location: redirectTo });
          response.end();
          return true;
        }
        response.writeHead(302, { Location: redirectTo, 'Set-Cookie': clearState });
        response.end();
        return true;
      }

      try {
        const session = await exchangeCodeIdempotent({
          state,
          code,
          codeVerifier: stored.codeVerifier,
          redirectUri: `${origin}/api/auth/callback/xlumi`
        });
        const sealedSession = sealPayload(session, sessionSecret);
        response.writeHead(302, {
          Location: redirectTo,
          'Set-Cookie': [
            clearState,
            serializeCookie(OIDC_SESSION_COOKIE, sealedSession, { maxAge: SESSION_MAX_AGE_SEC, secure: isSecure(request) })
          ]
        });
        response.end();
      } catch (err) {
        console.error('[synconym/oidc] Callback failed:', err instanceof Error ? err.message : String(err));
        response.writeHead(302, { Location: redirectTo, 'Set-Cookie': clearState });
        response.end();
      }
      return true;
    }

    if (pathname === '/api/auth/logout') {
      const clearCookies = [
        serializeCookie(OIDC_SESSION_COOKIE, '', { maxAge: 0, secure: isSecure(request) }),
        serializeCookie(OIDC_STATE_COOKIE, '', { maxAge: 0, secure: isSecure(request) })
      ];
      if (request.method === 'GET') {
        const redirectTo = sanitizeRedirectTo(searchParams.get('redirectTo'), '/?me');
        response.writeHead(302, { Location: redirectTo, 'Set-Cookie': clearCookies });
        response.end();
        return true;
      }
      if (request.method === 'POST') {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': clearCookies });
        response.end(JSON.stringify({ ok: true }));
        return true;
      }
      response.writeHead(405, { Allow: 'GET, POST' });
      response.end();
      return true;
    }

    if (pathname === '/api/auth/backchannel-logout') {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'Method not allowed' }));
        return true;
      }
      if (!enabled) {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ ok: true }));
        return true;
      }
      try {
        const raw = await readBodyText(request);
        const contentType = String(request.headers['content-type'] || '').toLowerCase();
        let logoutToken = '';
        if (contentType.includes('application/json')) {
          const parsed = JSON.parse(raw || '{}');
          if (typeof parsed?.logout_token === 'string') logoutToken = parsed.logout_token.trim();
        } else {
          logoutToken = new URLSearchParams(raw).get('logout_token')?.trim() || '';
        }
        if (!logoutToken) {
          response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'invalid_request' }));
          return true;
        }
        const { payload, protectedHeader } = await verifyJwtToken(logoutToken);
        if (protectedHeader?.typ && protectedHeader.typ !== 'logout+jwt') {
          throw new Error('Invalid typ');
        }
        const events = payload?.events;
        if (!events || typeof events[BACKCHANNEL_EVENT_URI] !== 'object') {
          throw new Error('Missing backchannel-logout event');
        }
        const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';
        if (!sub) throw new Error('Missing sub');
        const sessionVersion = typeof payload.session_version === 'number' ? payload.session_version : 0;
        db?.recordLumiRevocation?.(sub, sessionVersion, Date.now());
        onBackchannelLogout?.(sub);
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error('[synconym/oidc] Backchannel logout failed:', err instanceof Error ? err.message : String(err));
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'invalid_token' }));
      }
      return true;
    }

    return false;
  }

  return { enabled, issuer, clientId, resolveUserFromRequest, handleHttp };
}
