import sdkScriptUrl from 'aliyun_numberauthsdk_web/build/numberAuth-web-sdk.js?url';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Circle, CircleCheck, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * 阿里云号码认证 H5 SDK 的按需加载与 Promise 封装。
 *
 * 该 SDK 是 UMD 包，运行时挂载 window.PhoneNumberServer，内部自带 React 17 渲染授权页。
 * 为了不和站点的 React 19 打架，这里用 <script> 动态加载构建产物，而不是直接 import 包入口。
 */

interface PhoneAuthCallbackResult {
  code: number;
  msg?: string;
  spToken?: string;
}

interface PhoneAuthOptions {
  accessToken: string;
  jwtToken: string;
  timeout?: number;
  success: (res: PhoneAuthCallbackResult) => void;
  error: (res: PhoneAuthCallbackResult) => void;
}

/** 授权页状态回调附加数据（SDK 的 watch 第二参是对象，不是 netType 字符串） */
interface AuthPageWatchData {
  requestId?: string;
  netType?: string;
  maskPhone?: string[];
  isChecked?: boolean;
  isAutoLogin?: boolean;
}

interface LoginTokenOptions {
  authPageOption: Record<string, unknown>;
  timeout?: number;
  success: (res: PhoneAuthCallbackResult) => void;
  error: (res: PhoneAuthCallbackResult) => void;
  watch?: (status: number, data?: AuthPageWatchData | string) => void;
}

export interface PhoneNumberServerInstance {
  checkLoginAvailable(opts: PhoneAuthOptions): void;
  getLoginToken(opts: LoginTokenOptions): void;
}

type PhoneNumberServerCtor = new () => PhoneNumberServerInstance;

declare global {
  interface Window {
    PhoneNumberServer?: PhoneNumberServerCtor;
    /** 授权页「其他登录方式」的全局回调，由 requestSpToken 注入 */
    __amllOneClickSwitch?: () => void;
  }
}

/** 运营商成功码 */
const SUCCESS_CODE = 600000;

/** 授权页上的自定义「其他登录方式」入口 id */
const SWITCH_ELEMENT_ID = 'amll-switch-login';

/** 授权页挂载节点：固定定位、盖在站内登录弹窗之上 */
const AUTH_ROOT_ID = 'amll-oneclick-root';

/** 授权页空闲超时：只在长时间无操作时关闭，避免打断用户读协议 / 手输号码 */
const AUTH_PAGE_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/** 授权页样式只注入一次 */
const AUTH_STYLE_ID = 'amll-oneclick-style';

/** 运营商 netType → 名称，用于底部归属说明 */
const CARRIER_NAMES: Record<string, string> = {
  CM: '中国移动',
  CU: '中国联通',
  CT: '中国电信',
};

/** 关闭按钮图标由图标库渲染，颜色固定为深色（授权页始终白底） */
const CLOSE_ICON_COLOR = '#1d1d1f';

/** 未勾选协议图标颜色 */
const UNCHECKED_ICON_COLOR = '#c7c7cc';

/** 读取站点主题变量，保证品牌色与站点一致 */
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * 用图标库（lucide）渲染图标并转成 data URI
 */
