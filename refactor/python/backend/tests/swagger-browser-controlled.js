// Browser fault injection complements, never replaces, swagger-browser.js real-auth core.
async (page) => {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const base = page.url().replace(/\/docs.*$/, ''); const passed = [];
  await page.reload(); await page.getByRole('button', { name: 'Authorize', exact: true }).waitFor();
  await page.evaluate(() => {
    window.task04 = { original: window.fetch, pending: [], mode: 'pending' };
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/api/v1/auth/login')) return window.task04.original(url, options);
      return new Promise((resolve, reject) => window.task04.pending.push({ resolve, reject, signal: options.signal }));
    };
  });
  const panel = page.locator('.weknora-auth');
  const open = async () => { if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Authorize', exact: true }).click(); };
  const close = async () => { await panel.getByRole('button', { name: '关闭', exact: true }).click(); await panel.waitFor({ state: 'hidden' }); };
  const submit = async () => { await panel.getByLabel('邮箱', { exact: true }).fill('controlled@example.com'); await panel.getByLabel('密码', { exact: true }).fill('Synthetic-only-test8'); await panel.getByRole('button', { name: '登录并授权', exact: true }).click(); };
  const reset = async () => {
    await page.evaluate(() => { ui.getSystem().authActions.logout(['BearerAuth']); window.task04.pending = []; });
    await open();
  };
  await open();
  await panel.getByLabel('邮箱', { exact: true }).fill('controlled@example.com'); await panel.getByLabel('密码', { exact: true }).fill('Synthetic-only-test8');
  await panel.locator('form').first().evaluate(form => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  check(await page.evaluate(() => window.task04.pending.length) === 1, 'browser duplicate submit');
  check(await panel.getByLabel('密码', { exact: true }).inputValue() === '', 'browser immediate password cleanup');
  await close();
  await page.evaluate(() => window.task04.pending[0].resolve({ status: 200, json: async () => ({ success: true, token: 'SYNTHETIC_OLD' }) }));
  await open(); check(await panel.getByRole('button', { name: '登录并授权', exact: true }).isVisible(), 'close late authorized');
  passed.push('C01 synchronous double-submit single request; close ignores late browser success');
  for (const outcome of ['success', 'failure', 'json']) {
    await reset(); await submit();
    if (outcome === 'json') await page.evaluate(() => window.task04.pending[0].resolve({ status: 200, json: () => new Promise(resolve => window.task04.jsonResolve = resolve) }));
    await close(); await open(); await submit();
    await page.evaluate(outcome => {
      if (outcome === 'success') window.task04.pending[0].resolve({ status: 200, json: async () => ({ success: true, token: 'SYNTHETIC_OLD' }) });
      else if (outcome === 'failure') window.task04.pending[0].reject(Error('PRIVATE_RESPONSE'));
      else window.task04.jsonResolve({ success: true, token: 'SYNTHETIC_OLD' });
    }, outcome);
    check(await panel.getByRole('button', { name: '登录中…', exact: true }).isDisabled(), 'old finally changed newer busy');
    check(await page.evaluate(() => !window.task04.pending[1].signal.aborted), 'old finally aborted new controller');
    await page.evaluate(() => window.task04.pending[1].resolve({ status: 200, json: async () => ({ success: true, token: 'SYNTHETIC_NEW' }) }));
    await panel.getByText('已授权（BearerAuth）', { exact: true }).waitFor();
    check(await page.evaluate(() => ui.getSystem().authSelectors.authorized().getIn(['BearerAuth', 'value']) === 'SYNTHETIC_NEW'), 'old result overwrote identity');
    passed.push(`C02-${outcome} old result and finally isolated from new browser login`);
  }
  for (const action of ['authorize', 'logout']) {
    await reset(); await submit();
    await page.evaluate(action => {
      const system = ui.getSystem();
      if (action === 'authorize') system.authActions.authorize({ BearerAuth: { name: 'BearerAuth', schema: { type: 'http', scheme: 'bearer' }, value: 'SYNTHETIC_EXTERNAL' } });
      else system.authActions.logout(['BearerAuth']);
      window.task04.pending[0].resolve({ status: 200, json: async () => ({ success: true, token: 'SYNTHETIC_OLD' }) });
    }, action);
    check(await page.evaluate(action => {
      const auth = ui.getSystem().authSelectors.authorized().getIn(['BearerAuth', 'value']);
      return action === 'authorize' ? auth === 'SYNTHETIC_EXTERNAL' : !auth;
    }, action), 'external action overwritten');
    passed.push(`C03-${action} external browser action isolates pending response`);
  }
  for (const fault of ['access_token', 'missing', 'false', 'whitespace', 'nonJSON', '401', '503']) {
    await reset(); await submit();
    await page.evaluate(fault => {
      const payloads = { access_token: { success: true, access_token: 'SYNTHETIC' }, missing: { success: true }, false: { success: false, token: 'SYNTHETIC' }, whitespace: { success: true, token: 'a b' } };
      const status = /^\d+$/.test(fault) ? Number(fault) : 200;
      window.task04.pending[0].resolve({ status, json: async () => { if (fault === 'nonJSON') throw Error('PRIVATE'); return payloads[fault] || { message: 'PRIVATE' }; } });
    }, fault);
    await panel.getByRole('button', { name: '登录并授权', exact: true }).waitFor();
    check(await page.evaluate(() => !ui.getSystem().authSelectors.authorized().get('BearerAuth')), 'malformed browser success accepted');
    const text = await panel.innerText(); check(!text.includes('PRIVATE') && /错误|异常|不可用/.test(text), 'unsafe feedback');
    passed.push(`C04-${fault} browser contract rejected safely`);
  }
  await reset(); const began = Date.now(); await submit();
  await panel.getByText('登录等待超时，请稍后重试。服务器可能已建立会话。', { exact: true }).waitFor({ timeout: 15000 });
  check(Date.now() - began >= 10000, 'timeout not actual ten seconds');
  check(await page.evaluate(() => window.task04.pending[0].signal.aborted), 'timeout not aborted');
  await page.evaluate(() => window.task04.pending[0].resolve({ status: 200, json: async () => ({ success: true, token: 'SYNTHETIC_LATE' }) }));
  check(await page.evaluate(() => !ui.getSystem().authSelectors.authorized().get('BearerAuth')), 'timeout late authorized');
  passed.push('C05 actual browser ten-second timeout, signal abort and late success rejection');
  await page.evaluate(() => { window.fetch = window.task04.original; delete window.task04; });
  await close();
  const redirect = async route => route.fulfill({ status: 307, headers: { location: base + '/test-only/redirect-destination' }, body: '' });
  await page.route('**/api/v1/auth/login', redirect);
  await open(); await submit();
  await panel.getByText('登录未完成，请检查网络或稍后重试。', { exact: true }).waitFor();
  const hits = await page.request.get(base + '/test-only/redirect-hits');
  check((await hits.json()).count === 0, 'redirect destination received credentials');
  await page.unroute('**/api/v1/auth/login', redirect);
  passed.push('C06 browser redirect:error prevents real owned destination credential hit (zero)');
  await close();
  return { passed, groups: passed.length, layer: 'controlled-browser-network-and-concurrency', syntheticTokensOnly: true };
}
