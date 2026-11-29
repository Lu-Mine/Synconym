import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { generateKeyPair, SignJWT } from 'jose';
import { WebSocket } from 'ws';
import { createDatabase } from '../../server/db.js';
import { createSynconymServer } from '../../server/index.js';
import { OIDC_SESSION_COOKIE, sealPayload } from '../../server/oidc.js';

function openSocket(port, cookie = '') {
  const headers = cookie ? { Cookie: cookie } : undefined;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    const idx = waiters.findIndex((w) => w.predicate(msg));
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      w.resolve(msg);
    } else {
      queue.push(msg);
    }
  });
  ws.next = (predicate = () => true, timeoutMs = 4000) => {
    const idx = queue.findIndex(predicate);
    if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wIdx = waiters.findIndex((w) => w.resolve === resolve);
        if (wIdx !== -1) waiters.splice(wIdx, 1);
        reject(new Error('WebSocket message timeout'));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (msg) => { clearTimeout(timer); resolve(msg); }
      });
    });
  };
  return once(ws, 'open').then(() => ws);
}

test('Synconym 支持可选 xLumi ID 关联、跨设备找回 UID、显式解绑与 Back-Channel Logout 吊销', async (t) => {
  const db = createDatabase(':memory:');
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const sessionSecret = '{{SECRET_3a6y63s2}}';
  const issuer = 'https://id.xlumi.cn';
  const clientId = 'synconym';

  const { server } = createSynconymServer({
    db,
    publicUrl: 'https://syn.xlumi.cn',
    oidc: {
      enabled: true,
      issuer,
      clientId,
      clientSecret: sessionSecret,
      sessionSecret,
      verifyJwt: async (token) => {
        const { jwtVerify } = await import('jose');
        return jwtVerify(token, publicKey, { issuer, audience: clientId });
      }
    }
  });
  t.after(() => server.close());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address();

  const lumiSub = 'user_lumi_001';
  const sessionCookie = `${OIDC_SESSION_COOKIE}=${encodeURIComponent(sealPayload({
    sub: lumiSub,
    name: 'Lumine',
    username: 'lumine',
    email: 'lumine@xlumi.cn',
    sessionVersion: 1,
    issuedAt: Date.now()
  }, sessionSecret))}`;

  // 1. 匿名游玩不影响正常开房/建号，且带 Cookie 握手自动关联 uid
  const ws1 = await openSocket(port, sessionCookie);
  ws1.send(JSON.stringify({ type: 'hello' }));
  const hello1 = await ws1.next((m) => m.type === 'hello');
  const state1 = await ws1.next((m) => m.type === 'state');
  assert.equal(state1.lumi.enabled, true);
  assert.equal(state1.lumi.user.sub, lumiSub);
  const uid1 = hello1.uid;
  assert.equal(db.isUidLinkedToLumi(lumiSub, uid1), true);
  assert.equal(db.hasOwner(uid1), true);

  // 查看档案可见 xLumi ID 关联状态
  ws1.send(JSON.stringify({ type: 'openProfile', page: 1 }));
  const prof1 = await ws1.next((m) => m.type === 'profile');
  assert.equal(prof1.profile.lumi.linked, true);
  assert.equal(prof1.profile.lumi.identities.length, 1);
  assert.equal(prof1.profile.lumi.identities[0].uid, uid1);
  ws1.close();
  await new Promise((r) => setTimeout(r, 30));

  // 2. 换新浏览器（无 localStorage uid/credential），仅凭 xLumi ID Cookie 自动找回 uid1
  const ws2 = await openSocket(port, sessionCookie);
  ws2.send(JSON.stringify({ type: 'hello' }));
  const hello2 = await ws2.next((m) => m.type === 'hello');
  await ws2.next((m) => m.type === 'state');
  assert.equal(hello2.uid, uid1);
  assert.ok(hello2.credential);

  // 3. 显式解绑后刷新不自动重绑，且可重新绑定
  ws2.send(JSON.stringify({ type: 'lumiUnlink' }));
  const profUnlinked = await ws2.next((m) => m.type === 'profile');
  assert.equal(profUnlinked.profile.lumi.linked, false);
  assert.equal(db.isUidLinkedToLumi(lumiSub, uid1), false);
  ws2.close();
  await new Promise((r) => setTimeout(r, 30));

  const ws3 = await openSocket(port, sessionCookie);
  ws3.send(JSON.stringify({ type: 'hello', uid: uid1, credential: hello2.credential }));
  await ws3.next((m) => m.type === 'hello');
  await ws3.next((m) => m.type === 'state');
  assert.equal(db.isUidLinkedToLumi(lumiSub, uid1), false);

  ws3.send(JSON.stringify({ type: 'lumiLink' }));
  const profRelinked = await ws3.next((m) => m.type === 'profile');
  assert.equal(profRelinked.profile.lumi.linked, true);

  // 4. Back-Channel Logout 签名校验与吊销
  const sessionResBefore = await fetch(`http://127.0.0.1:${port}/api/auth/session`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal((await sessionResBefore.json()).authenticated, true);

  const logoutJwt = await new SignJWT({
    events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    session_version: 2
  })
    .setProtectedHeader({ alg: 'RS256', typ: 'logout+jwt' })
    .setIssuer(issuer)
    .setSubject(lumiSub)
    .setAudience(clientId)
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(privateKey);

  const bcRes = await fetch(`http://127.0.0.1:${port}/api/auth/backchannel-logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ logout_token: logoutJwt }).toString()
  });
  assert.equal(bcRes.status, 200);

  // 活跃 WS 的 lumi 状态即刻清空，旧 Cookie 失效
  const stateAfterLogout = await ws3.next((m) => m.type === 'state');
  assert.equal(stateAfterLogout.lumi.user, null);

  const sessionResAfter = await fetch(`http://127.0.0.1:${port}/api/auth/session`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal((await sessionResAfter.json()).authenticated, false);
  ws3.close();
});
