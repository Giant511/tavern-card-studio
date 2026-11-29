/**
 * 语音输入的服务商改为下拉（2026-11-29，用户要求）。
 *
 * ## 用户原话
 *
 * > 我的页面里面API连接里面不要做多个选项并列展示，可以用下拉选择栏合并，
 * > 选择对应的类型并弹出对应的类型配置就行……语音输入配置也这样改
 *
 * ## 这条判据守什么
 *
 * 1. 有一个 `asr-preset-select` 下拉，选项来自 `ALL_ASR_PRESETS`
 * 2. 原来的行列表仍在 DOM 里，但每一行 `hidden` —— 界面上不再并列展示
 * 3. 选下拉会同步 `currentPresetId`、填模板值、把字段挂进唯一的面板
 * 4. 面板只有一块（`nb-config-card`），字段仍只有一份
 * 5. `read()` 的 presetId 仍来自状态变量，不是 DOM
 *
 * 行为细节（自动填地址/模型、切模板保留手填值）在
 * `test/voice-settings-dom.test.mjs` 里用运行时断言守。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

/** 剥注释（解释文字里会引用被禁的写法） */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}

const voice = stripComments(read('client/src/chat/voice-settings.ts'));

test('★★★ 语音页要有服务商下拉，选项覆盖全部模板', () => {
  assert.match(voice, /setAttribute\('data-role',\s*'asr-preset-select'\)/);
  assert.match(voice, /for \(const preset of ALL_ASR_PRESETS\)/);
  assert.match(voice, /option\.value = preset\.id/);
  assert.match(voice, /option\.textContent =/);
});

test('★★★ 原来的行列表保留但隐藏，不再并列展示', () => {
  assert.match(voice, /button\.hidden = true/);
  assert.match(voice, /button\.setAttribute\('hidden', ''\)/);
  // 行仍然带 data-role，供旧判据与内部状态使用
  assert.match(voice, /setAttribute\('data-role',\s*'asr-preset-item'\)/);
});

test('★★★ 面板只有一块，字段仍只有一份', () => {
  assert.match(voice, /el\(doc, 'div', 'nb-config-card'\)/);
  assert.match(voice, /const mountFields = \(panel: ElLike \| null\): void => \{/);
  const assigns = [...voice.matchAll(/fieldNodes\s*=\s*\[/g)].length;
  assert.equal(assigns, 1, `fieldNodes 被赋值 ${String(assigns)} 次，只该有 1 处`);
});

test('★★★ 选下拉会同步当前服务商、填模板值、展开面板', () => {
  assert.match(
    voice,
    /presetSelect\.addEventListener\?\.\('change',[\s\S]{0,300}?currentPresetId = next;[\s\S]{0,120}?applyPreset\(next\);[\s\S]{0,120}?expandPreset\(next\);/,
  );
});

test('★★ 初始要按当前服务商同步模板值并展开', () => {
  assert.match(voice, /applyPreset\(currentPresetId\);/, '初始要按当前服务商同步模板值');
  assert.match(voice, /expandPreset\(currentPresetId\);/, '初始要展开当前服务商');
});

test('★★ 保存时读的 presetId 来自状态变量，不是 DOM', () => {
  assert.match(voice, /presetId:\s*currentPresetId,/, 'read() 里的 presetId 要来自 currentPresetId');
  assert.doesNotMatch(voice, /presetId:\s*\(presetSelect/, '不许再读 presetSelect');
});

test('★★ 面板里不许再重复一遍服务商说明（说明只在下拉旁的提示行）', () => {
  assert.doesNotMatch(
    voice,
    /fieldNodes\s*=\s*\[[\s\S]{0,120}?presetNote/,
    'presetNote 不该再被塞进面板',
  );
  assert.doesNotMatch(voice, /presetNote\.textContent\s*=\s*preset\.note/, '不该再往面板里写 preset.note');
  assert.match(voice, /presetHint\.textContent\s*=/, '服务商说明要写在下拉旁的提示行');
});