function iconDataUri(
  Icon: LucideIcon,
  options: { size: number; color: string; strokeWidth?: number }
): string {
  const container = document.createElement('div');
  const root = createRoot(container);
  flushSync(() => {
    root.render(
      createElement(Icon, {
        size: options.size,
        color: options.color,
        strokeWidth: options.strokeWidth ?? 2,
      })
    );
  });
  const svg = container.innerHTML;
  root.unmount();
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * 授权页样式覆盖
 */
const AUTH_PAGE_CSS = `
#${AUTH_ROOT_ID} {
  position: fixed;
  inset: 0;
  z-index: 10000;
  /* 授权页渲染前保持透明，避免拉起瞬间闪白屏 */
  background: transparent;
  pointer-events: none;
}
/* 授权页本身仍可交互（pointer-events 会被继承，这里显式恢复） */
#${AUTH_ROOT_ID} > * {
  pointer-events: auto;
}
#${AUTH_ROOT_ID} .page-type-container {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  background: #fff;
  overflow-x: hidden;
  overflow-y: auto;
  font-family: Inter, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
  color: #1d1d1f;
}
#${AUTH_ROOT_ID} .page-type-container .nav {
  height: auto;
  line-height: 1;
  padding: 10px 14px 0;
}
#${AUTH_ROOT_ID} .page-type-container .nav .nav-title {
  flex: 1;
  width: auto;
  height: 16px;
  font-size: 16px;
  line-height: 16px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
}
#${AUTH_ROOT_ID} .page-type-container .nav .nav-back-icon {
  width: 44px;
  height: 44px;
  justify-content: center;
  cursor: pointer;
}
#${AUTH_ROOT_ID} .page-type-container .nav .nav-back-icon-img {
  width: 22px;
  height: 22px;
}
/* 主体 */
#${AUTH_ROOT_ID} .page-type-container .content {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  order: 0;
}
#${AUTH_ROOT_ID} .page-type-container .agreement {
  order: 1;
}
#${AUTH_ROOT_ID} .page-type-container .submit-btn {
  order: 2;
}
#${AUTH_ROOT_ID} .page-type-container .custom-view-box {
  order: 3;
}
/* SDK 自带的单个 Logo 图隐藏，改由 enhanceAuthPage 注入「圆角 Logo + AMLL Hub」品牌行 */
#${AUTH_ROOT_ID} .page-type-container .logo {
  display: none;
}
#${AUTH_ROOT_ID} .page-type-container .amll-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 64px auto 40px;
}
#${AUTH_ROOT_ID} .page-type-container .amll-brand-logo {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  object-fit: contain;
}
#${AUTH_ROOT_ID} .page-type-container .amll-brand-name {
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: #1d1d1f;
}
#${AUTH_ROOT_ID} .page-type-container .number-con-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  margin: 0;
}
/* 掩码号码 */
#${AUTH_ROOT_ID} .page-type-container .number-con {
  height: auto;
  line-height: 1.25;
  font-size: 30px;
  font-weight: 700;
  letter-spacing: 0;
  color: #111;
}
#${AUTH_ROOT_ID} .page-type-container .number-con div {
  margin: 0;
  font-size: inherit;
  font-weight: inherit;
  letter-spacing: inherit;
}
#${AUTH_ROOT_ID} .page-type-container .number-con input {
  width: 26px;
  height: 40px;
  margin: 0 3px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: #f2f2f5;
  box-shadow: inset 0 0 0 1px #e2e2e8;
  font-size: 28px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: 0;
  color: #1d1d1f;
  text-align: center;
  caret-color: var(--amll-primary, #e0303f);
}
#${AUTH_ROOT_ID} .page-type-container .number-con input:focus {
  outline: none;
  background: #fff;
  box-shadow: inset 0 0 0 2px var(--amll-primary, #e0303f);
}
#${AUTH_ROOT_ID} .page-type-container .number-con input::placeholder {
  color: #b4b4bc;
  opacity: 1;
  font-weight: 700;
}
#${AUTH_ROOT_ID} .page-type-container .number-tip {
  display: block;
  height: auto;
  margin-top: 14px;
  font-size: 13px;
  line-height: 1.4;
  letter-spacing: 0;
  color: #6e6e76;
}
/* 协议行 */
#${AUTH_ROOT_ID} .page-type-container .agreement {
  display: flex;
  align-items: flex-start;
  width: 100%;
  max-width: 420px;
  box-sizing: border-box;
  margin: 28px 0 0;
  padding: 0 24px;
}
#${AUTH_ROOT_ID} .page-type-container .agreement .agree-content {
  width: auto;
  flex: 1;
  min-width: 0;
  font-size: 13px;
  line-height: 1.6;
  letter-spacing: 0;
  color: #8a8a90;
}
#${AUTH_ROOT_ID} .page-type-container .agreement a,
#${AUTH_ROOT_ID} .page-type-container .agreement .agreement-privacy-link {
  font-size: 13px;
  color: var(--amll-primary, #e0303f);
}
#${AUTH_ROOT_ID} .page-type-container .agreement .checke-0,
#${AUTH_ROOT_ID} .page-type-container .agreement .checke-1 {
  flex: 0 0 18px;
  width: 18px;
  height: 18px;
  margin: 2px 8px 0 0;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}
#${AUTH_ROOT_ID} .page-type-container .agreement .checke-0 img.unchecked-img,
#${AUTH_ROOT_ID} .page-type-container .agreement .checke-1 img.checked-img {
  display: block;
  width: 100%;
  height: 100%;
}
#${AUTH_ROOT_ID} .page-type-container .agreement .agree-content-tip {
  top: -34px;
  left: 24px;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.72);
  font-size: 12px;
  color: #fff;
}
#${AUTH_ROOT_ID} .page-type-container .agreement .agree-content-tip::after {
  display: none;
}
/* 一键登录按钮 */
#${AUTH_ROOT_ID} .page-type-container .submit-btn {
  width: calc(100% - 48px);
  max-width: 372px;
  height: 50px;
  margin: 22px 24px 0;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: var(--amll-primary, #e0303f);
  color: var(--amll-primary-foreground, #fff);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.5px;
}
#${AUTH_ROOT_ID} .page-type-container .submit-btn.submit-disabled,
#${AUTH_ROOT_ID} .page-type-container .submit-disabled {
  background: var(--amll-primary, #e0303f);
  opacity: 0.5;
}
/* 其他登录方式 */
#${AUTH_ROOT_ID} .page-type-container .custom-view-box {
  width: 100%;
  max-width: 420px;
  margin: 14px 0 0;
  padding: 0;
  text-align: center;
}
#${AUTH_ROOT_ID} #${SWITCH_ELEMENT_ID} {
  display: inline-block;
  padding: 10px 14px;
  font-family: Inter, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
  font-size: 14px;
  line-height: 20px;
  color: #4b4b52;
  cursor: pointer;
}
/* 底部运营商归属 */
#${AUTH_ROOT_ID} .page-type-container .amll-carrier-footer {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 26px;
  text-align: center;
  font-size: 12px;
  color: #9a9aa0;
  pointer-events: none;
}

`;

let loadPromise: Promise<PhoneNumberServerCtor> | null = null;

/** 按需加载 SDK，失败后允许下次重试 */
export function loadPhoneAuthSdk(): Promise<PhoneNumberServerCtor> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('当前环境不支持一键登录'));
  }
  if (window.PhoneNumberServer) {
    return Promise.resolve(window.PhoneNumberServer);
  }
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = sdkScriptUrl;
    script.async = true;
    script.onload = () => {
      if (window.PhoneNumberServer) {
        resolve(window.PhoneNumberServer);
      } else {
        loadPromise = null;
        reject(new Error('一键登录 SDK 初始化失败'));
      }
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error('一键登录 SDK 加载失败'));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

