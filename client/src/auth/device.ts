/**
 * 功能：给每台设备一个稳定的安装级标识与可读名称，供「登录设备」去重与展示。
 *
 * 注意事项：标识存在 localStorage，重装 App 或清数据后会变成新设备 —— 这是
 * 刻意的取舍。取 ANDROID_ID 需要新增 Rust 命令或 Kotlin JNI，而它的稳定性
 * 也只到「恢复出厂」；安装级 UUID 不碰系统权限，且不会被跨 App 关联。
 *
 * 踩过的坑：只按 IP + User-Agent 判定设备时，同一台手机换 Wi-Fi/流量就会
 * 堆出两行（用户 2026-11-28 报的「同一个设备出现多个设备」）。UA 仍保留，
 * 作为老会话与新客户端的回退匹配。
 */

export interface DeviceIdentity {
  /** 安装级 UUID，空字符串表示当前环境拿不到 storage */
  id: string;
  /** 给人看的名称，如「Android · Pixel 7」「Windows · Edge」 */
  name: string;
}

const DEVICE_ID_KEY = 'tcs.device.id';

let memoryId = '';

function randomId(): string {
  const cryptoObj = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof cryptoObj?.randomUUID === 'function') return cryptoObj.randomUUID();
  /*
   * 老 WebView 没有 randomUUID。这里只需要「在本机内不重复」，不需要密码学
   * 强度 —— 它不参与鉴权，服务端也不拿它当身份。
   */
  const part = (): string => Math.random().toString(36).slice(2, 10);
  return `${part()}-${part()}-${part()}`;
}

function readStoredId(): string {
  try {
    const storage = globalThis.localStorage;
    if (storage === undefined) return '';
    const existing = storage.getItem(DEVICE_ID_KEY);
    if (existing !== null && existing !== '') return existing;
    const created = randomId();
    storage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    // 隐私模式/配额满：本次进程内仍给一个 ID，至少不阻断登录
    return '';
  }
}

/**
 * 功能：从 UA 里认出机型，生成像「Android · Pixel 7」的短名。
 *
 * 注意事项：只做展示，不参与去重。认不出就退回系统名，绝不把整条 UA
 * 原样铺到界面上（又长又难读，截图里会挤成两行）。
 */
export function detectDeviceName(userAgent: string = globalThis.navigator?.userAgent ?? ''): string {
  const ua = userAgent;

  if (/Android/i.test(ua)) {
    const match = /Android\s+[^;)]*;\s*([^;)]+?)(?:\s+Build\/|[;)])/i.exec(ua);
    const model = match?.[1]?.trim() ?? '';
    // 「wv」是 WebView 标记，不是机型；K 表示模拟器，不拿出来吓用户
    const useful = model !== '' && !/^(wv|K)$/i.test(model);
    return useful ? `Android · ${model}` : 'Android';
  }
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Windows/i.test(ua)) {
    if (/Edg\//.test(ua)) return 'Windows · Edge';
    if (/Firefox\//.test(ua)) return 'Windows · Firefox';
    return 'Windows · Chrome';
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '浏览器';
}

/**
 * 功能：读出（必要时创建）本机的设备标识与名称。
 *
 * 注意事项：同一页面生命周期内重复调用返回同一个 id；storage 不可用时
 * 退化为进程内 ID，重开页面会变，但不会让登录失败。
 */
export function deviceIdentity(): DeviceIdentity {
  if (memoryId === '') memoryId = readStoredId();
  if (memoryId === '') memoryId = randomId();
  return { id: memoryId, name: detectDeviceName() };
}
