import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { createDatabase } from '../../server/db.js';
import { createSynconymServer } from '../../server/index.js';
import { OIDC_SESSION_COOKIE, OIDC_STATE_COOKIE, createOidcController, sealPayload, unsealPayload } from '../../server/oidc.js';

const PICTURE = 'https://id.xlumi.cn/api/avatars/u_0123456789abcdef';
const SESSION_SECRET = '{{SECRET_3a6y63s2}}';

// 假 IdP：token 只回两张票，userinfo 带照片地址。
async function startIdp(userinfo) {
  const server = createServer((request, response) => {
    const body = request.url.startsWith('/api/auth/oauth2/token')
      ? { id_token: 'id-token', access_token: 'access-token', token_type: 'Bearer' }
      : userinfo;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { server, issuer: `http://127.0.0.1:${server.address().port}` };
}

// 走一遍回调：只关心写回的会话票据里有没有照片。
async function runCallback(userinfo, claims = { sub: 'user_lumi_001' }) {
  const idp = await startIdp(userinfo);
  try {
    const oidc = createOidcController({
      issuer: idp.issuer, clientId: 'synconym', clientSecret: SESSION_SECRET, sessionSecret: SESSION_SECRET,
      publicUrl: 'https://syn.xlumi.cn',
      verifyJwt: async () => ({ payload: claims, protectedHeader: { alg: 'RS256' } })
    });
    const state = 'state-abc';
    const stateCookie = sealPayload({ state, codeVerifier: 'verifier', redirectTo: '/?me', exp: Date.now() + 60_000 }, SESSION_SECRET);
    const request = {
      method: 'GET',
      headers: { cookie: `${OIDC_STATE_COOKIE}=${encodeURIComponent(stateCookie)}`, host: 'syn.xlumi.cn' }
    };
    const headers = {};
    const response = {
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      writeHead(status, extra = {}) {
        for (const [name, value] of Object.entries(extra)) if (name !== 'Set-Cookie') headers[name.toLowerCase()] = value;
        this.status = status;
        this.cookies = [].concat(extra['Set-Cookie'] ?? []);
      },
      end() {}
    };
    const handled = await oidc.handleHttp(request, response, {
      pathname: '/api/auth/callback/xlumi',
      searchParams: new URLSearchParams({ code: 'code-1', state }),
      db: createDatabase(':memory:')
    });
    assert.equal(handled, true);
    const cookie = response.cookies.find((value) => value.startsWith(`${OIDC_SESSION_COOKIE}=`));
    assert.ok(cookie, '回调要写回会话票据');
    const sealed = decodeURIComponent(cookie.split(';')[0].slice(OIDC_SESSION_COOKIE.length + 1));
    return unsealPayload(sealed, SESSION_SECRET);
  } finally {
    idp.server.close();
  }
}

test('回调把 userinfo 的照片地址写进会话，id_token 兜底，非字符串直接丢掉', async () => {
  const fromUserinfo = await runCallback({ sub: 'user_lumi_001', name: 'Lumine', picture: PICTURE }, { sub: 'user_lumi_001', picture: 'https://id.xlumi.cn/ignored' });
  assert.equal(fromUserinfo.picture, PICTURE);

  const fromToken = await runCallback({ sub: 'user_lumi_001', name: 'Lumine' }, { sub: 'user_lumi_001', picture: PICTURE });
  assert.equal(fromToken.picture, PICTURE);

  const broken = await runCallback({ sub: 'user_lumi_001', picture: { url: PICTURE } }, { sub: 'user_lumi_001' });
  assert.equal(broken.picture, null);

  const empty = await runCallback({ sub: 'user_lumi_001', picture: '   ' }, { sub: 'user_lumi_001' });
  assert.equal(empty.picture, null);
});

function openSocket(port, cookie) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: cookie } });
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    const idx = waiters.findIndex((w) => w.predicate(msg));
    if (idx !== -1) waiters.splice(idx, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  ws.next = (predicate = () => true, timeoutMs = 4000) => {
    const idx = queue.findIndex(predicate);
    if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), timeoutMs);
      waiters.push({ predicate, resolve: (msg) => { clearTimeout(timer); resolve(msg); } });
    });
  };
  return once(ws, 'open').then(() => ws);
}

test('照片从登录一路带到房间玩家、房间快照与档案里的同局玩家', async (t) => {
  const db = createDatabase(':memory:');
  const { server } = createSynconymServer({
    db, publicUrl: 'https://syn.xlumi.cn',
    oidc: { enabled: true, issuer: 'https://id.xlumi.cn', clientId: 'synconym', clientSecret: SESSION_SECRET, sessionSecret: SESSION_SECRET }
  });
  t.after(() => server.close());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address();
  const cookieFor = (sub, picture) => `${OIDC_SESSION_COOKIE}=${encodeURIComponent(sealPayload({
    sub, name: 'Lumine', username: 'lumine', picture, sessionVersion: 1, issuedAt: Date.now()
  }, SESSION_SECRET))}`;

  const ws1 = await openSocket(port, cookieFor('user_lumi_001', PICTURE));
  ws1.send(JSON.stringify({ type: 'hello' }));
  const hello1 = await ws1.next((m) => m.type === 'hello');
  const state1 = await ws1.next((m) => m.type === 'state');
  assert.equal(state1.user.picture, PICTURE);
  assert.equal(db.getPlayer(hello1.uid).picture, PICTURE);

  ws1.send(JSON.stringify({ type: 'createRoom' }));
  const room1 = await ws1.next((m) => m.type === 'state' && m.room);
  assert.equal(room1.room.players[0].picture, PICTURE);

  // 另一个没照片的玩家加入，房间里两个人都按自己的实际情况带 picture。
  const ws2 = await openSocket(port, cookieFor('user_lumi_002', null));
  ws2.send(JSON.stringify({ type: 'hello' }));
  const hello2 = await ws2.next((m) => m.type === 'hello');
  await ws2.next((m) => m.type === 'state');
  ws2.send(JSON.stringify({ type: 'joinRoom', code: room1.room.code }));
  const joined = await ws2.next((m) => m.type === 'state' && m.room?.players.length === 2);
  const byUid = new Map(joined.room.players.map((player) => [player.uid, player]));
  assert.equal(byUid.get(hello1.uid).picture, PICTURE);
  // 没有照片的玩家不带这个字段，回落字母头像。
  assert.equal(byUid.get(hello2.uid).picture, undefined);

  // 一局打完后，档案里的「同局玩家」沿用对方当前的照片。
  db.saveMatch({
    id: 'm9', roomCode: '99999', mode: 'free', themeId: null, maxRounds: 4, totalRounds: 1,
    convergedRound: null, outcome: 'none', startedAt: 1, endedAt: 2,
    players: [{ uid: hello1.uid, seat: 0, name: '甲' }, { uid: hello2.uid, seat: 1, name: '乙' }],
    rounds: []
  });
  ws2.send(JSON.stringify({ type: 'openProfile', page: 1 }));
  const profile = await ws2.next((m) => m.type === 'profile');
  assert.deepEqual(profile.profile.matches[0].players, [{ name: '甲', picture: PICTURE }]);

  ws1.close();
  ws2.close();
});