/** 点登录前预热 SDK 脚本，避免点击后才开始下载 */
export function warmupPhoneAuthSdk(): void {
  loadPhoneAuthSdk().catch(() => undefined);
}

/** 点登录前的预检测：当前环境/网络是否支持一键登录（结果由调用方缓存） */
export async function checkOneClickSupported(
  accessToken: string,
  jwtToken: string
): Promise<boolean> {
  try {
    const Ctor = await loadPhoneAuthSdk();
    const server = new Ctor();
    return await new Promise<boolean>((resolve) => {
      server.checkLoginAvailable({
        accessToken,
        jwtToken,
        success: (res) => resolve(res.code === SUCCESS_CODE),
        error: () => resolve(false),
      });
    });
  } catch {
    return false;
  }
}

/** 关闭 SDK 授权页 */
function closeAuthPage(): void {
  document.querySelector<HTMLElement>('#J_pageType .nav-back-icon')?.click();
}

/** 创建固定定位的授权页挂载节点（默认隐藏，确认取到本机号码后再显示） */
function ensureAuthRoot(): HTMLElement {
  let root = document.getElementById(AUTH_ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = AUTH_ROOT_ID;
    root.style.visibility = 'hidden';
    document.body.appendChild(root);
  }
  return root;
}

/** 移除授权页挂载节点 */
function removeAuthRoot(): void {
  document.getElementById(AUTH_ROOT_ID)?.remove();
}

