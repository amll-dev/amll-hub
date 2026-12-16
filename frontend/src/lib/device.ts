/**
 * 浏览器设备标识与设备信息采集。
 *
 * deviceId 只存一个随机 UUID，不含任何指纹信息；用户清除站点数据后会重新生成，
 * 属于预期行为（届时会被当作一次新设备登录）。
 *
 * hints 是 Client Hints 高熵值，用来把 UA 还原成可读型号：
 * Chrome on Android 的 UA 已冻结成 "Android 10; K"，没有它就完全拿不到机型和真实系统版本。
 * Firefox / Safari 不支持，字段留空后由后端的 UA 解析兜底。
 */
const DEVICE_ID_KEY = 'amllhub_device_id';

let cachedDeviceId = '';

export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) {
      cachedDeviceId = existing;
      return existing;
    }
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
    cachedDeviceId = id;
    return id;
  } catch {
    // 隐私模式/存储被禁用时退化为空，后端会跳过设备维度判定
    return '';
  }
}

/** 与后端 device.Hints 一一对应 */
export interface DeviceHints {
  /** 仅 Android 有值，如 "Pixel 8"；发请求时做 URL 编码 */
  model: string;
  platform: string;
  platformVersion: string;
  form: 'mobile' | 'tablet' | 'desktop';
}

/** UA-CH 的低熵接口，TS 内置 lib 尚未收录 */
interface UserAgentData {
  platform?: string;
  mobile?: boolean;
  getHighEntropyValues?: (hints: string[]) => Promise<{
    model?: string;
    platform?: string;
    platformVersion?: string;
  }>;
}

let cachedHints: DeviceHints | null = null;
let hintsPromise: Promise<DeviceHints> | null = null;

/** 同步读取已采集的 hints；尚未就绪时返回 null，后端按 UA 兜底 */
export function getDeviceHints(): DeviceHints | null {
  return cachedHints;
}

/** 预热采集。模块加载时自动触发一次，登录请求通常在数秒后，届时已就绪 */
export function primeDeviceHints(): Promise<DeviceHints> {
  hintsPromise ??= collectHints()
    .then((hints) => {
      cachedHints = hints;
      return hints;
    })
    .catch(() => {
      // 采集失败不阻塞任何请求：让后端走 UA 兜底
      const fallback: DeviceHints = {
        model: '',
        platform: '',
        platformVersion: '',
        form: 'desktop',
      };
      cachedHints = fallback;
      return fallback;
    });
  return hintsPromise;
}

async function collectHints(): Promise<DeviceHints> {
  const ua = navigator.userAgent;
  const hints: DeviceHints = {
    model: '',
    platform: '',
    platformVersion: '',
    form: /Mobi|Android|iPhone|iPod/i.test(ua) ? 'mobile' : 'desktop',
  };

  // iPad 桌面模式的 UA 伪装成 Macintosh，只能靠触摸点纠正，
  // 否则后端会把 iPad 判成 Mac
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    hints.form = 'tablet';
  }

  const uaData = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  if (!uaData) return hints;

  // 低熵值同步可得，先填上；高熵值需要单独申请，可能被拒绝
  hints.platform = uaData.platform ?? '';
  try {
    const high = await uaData.getHighEntropyValues?.(['model', 'platform', 'platformVersion']);
    if (high) {
      hints.platform = high.platform || hints.platform;
      hints.model = high.model ?? '';
      hints.platformVersion = high.platformVersion ?? '';
    }
  } catch {
    // 权限被拒或浏览器未实现：保持空值，交给后端 UA 解析
  }
  return hints;
}

if (typeof window !== 'undefined') {
  // 不 await：抢在首个登录请求之前完成采集即可
  void primeDeviceHints();
}
