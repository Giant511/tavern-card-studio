/**
 * 功能：安卓端账户页（v0.2.4）的判据 —— 页面接线与动作实现都在源码层查。
 *
 * 注意事项：
 *   - 页面由 `repo-page.ts` 纯 DOM 拼装，不起浏览器；这里只查它挂了哪些
 *     `data-role`、回调与文案，不查像素。
 *   - 「真的调了 API」查在 `repo-actions.ts`：页面自己不发请求，动作全走注入回调。
 *   - 仓库令牌模式必须看不到账户自助与登录设备，所以单独一条判该守卫。
 *
 * 踩过的坑：最初这套断言是反的（安卓端不许出现登录设备）。加功能时只改实现不改断言，
 * 测试会继续绿着说旧结论，等于没测。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(REPO, path), 'utf8');

const PAGE = read('client/src/chat/repo-page.ts');
const ACTIONS = read('client/src/chat/repo-actions.ts');
const CONTRACT = read('client/src/chat/shell-contract.ts');
const DEMO = read('client/src/chat/demo.ts');

test('★ 底部 Tab 的 repo 项改叫「账户」，id 不变（路由与存储都按 id）', () => {
  assert.match(CONTRACT, /id:\s*'repo'[\s\S]{0,80}label:\s*'账户'/);
  assert.match(CONTRACT, /label:\s*'账户'[\s\S]{0,40}icon:\s*'👤'/);
  assert.match(DEMO, /id:\s*'repo'[\s\S]{0,80}label:\s*'账户'/);
});

test('★★ 已登录账户区：UID、改名、改密码三个入口都在', () => {
  for (const role of [
    'repo-account-uid',
    'repo-account-rename',
    'repo-account-change-password',
  ]) {
    assert.ok(PAGE.includes(role), `账户区缺少 ${role}`);
  }
  assert.ok(PAGE.includes("textContent = '修改用户名'"), '改名按钮文案不在');
  assert.ok(PAGE.includes("textContent = '修改密码'"), '改密码按钮文案不在');
});

test('★★ 登录设备区块：列表、当前设备、单台退出、刷新、退出其他设备', () => {
  for (const role of [
    'account-sessions',
    'account-session-row',
    'account-session-current',
    'account-session-revoke',
    'account-sessions-refresh',
    'account-sessions-revoke-others',
    'account-sessions-error',
  ]) {
    assert.ok(PAGE.includes(role), `登录设备缺少 ${role}`);
  }
  assert.ok(PAGE.includes('退出其他设备'), '退出其他设备的按钮文案不在');
  assert.match(PAGE, /sortSessions\(items\)/, '列表没有按当前设备/最近活动排序');
  assert.match(PAGE, /describeSession\(item\)/, '列表没有用统一的设备描述');
});

test('★★ 仓库令牌模式与过期态都跳过账户区（没有账户身份，点了只会 403/401）', () => {
  const guard = PAGE.indexOf('if (!status.repoTokenMode && !status.expired) {');
  assert.ok(guard > 0, '没找到令牌模式/过期态守卫');
  assert.ok(guard > 0, '没找到令牌模式守卫');
  const tail = PAGE.slice(guard);
  const uid = tail.indexOf('repo-account-uid');
  assert.ok(uid > 0 && uid < 4000, '账户区不在守卫里面');
});

test('★★ 页面不发请求、不弹系统框：动作全走回调，表单与确认自己画', () => {
  assert.doesNotMatch(PAGE, /\bfetch\s*\(/, '账户页自己发请求会绕开原生通道与令牌刷新');
  assert.doesNotMatch(PAGE, /window\.(prompt|confirm)\s*\(/, '不许再用系统 prompt/confirm');
  assert.match(PAGE, /askAccountForm\s*=/);
  assert.match(PAGE, /askConfirm\s*=/);
});

test('★★ 回调接上了六个动作，改名/改密码/退设备都走账户 API', () => {
  for (const name of [
    'onLoadAccount',
    'onChangeUsername',
    'onChangePassword',
    'onLoadSessions',
    'onRevokeSession',
    'onRevokeOthers',
  ]) {
    assert.ok(PAGE.includes(name), `页面没声明 ${name}`);
    assert.ok(ACTIONS.includes(name), `动作层没接 ${name}`);
  }
  for (const api of [
    'fetchAccountIdentity',
    'fetchAccountSessions',
    'changeAccountUsername',
    'changeAccountPassword',
    'revokeAccountSession',
    'revokeOtherSessions',
  ]) {
    assert.ok(ACTIONS.includes(api), `动作层没调用 ${api}`);
  }
});

test('★★ 成功后本地状态跟着变：改名写回用户名，改密码/退当前设备清登录态', () => {
  assert.match(ACTIONS, /host\.state\.auth\.username\s*=\s*result\.username/);
  assert.match(ACTIONS, /writeRepoAuth\(repoOrigin\(host\) \?\? '', host\.state\.auth\)/);

  const passwordFn = ACTIONS.slice(ACTIONS.indexOf('changeAccountPasswordSelf'));
  assert.ok(passwordFn.indexOf('clearRepoAuth()') > 0, '改密码后没清本地令牌');
  assert.ok(
    passwordFn.indexOf("host.state.auth = {") > 0,
    '改密码后没把登录态清空，页面会拿着废 token 继续点',
  );

  const revokeFn = ACTIONS.slice(ACTIONS.indexOf('revokeAccountSessionSelf'));
  assert.match(revokeFn.slice(0, 1500), /if \(result\.self\) \{[\s\S]{0,200}clearRepoAuth\(\)/);
});

test('★ 403 只报「当前密码不正确」并定位到当前密码字段', () => {
  assert.match(
    ACTIONS,
    /error\.status === 403[\s\S]{0,80}当前密码不正确[\s\S]{0,60}field:\s*'currentPassword'/,
  );
});

test('★★★★ 登录带设备标识：换网络、换 UA 也能认出同一台手机', () => {
  /*
   * 功能：登录与注册都把安装级 deviceId / deviceName 交给服务端。
   *
   * 注意事项：页面层只负责传，去重规则在服务端（device_id 命中即 replaced）；
   * 这里钉住客户端确实带了，否则服务端永远只能退回 IP + UA。
   *
   * 踩过的坑：只改服务端、不改客户端时判据会绿，而真机照旧堆设备行。
   */
  for (const call of ['repoLoginWith', 'repoRegisterWith']) {
    const start = ACTIONS.indexOf(`export async function ${call}`);
    assert.ok(start > 0, `找不到 ${call}`);
    const body = ACTIONS.slice(start, start + 1600);
    assert.match(body, /deviceIdentity\(\)/, `${call} 没取设备标识`);
    assert.match(body, /deviceId:\s*device\.id/, `${call} 没传 deviceId`);
    assert.match(body, /deviceName:\s*device\.name/, `${call} 没传 deviceName`);
  }
});

test('★★★★ 设备名解析：Android 取机型，Windows 取浏览器', () => {
  /*
   * 注意事项：Node 22 不能直接 import .ts，这里读源码钉住解析规则；
   * 真正的行为由真机验证兜底。判据只查机型来源与名称格式，不复制实现逻辑。
   */
  const device = read('client/src/auth/device.ts');
  assert.ok(device.includes('Android\\s+[^;)]*;\\s*('), 'Android 机型正则不在');
  assert.match(device, /Android · \$\{model\}/, 'Android 名称格式不在');
  assert.match(device, /Windows · Edge/, 'Windows Edge 分支不在');
  assert.match(device, /tcs\.device\.id/, '设备标识的存储键不在');
});

test('★★★★ 登录设备行禁止横向拖动：CSS 与 dragstart 双保险', () => {
  const css = read('client/src/chat/chat.css');
  assert.match(css, /\.nb-account-device-list\s*\{[^}]*touch-action:\s*pan-y/);
  assert.match(css, /\.nb-account-device-list \.nb-listitem\s*\{[^}]*touch-action:\s*pan-y/);
  assert.match(PAGE, /addEventListener\('dragstart'[\s\S]{0,80}preventDefault/);
});