/** 注入授权页样式 */
function ensureAuthStyle(): void {
  if (document.getElementById(AUTH_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = AUTH_STYLE_ID;
  style.textContent = AUTH_PAGE_CSS;
  document.head.appendChild(style);
}

/**
 * 对授权页做样式之外的 DOM 增强，返回是否已识别到本机号码。
 */
function enhanceAuthPage(netType?: string): boolean {
  const page = document.getElementById('J_pageType');
  if (!page) return false;

  // 品牌行
  const content = page.querySelector<HTMLElement>('.content');
  if (content && !content.querySelector('.amll-brand')) {
    const brand = document.createElement('div');
    brand.className = 'amll-brand';

    const logo = document.createElement('img');
    logo.className = 'amll-brand-logo';
    logo.src = '/logo.png';
    logo.alt = 'AMLL Hub';
    logo.width = 36;
    logo.height = 36;

    const name = document.createElement('span');
    name.className = 'amll-brand-name';
    name.textContent = 'AMLL Hub';

    brand.append(logo, name);
    content.insertBefore(brand, content.firstChild);
  }

  for (const input of Array.from(page.querySelectorAll<HTMLInputElement>('.number-con input'))) {
    input.setAttribute('placeholder', '*');
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'off');
  }

  const tip = page.querySelector<HTMLElement>('.number-tip');
  const detected = Array.from(page.querySelectorAll<HTMLElement>('.number-con > div')).some(
    (el) => (el.textContent ?? '').trim() !== ''
  );
  if (tip) {
    tip.textContent = detected
      ? '请输入手机号中间 4 位'
      : '未识别到本机号码，请关闭 Wi-Fi 并使用移动数据网络后重试';
  }

  const carrier = netType ? CARRIER_NAMES[netType] : '';
  if (carrier) {
    let footer = page.querySelector<HTMLElement>('.amll-carrier-footer');
    if (!footer) {
      footer = document.createElement('div');
      footer.className = 'amll-carrier-footer';
      page.appendChild(footer);
    }
    footer.textContent = `${carrier}提供本机号码认证服务`;
  }

  // 没取到号码时保持隐藏
  document
    .getElementById(AUTH_ROOT_ID)
    ?.style.setProperty('visibility', detected ? 'visible' : 'hidden');
  return detected;
}

/**
 * 把 SDK 的失败码翻译成用户能看懂的提示
 */
function describeLoginTokenError(res: PhoneAuthCallbackResult): string {
  if (res.code === 600011) {
    return '未获取到本机号码，请关闭 Wi-Fi 并使用移动数据网络后重试';
  }
  if (res.code === 600030) {
    return '一键登录页样式校验未通过，请稍后重试';
  }
  return res.msg || '一键登录失败，请重试';
}

/** 授权页自定义视图：底部「其他登录方式」 */
function buildAuthPageCustomView() {
  return {
    element: `<div id="${SWITCH_ELEMENT_ID}">其他登录方式</div>`,
    js: `
      (function () {
        var el = document.getElementById('${SWITCH_ELEMENT_ID}');
        if (el) {
          el.addEventListener('click', function () {
            if (window.__amllOneClickSwitch) window.__amllOneClickSwitch();
          });
        }
      })();
    `,
  };
}

export interface RequestSpTokenHandlers {
  /** 授权页已渲染（用于让站内登录弹窗暂时让出焦点与点击） */
  onPageShow?: () => void;
  /** 授权页已关闭 */
  onPageHide?: () => void;
}

/**
 * 走完「鉴权 → 拉起授权页 → 取 spToken」。
 *
 * checkLoginAvailable 通过才会渲染授权页；用户取消、关闭授权页或点「其他登录方式」
 * 时返回 null，由调用方回退到密码/验证码登录。
 */
export async function requestSpToken(
  accessToken: string,
  jwtToken: string,
  handlers?: RequestSpTokenHandlers
): Promise<string | null> {
  const Ctor = await loadPhoneAuthSdk();
  const server = new Ctor();

  await new Promise<void>((resolve, reject) => {
    server.checkLoginAvailable({
      accessToken,
      jwtToken,
      success: (res) => {
        if (res.code === SUCCESS_CODE) resolve();
        else reject(new Error(res.msg || '当前环境不支持一键登录'));
      },
      error: (res) => reject(new Error(res.msg || '当前环境不支持一键登录')),
    });
  });

  ensureAuthRoot();
  ensureAuthStyle();

  // 图标统一走图标库（lucide）渲染，勾选态跟随站点品牌色
  const brand = cssVar('--amll-primary', '#e0303f');
  const closeIcon = iconDataUri(X, { size: 24, color: CLOSE_ICON_COLOR, strokeWidth: 1.8 });
  const uncheckedIcon = iconDataUri(Circle, {
    size: 18,
    color: UNCHECKED_ICON_COLOR,
    strokeWidth: 1.6,
  });
  const checkedIcon = iconDataUri(CircleCheck, { size: 18, color: brand, strokeWidth: 2 });

  return new Promise<string | null>((resolve, reject) => {
    const origin = window.location.origin;
    let settled = false;
    let pageSeen = false;
    let enhanced = false;
    const monitor: { id?: number } = {};
    const safety: { id?: number } = {};

    /** 识别到号码才显示授权页 */
    const showWhenDetected = (netType?: string): boolean => {
      if (enhanced) return true;
      enhanced = enhanceAuthPage(netType);
      if (enhanced) handlers?.onPageShow?.();
      return enhanced;
    };

    const cleanup = () => {
      if (monitor.id !== undefined) window.clearInterval(monitor.id);
      if (safety.id !== undefined) window.clearTimeout(safety.id);
      delete window.__amllOneClickSwitch;
      closeAuthPage();
      removeAuthRoot();
      handlers?.onPageHide?.();
    };

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    /** 运营商取号失败：把 SDK 的失败原因交给外层提示，避免点完按钮毫无反馈 */
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    // 用户点关闭 X / 点「其他登录方式」时 SDK 只移除授权页节点，不一定回调 error，
    // 这里监听节点消失兜底，避免 Promise 永久挂起。
    monitor.id = window.setInterval(() => {
      const exists = !!document.querySelector('#J_pageType');
      if (exists) {
        pageSeen = true;
        showWhenDetected();
      } else if (pageSeen) {
        finish(null);
      }
    }, 400); // 兜底：极少数情况下 SDK 既不回调也不移除节点，避免登录弹窗一直等

    // 空闲超时：用户可能在授权页慢慢读协议 / 手输中间四位号码，
    // 固定 120 秒会把输入连同页面一起吞掉；改成「无操作才关」，时长也放宽到 10 分钟。
    const scheduleSafety = () => {
      if (settled) return;
      if (safety.id !== undefined) window.clearTimeout(safety.id);
      safety.id = window.setTimeout(() => finish(null), AUTH_PAGE_IDLE_TIMEOUT_MS);
    };
    scheduleSafety();
    const authRoot = document.getElementById(AUTH_ROOT_ID);
    authRoot?.addEventListener('pointerdown', scheduleSafety, true);
    authRoot?.addEventListener('input', scheduleSafety, true);

    window.__amllOneClickSwitch = () => finish(null);

    server.getLoginToken({
      // 授权页配置：品牌、协议与文案对齐参考图
      authPageOption: {
        // 挂到固定定位的高层容器里，保证盖在站内登录弹窗之上
        mount: AUTH_ROOT_ID,
        navText: '\u00A0',
        navBackImg: closeIcon,
        subtitle: '',
        btnText: '一键登录',
        logoImg: `${origin}/logo.png`,
        isHideLogo: false,
        privacyBefore: '我已阅读并同意',
        privacyOne: ['《用户协议》', `${origin}/terms`],
        privacyTwo: ['《隐私政策》', `${origin}/privacy`],
        privacyVenderIndex: 2,
        agreeSymbol: '和',
        privacyCheckedUrl: checkedIcon,
        privacyUnCheckedUrl: uncheckedIcon,
        isShowProtocolDesc: false,
        // 统一使用整页授权页
        isDialog: false,
        manualClose: true,
        showCustomView: true,
        customView: buildAuthPageCustomView(),
      },
      success: (res) => {
        if (res.code === SUCCESS_CODE && res.spToken) {
          finish(res.spToken);
        } else {
          fail(describeLoginTokenError(res));
        }
      },
      error: (res) => fail(describeLoginTokenError(res)),
      watch: (status, data) => {
        if (status === 1) {
          // 渲染成功：做样式之外的 DOM 增强，并通知外层让出焦点。
          // SDK 这里传的是 { requestId, netType, ... } 对象，兼容个别版本直接传字符串。
          const netType = typeof data === 'string' ? data : data?.netType;
          if (!showWhenDetected(netType)) {
            // 同步等待 900ms 再确认一次；始终没有号码就静默关闭，回退到密码登录
            window.setTimeout(() => {
              if (!settled && !showWhenDetected(netType)) finish(null);
            }, 900);
          }
        } else if (status === 2) {
          // 用户主动关闭
          finish(null);
        }
      },
    });

    // 页面已被 SDK 同步渲染时 watch 可能先于本段执行完毕，这里补一次
    if (document.getElementById('J_pageType')) {
      showWhenDetected();
      pageSeen = true;
    }
  });
}
