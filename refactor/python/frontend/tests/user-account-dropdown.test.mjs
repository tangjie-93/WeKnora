// Narrow node:test coverage of the real menu script/template, with session/router isolated.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, beforeEach } from 'node:test';
import { ref } from 'vue';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';
import ts from 'typescript';

const file = new URL('../src/components/layout/UserAccountMenu.vue', import.meta.url);
const source = await readFile(file, 'utf8');
const { descriptor, errors } = parse(source, { filename: file.pathname });
assert.deepEqual(errors, []);
const directory = await mkdtemp(join(tmpdir(), 'weknora-account-menu-unit-'));
const state = { account: ref(), isLoggingOut: ref(false), calls: 0, destinations: [], action: async () => {} };
globalThis.__accountMenuTest = state;
let script = descriptor.scriptSetup.content
    .replace("import { useRouter } from 'vue-router';", 'const useRouter = () => ({ push: async path => { globalThis.__accountMenuTest.destinations.push(path); } });')
    .replace("import { useCurrentAccount, useSession } from '../../hooks/useSession';", `const useCurrentAccount = () => ({ account: globalThis.__accountMenuTest.account });
const useSession = () => ({ isLoggingOut: globalThis.__accountMenuTest.isLoggingOut, signOut: async () => { globalThis.__accountMenuTest.calls++; await globalThis.__accountMenuTest.action(); } });`)
    .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`);
script += '\nexport { username, avatarInitial, membershipRole, isBusy, openAccount, handleSignOut };';
await writeFile(join(directory, 'menu.mjs'), ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText);
const menu = await import(pathToFileURL(join(directory, 'menu.mjs')));
after(async () => { delete globalThis.__accountMenuTest; await rm(directory, { recursive: true }); });
const fixture = () => ({ user: { username: '测试用户', email: 'isolated@example.invalid', avatar: null, is_system_admin: true }, tenant: { id: 42, name: '测试空间' }, memberships: [{ tenant_id: 7, role: 'owner' }, { tenant_id: 42, role: 'member' }] });
beforeEach(() => { state.account.value = fixture(); state.isLoggingOut.value = false; state.calls = 0; state.destinations = []; state.action = async () => {}; });

test('real menu template and scoped teleported panel styles compile', async () => {
    const template = compileTemplate({ source: descriptor.template.content, filename: file.pathname, id: 'account-menu' });
    assert.deepEqual(template.errors, []);
    const style = await compileStyleAsync({ source: descriptor.styles[0].content, filename: file.pathname, id: 'data-v-account-menu', scoped: true, preprocessLang: 'less' });
    assert.deepEqual(style.errors, []);
    assert.match(style.code, /\.user-account-menu__panel\[data-v-account-menu\]/);
    assert.match(style.code, /calc\(100vw - 32px\)/);
    assert.match(descriptor.template.content, /<button[^>]*type="button"[^>]*:aria-label=/);
    assert.match(descriptor.template.content, /trigger="click"/);
    assert.doesNotMatch(descriptor.scriptSetup.content, /\b(?:interface|type)\s+\w+\s*[={]/);
    assert.doesNotMatch(source, /v-html|localStorage|fetch\(/);
});

test('identity follows verified account and current tenant, never system admin or first membership', () => {
    assert.equal(menu.username.value, '测试用户');
    assert.equal(menu.avatarInitial.value, '测');
    assert.equal(menu.membershipRole.value, '成员');
    for (const [role, label] of [['owner', '所有者'], ['admin', '管理员'], ['viewer', '只读成员'], ['custom', 'custom']]) {
        state.account.value.memberships[1].role = role;
        assert.equal(menu.membershipRole.value, label);
    }
    state.account.value.memberships = [{ tenant_id: 7, role: 'owner' }];
    assert.equal(menu.membershipRole.value, '无有效成员');
    state.account.value = undefined;
    assert.equal(menu.username.value, '正在确认账户');
    assert.equal(menu.avatarInitial.value, '?');
    assert.equal(menu.membershipRole.value, '无有效成员');
});

test('avatar fallback handles blank and Unicode names without fabricated identity', () => {
    state.account.value.user.username = '  🦊朋友';
    assert.equal(menu.avatarInitial.value, '🦊');
    state.account.value.user.username = '  ';
    assert.equal(menu.avatarInitial.value, '?');
});

test('account action preserves existing account route', async () => {
    await menu.openAccount();
    assert.deepEqual(state.destinations, ['/account']);
});

test('local guard blocks repeated logout before session busy state becomes true', async () => {
    let release;
    state.action = () => new Promise(resolve => { release = resolve; });
    const pending = menu.handleSignOut();
    assert.equal(menu.isBusy.value, true);
    await menu.handleSignOut();
    assert.equal(state.calls, 1);
    release(); await pending;
    assert.equal(menu.isBusy.value, false);
    state.isLoggingOut.value = true;
    await menu.handleSignOut();
    assert.equal(state.calls, 1);
});

test('logout rejection propagates and releases local guard for existing recovery', async () => {
    state.action = async () => { throw new Error('isolated rejection'); };
    await assert.rejects(menu.handleSignOut(), /isolated rejection/);
    assert.equal(menu.isBusy.value, false);
    state.action = async () => {};
    await menu.handleSignOut();
    assert.equal(state.calls, 2);
});

test('layout removes both account navigation duplicates and retains drawer/focus helpers', async () => {
    const layout = await readFile(new URL('../src/layouts/ProductLayout.vue', import.meta.url), 'utf8');
    assert.doesNotMatch(layout, /index="\/account"|\{ path: '\/account', label:/);
    assert.match(layout, /<UserAccountMenu\s*\/>/);
    for (const value of ['focusMainContent', 'restoreMenuFocus', 'signOutFromMenu', '/knowledge-bases', '/models', '/workbench/health', '/workbench/progress']) assert.ok(layout.includes(value));
    assert.match(layout, /activeMenu.value === '\/account' \? '个人 \/ 账户与空间'/);
});
