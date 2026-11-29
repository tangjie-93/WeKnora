// Native node:test contracts for the shipped browser plugin, without framework dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/api/static/swagger_auth.js', import.meta.url), 'utf8');
class MapStub {
  constructor(values = {}) { this.values = values; }
  get(key) { return this.values[key]; }
  set(key, value) { return new MapStub({ ...this.values, [key]: value }); }
  delete(key) { const values = { ...this.values }; delete values[key]; return new MapStub(values); }
  map(callback) { return new MapStub(Object.fromEntries(Object.entries(this.values).map(([k, v]) => [k, callback(v, k)]))); }
  toJS() { return { ...this.values }; }
  get size() { return Object.keys(this.values).length; }
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const response = (payload, status = 200) => ({ status, json: async () => payload });
const good = token => response({ success: true, token, refresh_token: 'UNUSED_REFRESH_CANARY' });
const event = { preventDefault() {} };
function harness({ fetch, loginUrl = '/sandbox/api/v1/auth/login', realTimer = false } = {}) {
  const calls = [], timers = new Map(); let id = 0, authorized = new MapStub();
  class Component { constructor(props) { this.props = props; } setState(patch) { this.state = { ...this.state, ...patch }; } }
  const React = { Component, Fragment: Symbol('Fragment'), createElement: (type, props, ...children) => ({ type, props, children }) };
  const window = { location: { origin: 'http://localhost:9999' },
    fetch: (...args) => { calls.push(args); return fetch(...args); },
    setTimeout: realTimer ? setTimeout : (fn, delay) => { timers.set(++id, { fn, delay }); return id; },
    clearTimeout: realTimer ? clearTimeout : key => timers.delete(key) };
  vm.runInNewContext(source, { window, URL, AbortController, TextEncoder });
  const plugin = window.WeKnoraSwaggerAuthPlugin({ loginUrl })({ React });
  const authActions = {};
  const originals = {
    authorize: payload => { authorized = new MapStub({ ...authorized.values, ...payload }); return payload; },
    logout: names => { for (const name of names) authorized = authorized.delete(name); return names; },
    showDefinitions: value => value
  };
  for (const [key, original] of Object.entries(originals)) authActions[key] = plugin.statePlugins.auth.wrapActions[key](original);
  const props = { definitions: new MapStub({ BearerAuth: new MapStub({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }) }),
    authActions, authSelectors: { authorized: () => authorized } };
  const Wrapper = plugin.wrapComponents.auths(() => null);
  const View = Wrapper(props).children[0].type;
  const view = new View(props); view.componentDidMount();
  view.email = { value: 'owned@example.com' }; view.password = { value: '' }; view.manualToken = { value: '' };
  const start = (password = '  Password-no-trim-8  ') => { view.password.value = password; return view.submit(event); };
  return { plugin, props, view, calls, timers, start, authActions, token: () => authorized.get('BearerAuth')?.value,
    close: () => authActions.showDefinitions(false), cleanup: () => view.componentWillUnmount() };
}

test('strict same-origin JSON login, immediate secret clearing, raw access-only authorization', async () => {
  const pending = deferred(); const h = harness({ fetch: () => pending.promise });
  const run = h.start();
  assert.equal(h.view.password.value, ''); assert.equal(h.view.busy, true);
  const [url, options] = h.calls[0];
  assert.equal(url, 'http://localhost:9999/sandbox/api/v1/auth/login');
  assert.deepEqual(JSON.parse(options.body), { email: 'owned@example.com', password: '  Password-no-trim-8  ' });
  for (const [key, value] of Object.entries({ method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store' })) assert.equal(options[key], value);
  assert.deepEqual(Object.keys(options.headers), ['Content-Type']);
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal([...h.timers.values()][0].delay, 10000);
  pending.resolve(good('raw.access.token')); await run;
  assert.equal(h.token(), 'raw.access.token'); assert.equal(h.view.busy, false);
  assert(!JSON.stringify(h.view.state).includes('UNUSED_REFRESH_CANARY'));
  assert(!JSON.stringify(h.props.authSelectors.authorized().toJS()).includes('UNUSED_REFRESH_CANARY'));
  h.close(); assert.equal(h.token(), 'raw.access.token'); h.cleanup();
});

test('synchronous duplicate submit calls fetch exactly once before React batching', async () => {
  const pending = deferred(); const h = harness({ fetch: () => pending.promise });
  h.view.setState = () => {}; // Simulate no synchronous React state updates.
  const first = h.start(); const second = h.start();
  assert.equal(h.calls.length, 1); pending.resolve(good('first')); await Promise.all([first, second]); h.cleanup();
});

for (const payload of [null, {}, { success: false, token: 'x' }, { success: 1, token: 'x' },
  { success: true, access_token: 'not-a-login-token' }, { success: true, token: '' },
  { success: true, token: 123 }, { success: true, token: 'a b' }, { success: true, token: 'a\u0000b' },
  { success: true, token: 'a'.repeat(4097) }, { success: true, token: '界'.repeat(1366) }]) {
  test(`reject malformed 200 contract ${JSON.stringify(payload)?.slice(0, 65)}`, async () => {
    const h = harness({ fetch: async () => response(payload) }); await h.start();
    assert.equal(h.token(), undefined); assert.equal(h.view.state.message, '登录响应异常，请稍后重试。'); h.cleanup();
  });
}
for (const token of ['a'.repeat(4096), '界'.repeat(1365)]) {
  test(`token UTF-8 valid boundary ${Buffer.byteLength(token)}`, async () => {
    const h = harness({ fetch: async () => good(token) }); await h.start(); assert.equal(h.token(), token); h.cleanup();
  });
}
for (const [status, message] of [[400, '输入不合法'], [401, '邮箱或密码错误'], [403, '当前账户无法授权'],
  [429, '请求过多'], [500, '登录服务暂不可用'], [503, '登录服务暂不可用'], [201, '登录响应异常'], [413, '登录响应异常']]) {
  test(`status ${status} emits only fixed safe feedback`, async () => {
    const h = harness({ fetch: async () => ({ status, json: () => { throw Error('SECRET_SERVER_RESPONSE'); } }) });
    await h.start(); assert(h.view.state.message.startsWith(message)); assert(!h.view.state.message.includes('SECRET')); assert.equal(h.token(), undefined); h.cleanup();
  });
}
test('non-JSON and network/redirect errors cannot expose upstream text', async () => {
  for (const fetch of [async () => ({ status: 200, json: async () => { throw Error('PRIVATE'); } }), async () => { throw Error('PRIVATE'); }]) {
    const h = harness({ fetch }); await h.start(); assert(h.view.state.message); assert(!h.view.state.message.includes('PRIVATE')); assert.equal(h.token(), undefined); h.cleanup();
  }
});
for (const loginUrl of ['https://evil.invalid/api/v1/auth/login', '//evil.invalid/x', '/api/v1/auth/login?x=1',
  '/api/v1/auth/login#x', '/foo/../api/v1/auth/login', '/\\evil.invalid/x']) {
  test(`reject unsafe endpoint ${loginUrl} before sending credentials`, async () => {
    const h = harness({ fetch: async () => good('forbidden'), loginUrl }); await h.start(); assert.equal(h.calls.length, 0); assert.equal(h.token(), undefined); h.cleanup();
  });
}
for (const outcome of ['success', 'failure', 'json']) {
  test(`closed old ${outcome}/finally cannot change new request busy/controller/identity`, async () => {
    const old = deferred(), newer = deferred(), json = deferred(); let count = 0;
    const h = harness({ fetch: () => ++count === 1 ? old.promise : newer.promise });
    const first = h.start();
    if (outcome === 'json') { old.resolve({ status: 200, json: () => json.promise }); await Promise.resolve(); }
    h.close(); assert.equal(h.calls[0][1].signal.aborted, true);
    h.view.password.value = 'new-password'; const second = h.view.submit(event);
    if (outcome === 'success') old.resolve(good('OLD'));
    else if (outcome === 'failure') old.reject(Error('OLD_PRIVATE'));
    else json.resolve({ success: true, token: 'OLD' });
    await first;
    assert.equal(h.token(), undefined); assert.equal(h.view.busy, true); assert.equal(h.view.state.message, '');
    assert.equal(h.calls[1][1].signal.aborted, false); assert.equal(h.timers.size, 1);
    newer.resolve(good('NEW')); await second; assert.equal(h.token(), 'NEW'); h.cleanup();
  });
}
for (const action of ['authorize', 'logout', 'unmount']) {
  test(`external ${action} invalidates pending success even when fetch ignores abort`, async () => {
    const pending = deferred(); const h = harness({ fetch: () => pending.promise }); const run = h.start();
    if (action === 'authorize') h.authActions.authorize({ BearerAuth: { value: 'EXTERNAL' } });
    if (action === 'logout') h.authActions.logout(['BearerAuth']);
    if (action === 'unmount') h.view.componentWillUnmount();
    pending.resolve(good('OLD')); await run;
    assert.equal(h.token(), action === 'authorize' ? 'EXTERNAL' : undefined); assert.equal(h.timers.size, 0); h.cleanup();
  });
}
test('manual raw token, forbidden prefix/control/UTF8, cleanup and local revoke', () => {
  const h = harness({ fetch: async () => good('unused') });
  for (const token of ['Bearer abc', 'bearer', 'a b', '\u0001', '界'.repeat(1366), '']) {
    h.view.manualToken.value = token; h.view.submitManual(event); assert.equal(h.token(), undefined); assert.equal(h.view.manualToken.value, '');
  }
  h.view.manualToken.value = 'MANUAL'; h.view.submitManual(event); assert.equal(h.token(), 'MANUAL');
  h.view.revoke(); assert.equal(h.token(), undefined); assert.equal(h.calls.length, 0); h.cleanup();
});
test('both snippet wrappers redact cloned plain and immutable headers without changing wire', () => {
  const h = harness({ fetch: async () => good('unused') });
  for (const name of ['curl', 'RequestSnippets']) {
    const original = () => null; const wrapped = h.plugin.wrapComponents[name](original);
    const plain = { url: '/me', headers: { aUtHoRiZaTiOn: 'Bearer PRIVATE', Accept: 'application/json' } };
    const displayed = wrapped({ request: plain, other: 1 });
    assert.equal(displayed.type, original); assert.equal(displayed.props.other, 1);
    assert.equal(displayed.props.request.headers.aUtHoRiZaTiOn, 'Bearer [redacted]');
    assert.equal(plain.headers.aUtHoRiZaTiOn, 'Bearer PRIVATE');
    assert.notEqual(plain.headers, displayed.props.request.headers);
    const wire = new MapStub({ headers: new MapStub({ AUTHORIZATION: 'Bearer PRIVATE', Other: 'kept' }) });
    const safe = wrapped({ request: wire }).props.request;
    assert.equal(safe.get('headers').get('AUTHORIZATION'), 'Bearer [redacted]');
    assert.equal(safe.get('headers').get('Other'), 'kept'); assert.equal(wire.get('headers').get('AUTHORIZATION'), 'Bearer PRIVATE');
    assert.equal(wrapped({ request: null }).props.request, null);
  }
  h.cleanup();
});
test('non-Bearer definitions and unrelated auth actions keep native behavior', () => {
  const h = harness({ fetch: async () => good('unused') }); const original = () => null;
  for (const definitions of [new MapStub(), new MapStub({ BearerAuth: new MapStub({ type: 'oauth2' }) })]) {
    assert.equal(h.plugin.wrapComponents.auths(original)({ definitions }).type, original);
  }
  h.authActions.authorize({ Other: { value: 'other' } });
  h.view.password.value = 'preserved'; assert.equal(h.authActions.showDefinitions(true), true);
  assert.equal(h.view.password.value, 'preserved');
  h.authActions.logout(['Other']); assert.equal(h.view.password.value, 'preserved');
  h.close(); assert.equal(h.view.password.value, ''); h.cleanup();
});
test('actual ten-second timeout aborts and ignores late success', async () => {
  const pending = deferred(); const h = harness({ fetch: () => pending.promise, realTimer: true });
  const began = Date.now(), run = h.start();
  await new Promise(resolve => setTimeout(resolve, 10100));
  assert(Date.now() - began >= 10000); assert.equal(h.calls[0][1].signal.aborted, true);
  assert.equal(h.view.busy, false); assert(h.view.state.message.includes('服务器可能已建立会话'));
  pending.resolve(good('LATE')); await run; assert.equal(h.token(), undefined); h.cleanup();
});
