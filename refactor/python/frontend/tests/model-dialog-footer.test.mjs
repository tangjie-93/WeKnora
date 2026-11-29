import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';

const filename = new URL('../src/views/models/components/CreateModelDialog.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);
const template = descriptor.template.content;
const footer = template.match(/<template #footer>([\s\S]*?)<\/template>/)?.[1];
const form = template.match(/<el-form\s[^>]*>[\s\S]*?<\/el-form>/)?.[0];
const cancelCheck = '<el-button v-if="isChecking" native-type="button" @click="invalidate">取消接收检测</el-button>';
const check = '<el-button v-else native-type="button" :disabled="isBusy || isChanging || !canCreate || !selectedProvider || isLoading || !!loadError" @click="handleCheck">检测连接</el-button>';
const cancel = '<el-button native-type="button" @click="updateVisibility(false)">{{ isBusy ? \'关闭\' : \'取消\' }}</el-button>';
const save = '<el-button native-type="submit" form="create-model-form" type="primary" :loading="isBusy" :disabled="!canCreate || isBusy || isChanging || isChecking || needsVerification || !selectedProvider || isLoading || !!loadError">保存配置</el-button>';

const style = await compileStyleAsync({
    source: descriptor.styles[0].content,
    filename: filename.pathname,
    id: 'data-v-model-dialog-footer-test',
    scoped: true,
    preprocessLang: 'less',
});

test('compiles the actual dialog template and scoped Less without errors or tips', () => {
    const compiled = compileTemplate({
        source: template,
        filename: filename.pathname,
        id: 'model-dialog-footer-test',
    });
    assert.deepEqual(compiled.errors, []);
    assert.deepEqual(compiled.tips, []);
    assert.deepEqual(style.errors, []);
    assert.equal(descriptor.styles[0].scoped, true);
    assert.equal(descriptor.styles[0].lang, 'less');
});

test('removes the top intro and its orphan style', () => {
    assert.doesNotMatch(template, /保存配置与连接检测相互独立，可先保存后配置密钥/);
    assert.doesNotMatch(source, /__intro/);
});

test('moves both unchanged checking branches exactly once into the footer before cancel and save', () => {
    assert.ok(footer);
    assert.match(footer, /<div class="create-model-dialog__actions">/);
    const buttons = footer.match(/<el-button\b[^>]*>[\s\S]*?<\/el-button>/g);
    assert.deepEqual(buttons, [cancelCheck, check, cancel, save]);
    for (const button of [cancelCheck, check, cancel, save]) {
        assert.equal(template.split(button).length - 1, 1, button);
    }
    assert.equal((template.match(/@click="handleCheck"/g) || []).length, 1);
    assert.equal((template.match(/@click="invalidate"/g) || []).length, 1);
    assert.doesNotMatch(form, /@click="(?:handleCheck|invalidate)"/);
    assert.match(footer, /取消接收检测<\/el-button>\s*<el-button v-else/);
});

test('keeps fees and live detection results in the form while only save submits to its original form', () => {
    assert.ok(form);
    const fee = '<p class="create-model-dialog__notice">检测会发送少量请求，可能产生费用。</p>';
    const result = '<p v-if="result.state !== \'idle\'" class="create-model-dialog__notice" role="status" aria-live="polite">{{ connectionMessage }}</p>';
    for (const notice of [fee, result]) {
        assert.ok(form.includes(notice));
        assert.equal(template.split(notice).length - 1, 1);
        assert.equal(footer.includes(notice), false);
    }
    assert.match(form, /id="create-model-form"[^>]*@submit\.prevent="handleSubmit"/);
    assert.equal((footer.match(/native-type="button"/g) || []).length, 3);
    assert.equal((footer.match(/native-type="submit"/g) || []).length, 1);
    assert.ok(footer.includes(save));
    assert.doesNotMatch(footer, /@click="handleSubmit"/);
});

test('allows footer wrapping with existing spacing and mobile touch target rules', () => {
    const actions = style.code.match(/\.create-model-dialog__actions\[data-v-model-dialog-footer-test\]\s*\{([^}]*)\}/)?.[1];
    assert.ok(actions);
    assert.match(actions, /display:\s*flex/);
    assert.match(actions, /flex-wrap:\s*wrap/);
    assert.match(actions, /gap:\s*10px/);
    assert.match(style.code, /\.el-button\s*\+\s*\.el-button[^{}]*\{\s*margin-left:\s*0;/);
    assert.match(style.code, /@media \(max-width: 480px\)\s*\{\s*\.create-model-dialog__actions[^{}]*\.el-button[^{}]*\{\s*flex:\s*1;\s*min-height:\s*40px;/);
});

test('preserves the entire script block byte-for-byte against the pre-change baseline', () => {
    const scriptBlock = source.match(/<script setup lang="ts">[\s\S]*?<\/script>/)?.[0];
    assert.ok(scriptBlock);
    const hash = createHash('sha256').update(scriptBlock).digest('hex');
    assert.equal(hash, '4ec5d2a01eb930f7babfbfdb597fae6ade37016792f94a3abb83a9869f8dee23');
});
