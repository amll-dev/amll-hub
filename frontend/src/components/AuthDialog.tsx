import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAtom, useAtomValue } from 'jotai';
import { loginNoticeAtom } from '@/atoms/auth';
import {
  loginTabAtom,
  forgotOpenAtom,
  loginCodeTypeAtom,
  loginErrorAtom,
  loginCaptchaOpenAtom,
} from '@/atoms/authDialog';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, Check, Eye, EyeOff, Github, Loader2, Mail, X } from 'lucide-react';
import { z } from 'zod';
import { useAuth } from '@/hooks/useAuth';
import { useAliyunCaptcha } from '@/hooks/useAliyunCaptcha';
import { useCountdown } from '@/hooks/useCountdown';
import { api, ApiError } from '@/lib/api';
import { checkOneClickSupported, requestSpToken, warmupPhoneAuthSdk } from '@/lib/phoneAuth';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { buttonTap } from '@/lib/motion';
import type { CaptchaConfig, LoginMfaRequired, LoginSuccess, MfaMethod } from '@/lib/auth';
import { isMfaRequired } from '@/lib/auth';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';

type Tab = 'password' | 'code';

/** 本机号码预检测结果的会话缓存 */
const ONE_CLICK_PROBE_STORAGE_KEY = 'amll:oneclick:probe';
const ONE_CLICK_PROBE_TTL_MS = 5 * 60_000;

function readOneClickProbe(): boolean | null {
  try {
    const raw = sessionStorage.getItem(ONE_CLICK_PROBE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as { supported?: unknown }).supported !== 'boolean' ||
      typeof (parsed as { at?: unknown }).at !== 'number'
    ) {
      return null;
    }
    const { supported, at } = parsed as { supported: boolean; at: number };
    if (Date.now() - at > ONE_CLICK_PROBE_TTL_MS) return null;
    return supported;
  } catch {
    return null;
  }
}

function writeOneClickProbe(supported: boolean): void {
  try {
    sessionStorage.setItem(
      ONE_CLICK_PROBE_STORAGE_KEY,
      JSON.stringify({ supported, at: Date.now() })
    );
  } catch {
    // sessionStorage 不可用时忽略，本次会话仍以内存状态为准
  }
}

/** 密码登录表单 schema */
const passwordSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名'),
  password: z.string().min(1, '请输入密码'),
});
type PasswordFormValues = z.infer<typeof passwordSchema>;

/** 验证码登录表单 schema（dest 类型随 codeType 变化，仅做非空校验，格式由后端校验） */
const makeCodeSchema = (codeType: 'phone' | 'email') =>
  z.object({
    dest: z
      .string()
      .trim()
      .min(1, codeType === 'phone' ? '请输入手机号' : '请输入邮箱'),
    code: z.string().trim().min(1, '请输入验证码'),
  });
type CodeFormValues = z.infer<ReturnType<typeof makeCodeSchema>>;

/** MFA 因子中文名 */
function mfaMethodLabel(type: string): string {
  switch (type) {
    case 'app':
      return '身份验证器';
    case 'email':
      return '邮箱验证码';
    case 'sms':
      return '短信验证码';
    default:
      return type;
  }
}

/** 扫码登录面板：申请票据 → 渲染二维码 → 轮询状态 → 确认后写入登录态 */
function QrLoginPanel({ onSuccess }: { onSuccess: (r: LoginSuccess) => void }) {
  const [dataUrl, setDataUrl] = useState('');

  // 弹窗打开时申请票据；关闭后作废（refetchInterval 内会停）
  const ticketQuery = useQuery({
    queryKey: queryKeys.qrTicket,
    queryFn: () => api.createQrTicket(),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const ticket = ticketQuery.data;
  const { refetch: refetchTicket } = ticketQuery;

  // 二维码渲染：qrContent 变化或票据过期重建时重新生成
  useEffect(() => {
    if (!ticket?.qrContent) {
      setDataUrl('');
      return;
    }
    let cancelled = false;
    void import('qrcode')
      .then((QRCode) =>
        QRCode.default.toDataURL(ticket.qrContent, {
          width: 176,
          margin: 1,
          color: { dark: '#1d1d1f', light: '#ffffff' },
        })
      )
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ticket?.qrContent]);

  // 票据到期自动换新，用户无需手动刷新
  useEffect(() => {
    if (!ticket) return;
    const timer = setTimeout(
      () => {
        setDataUrl('');
        void refetchTicket();
      },
      Math.max(ticket.expiresIn, 1) * 1000
    );
    return () => clearTimeout(timer);
  }, [ticket, refetchTicket]);

  // 轮询票据状态，confirmed 时把 token 交给外层写入登录态
  const statusQuery = useQuery({
    queryKey: [...queryKeys.qrTicket, ticket?.ticket],
    queryFn: () => api.getQrTicketStatus(ticket!.ticket),
    enabled: !!ticket?.ticket,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      // 已确认 / 已过期就停轮询
      return status === 'confirmed' || status === 'expired' ? false : 2000;
    },
    retry: false,
  });

  const status = statusQuery.data?.status;

  useEffect(() => {
    if (status !== 'confirmed') return;
    const { token, user } = statusQuery.data ?? {};
    if (token && user) onSuccess({ token, user });
  }, [status, statusQuery.data, onSuccess]);

  // 服务端判定票据失效时同样自动换新
  useEffect(() => {
    if (status !== 'expired') return;
    setDataUrl('');
    void refetchTicket();
  }, [status, refetchTicket]);

  const scanned = status === 'scanned';

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative mx-auto aspect-square w-44 rounded-lg border border-line bg-white p-3 shadow-sm">
        {dataUrl && (
          <img
            src={dataUrl}
            alt="登录二维码"
            width={176}
            height={176}
            className={cn('h-full w-full transition-opacity duration-300', scanned && 'opacity-15')}
          />
        )}
        {!dataUrl && !scanned && (
          <div className="flex h-full w-full items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-ink-3" />
          </div>
        )}
        {scanned && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white shadow-[0_2px_10px_rgba(0,0,0,0.08)]">
              <Check className="h-7 w-7 text-primary" strokeWidth={2.5} />
            </span>
            <div className="text-center leading-relaxed">
              <p className="text-xs font-medium text-ink-2">扫码成功</p>
              <p className="text-xs text-ink-2">请在手机上确认</p>
            </div>
          </div>
        )}
      </div>

      <p className="text-center text-xs leading-relaxed text-ink-2">
        请使用 AMLL Hub 客户端
        <br />
        扫码登录或扫码下载 APP
      </p>
    </div>
  );
}

export function AuthDialog() {
  const { loginOpen, closeLogin, login, loginRedirect, clearLoginRedirect } = useAuth();
  const loginNotice = useAtomValue(loginNoticeAtom);
  const navigate = useNavigate();

  // 弹窗状态存全局 atoms（常驻 Layout，关闭时由 resetForm 复位）
  const [tab, setTab] = useAtom(loginTabAtom);
  const [forgotOpen, setForgotOpen] = useAtom(forgotOpenAtom);
  // 验证码登录类型：phone / email
  const [codeType, setCodeType] = useAtom(loginCodeTypeAtom);

  const [error, setError] = useAtom(loginErrorAtom);

  // 验证码相关
  const [captchaModalOpen, setCaptchaModalOpen] = useAtom(loginCaptchaOpenAtom);
  // 本次人机验证服务于哪个流程
  const [captchaPurpose, setCaptchaPurpose] = useState<'code' | 'mfa'>('code');
  const countdown = useCountdown();

  // MFA 二次验证
  const [mfaChallenge, setMfaChallenge] = useState<{ id: string; methods: MfaMethod[] } | null>(
    null
  );
  const [mfaType, setMfaType] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaUseRecovery, setMfaUseRecovery] = useState(false);
  const mfaCountdown = useCountdown();
  const mfaCurrent = mfaChallenge?.methods.find((m) => m.mfaType === mfaType);

  // 两套登录表单
  const passwordForm = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { username: '', password: '' },
  });
  const codeForm = useForm<CodeFormValues>({
    resolver: zodResolver(makeCodeSchema(codeType)),
    defaultValues: { dest: '', code: '' },
  });

  // 切到验证码登录 tab 时拉取验证码配置（Query 缓存，弹窗期间去重）
  const captchaQuery = useQuery({
    queryKey: queryKeys.captcha,
    queryFn: () => api.getCaptcha(),
    enabled: loginOpen && (tab === 'code' || !!mfaChallenge),
    staleTime: 10 * 60_000,
    retry: false,
  });
  // 配置拉取失败视为无需人机验证（旧行为）
  const captchaConfig: CaptchaConfig = captchaQuery.isError
    ? { type: 'none' }
    : (captchaQuery.data ?? { type: 'none' });
  const captchaLoading = captchaQuery.isFetching;

  const {
    captchaVerifyParam,
    isReady: captchaReady,
    reportResult: reportCaptchaResult,
  } = useAliyunCaptcha(captchaConfig, 'auth-captcha', captchaModalOpen);

  const needCaptcha =
    !!captchaConfig &&
    captchaConfig.type !== 'none' &&
    captchaConfig.type !== 'default' &&
    captchaConfig.type !== '';

  const resetForm = useCallback(() => {
    setTab('password');
    setForgotOpen(false);
    setCodeType('phone');
    passwordForm.reset();
    codeForm.reset();
    setError('');
    setCaptchaModalOpen(false);
    countdown.reset();
    setMfaChallenge(null);
    setMfaType('');
    setMfaCode('');
    setMfaUseRecovery(false);
    mfaCountdown.reset();
    setOneClickPageOpen(false);
  }, [
    passwordForm,
    codeForm,
    countdown,
    mfaCountdown,
    setTab,
    setForgotOpen,
    setCodeType,
    setError,
    setCaptchaModalOpen,
  ]);

  const handleClose = useCallback(() => {
    // 授权页展示期间按 Esc / 点关闭：先走 requestSpToken 的关闭路径清理全屏页面
    window.__amllOneClickSwitch?.();
    closeLogin();
    setTimeout(resetForm, 250);
  }, [closeLogin, resetForm]);

  const handleForgotOption1 = useCallback(() => {
    setForgotOpen(false);
    setTab('code');
    setError('');
  }, [setForgotOpen, setTab, setError]);

  const handleForgotOption2 = useCallback(() => {
    handleClose();
    navigate('/reset-password');
  }, [handleClose, navigate]);

  /** 跳转法律文档：先关弹窗，否则 Dialog 遮罩会盖住新页面 */
  const openLegalDoc = useCallback(
    (path: string) => {
      handleClose();
      navigate(path);
    },
    [handleClose, navigate]
  );

  // 倒计时逻辑由 useCountdown 提供

  // 实际发送验证码的 API 调用
  const sendCodeMutation = useMutation({
    mutationFn: (token: string) => {
      const dest = codeForm.getValues('dest');
      return api.sendCode({
        checkType: codeType,
        dest: dest.trim(),
        method: 'login',
        captchaType: needCaptcha ? (captchaConfig?.type ?? '') : '',
        captchaToken: token,
      });
    },
    onSuccess: () => {
      countdown.start(60);
      // 告诉 SDK 验证成功，关闭弹窗
      reportCaptchaResult(true);
      setCaptchaModalOpen(false);
    },
    onError: (e: Error) => {
      const msg = e.message || '验证码发送失败';
      if (e instanceof ApiError && e.code === 429) {
        // 上游限流（60s 内只能发一条），同样开始倒计时，避免连续点击继续请求
        countdown.start(60);
      }
      if (msg.includes('认证服务') || msg.includes('不可用') || msg.includes('人机验证')) {
        // 人机验证token被Casdoor拒绝，告诉 SDK 验证失败，SDK 自动重置供重试
        setError('人机验证失败，请重试');
        reportCaptchaResult(false);
      } else {
        // 验证本身通过，是其他错误
        setError(msg);
        reportCaptchaResult(true);
        setCaptchaModalOpen(false);
      }
    },
  });
  const sendingCode = sendCodeMutation.isPending;

  // 点击"获取验证码"后先检查账号存在性，通过后再做人机验证
  const checkUserMutation = useMutation({
    mutationFn: () => {
      const dest = codeForm.getValues('dest');
      return api.checkUser({ checkType: codeType, dest: dest.trim(), method: 'login' });
    },
    onMutate: () => {
      setError('');
    },
    onSuccess: () => {
      // 账号存在，打开人机验证弹窗
      if (needCaptcha) {
        setCaptchaPurpose('code');
        setCaptchaModalOpen(true);
      } else {
        // 无需人机验证，直接发送
        sendCodeMutation.mutate('');
      }
    },
    onError: (e: Error) => {
      const msg = e.message || '校验失败';
      if (msg.includes('未注册')) {
        setError(
          codeType === 'phone'
            ? '该手机号未绑定账号，请前往注册或绑定'
            : '该邮箱未绑定账号，请前往注册或绑定'
        );
      } else {
        setError(msg);
      }
    },
  });

  const handleSendCode = () => {
    const dest = codeForm.getValues('dest').trim();
    if (!dest) {
      setError(codeType === 'phone' ? '请输入手机号' : '请输入邮箱');
      return;
    }
    if (captchaLoading) {
      setError('正在加载验证码配置，请稍候');
      return;
    }
    checkUserMutation.mutate();
  };

  // 进入 MFA 二次验证
  const startMfa = (result: LoginMfaRequired) => {
    setMfaChallenge({ id: result.mfaChallengeId, methods: result.mfaMethods });
    const preferred = result.mfaMethods.find((m) => m.isPreferred) ?? result.mfaMethods[0];
    setMfaType(preferred?.mfaType ?? '');
    setMfaCode('');
    setMfaUseRecovery(false);
    setError('');
  };

  /** 所有登录方式共用的成功收尾：写入登录态、关弹窗、处理跳转 */
  const handleLoginSuccess = (result: LoginSuccess) => {
    login(result.token, result.user);
    handleClose();
    if (loginRedirect) {
      navigate(loginRedirect);
      clearLoginRedirect();
    }
  };

  // 一键登录入口是否可用（未配置 PNVS 时后端返回 false）
  // 只在登录框打开时查询：页面加载就探测会白白消耗一次接口调用
  const oneClickEnabledQuery = useQuery({
    queryKey: ['auth', 'oneclick-enabled'],
    queryFn: () => api.getOneClickEnabled(),
    enabled: loginOpen,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const oneClickEnabled = oneClickEnabledQuery.data?.enabled === true;
  // 点登录前的预检测结果：null 表示尚未检测完成
  const [oneClickSupported, setOneClickSupported] = useState<boolean | null>(readOneClickProbe);

  // 提前预热 SDK 并检测本机号码能力，点「登录」时可以直接拉起授权页
  useEffect(() => {
    if (!oneClickEnabled) return;
    warmupPhoneAuthSdk();
    if (oneClickSupported !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        const { accessToken, jwtToken } = await api.getOneClickAuthToken();
        const ok = await checkOneClickSupported(accessToken, jwtToken);
        if (!cancelled) {
          setOneClickSupported(ok);
          writeOneClickProbe(ok);
        }
      } catch (e) {
        if (cancelled) return;
        // 限流（429）不代表环境不支持：保持「未知」，下次打开登录框再试
        if (e instanceof ApiError && e.code === 429) return;
        setOneClickSupported(false);
        writeOneClickProbe(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [oneClickEnabled, oneClickSupported]);

  // 运营商授权页是否正在展示。展示期间需要临时关闭 Dialog 的模态限制，
  // 否则 Radix 会把焦点锁回弹窗、并让 body 失去点击能力，授权页输入和按钮都用不了。
  const [oneClickPageOpen, setOneClickPageOpen] = useState(false);
  // 授权页取号完成、换取本地登录态期间的全屏「正在登录」提示
  const [oneClickLoggingIn, setOneClickLoggingIn] = useState(false);
  // 本次一键登录是否已经成功拉起过授权页（用于区分「环境不支持」和「用户操作后失败」）
  const oneClickPageSeen = useRef(false);

  // 本机号码一键登录：取临时凭据 → 检测本机号码 → 拉起运营商授权页 → spToken 换本地 JWT
  const oneClickMutation = useMutation({
    mutationFn: async (options: { silent?: boolean } = {}) => {
      void options;
      oneClickPageSeen.current = false;
      setOneClickLoggingIn(false);
      const { accessToken, jwtToken } = await api.getOneClickAuthToken();
      const spToken = await requestSpToken(accessToken, jwtToken, {
        onPageShow: () => {
          oneClickPageSeen.current = true;
          setOneClickPageOpen(true);
        },
        onPageHide: () => setOneClickPageOpen(false),
      });
      // 用户取消授权 / 关闭授权页 / 切换其他方式，不提示错误
      if (!spToken) return null;
      // 授权页已关闭，换取登录态期间给出明确反馈，避免看起来「直接回到主页」
      setOneClickLoggingIn(true);
      return api.loginOneClick(spToken);
    },
    onSuccess: (result) => {
      setOneClickLoggingIn(false);
      if (!result) return;
      if (isMfaRequired(result)) {
        startMfa(result);
        return;
      }
      handleLoginSuccess(result);
    },
    onError: (e: Error, options) => {
      setOneClickLoggingIn(false);
      // 授权页都没拉起来（桌面环境 / 未开移动数据）时静默回退到表单，只打日志便于排查
      if (options?.silent && !oneClickPageSeen.current) {
        console.warn('[oneclick] 本机号码检测失败，回退登录表单：', e.message);
        return;
      }
      // 手机号未注册：后端附带注册票据与已验证手机号，跳注册页免重新验证手机号
      if (e instanceof ApiError && e.code === 4102 && e.details && typeof e.details === 'object') {
        const { signupTicket, phone } = e.details as { signupTicket?: unknown; phone?: unknown };
        if (typeof signupTicket === 'string' && signupTicket) {
          handleClose();
          navigate('/register', {
            state: {
              oneClickSignup: {
                ticket: signupTicket,
                phone: typeof phone === 'string' ? phone : '',
              },
            },
          });
          return;
        }
      }
      setError(e.message || '一键登录失败，请使用短信验证码或密码登录');
    },
  });

  // 打开登录弹窗先静默检测本机号码，检测到才拉起授权页；每个弹窗周期只尝试一次
  const oneClickAutoTried = useRef(false);
  useEffect(() => {
    if (!loginOpen) {
      oneClickAutoTried.current = false;
      setOneClickLoggingIn(false);
      return;
    }
    // 只有预检测「明确通过」才自动拉起：null（还没检测完）与 false 都等一等，
    // 避免在桌面端或蜂窝网络不可用时直接弹出一个必然失败的全屏授权页
    if (!oneClickEnabled || oneClickSupported !== true || oneClickAutoTried.current) return;
    oneClickAutoTried.current = true;
    // 立即开始检测：弹窗先显示「正在获取本机号码…」，避免密码表单闪一下
    oneClickMutation.mutate({ silent: true });
    // oneClickMutation 在弹窗生命周期内保持稳定，不加入依赖以免重复拉起授权页
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginOpen, oneClickEnabled, oneClickSupported]);

  // 密码登录
  const passwordLoginMutation = useMutation({
    mutationFn: (vars: PasswordFormValues) => api.login(vars.username, vars.password),
    onSuccess: (result) => {
      if (isMfaRequired(result)) {
        startMfa(result);
        return;
      }
      handleLoginSuccess(result);
    },
    onError: (e: Error) => setError(e.message || '登录失败'),
  });

  // 验证码登录
  const codeLoginMutation = useMutation({
    mutationFn: (vars: CodeFormValues) => api.loginByCode(vars.dest, vars.code),
    onSuccess: (result) => {
      if (isMfaRequired(result)) {
        startMfa(result);
        return;
      }
      handleLoginSuccess(result);
    },
    onError: (e: Error) => setError(e.message || '登录失败'),
  });

  // MFA 验证
  const mfaLoginMutation = useMutation({
    mutationFn: () => {
      if (!mfaChallenge) throw new Error('验证会话已失效');
      return api.verifyLoginMfa({
        challengeId: mfaChallenge.id,
        mfaType,
        passcode: mfaUseRecovery ? '' : mfaCode.trim(),
        recoveryCode: mfaUseRecovery ? mfaCode.trim() : '',
      });
    },
    onSuccess: (result) => {
      if (isMfaRequired(result)) {
        startMfa(result);
        return;
      }
      handleLoginSuccess(result);
    },
    onError: (e: Error) => {
      const msg = e.message || '验证失败';
      setError(msg);
      // 二次验证会话已失效（Casdoor session 丢失/过期），退回登录表单重新登录
      if (msg.includes('已过期')) {
        setMfaChallenge(null);
        setMfaType('');
        setMfaCode('');
        setMfaUseRecovery(false);
        mfaCountdown.reset();
      }
    },
  });

  // MFA 发送邮箱/短信验证码
  const sendMfaCodeMutation = useMutation({
    mutationFn: (token: string) => {
      if (!mfaChallenge) throw new Error('验证会话已失效');
      return api.sendLoginMfaCode({
        challengeId: mfaChallenge.id,
        mfaType,
        captchaType: needCaptcha ? (captchaConfig?.type ?? '') : '',
        captchaToken: token,
      });
    },
    onSuccess: () => {
      mfaCountdown.start(60);
      setError('');
      reportCaptchaResult(true);
      setCaptchaModalOpen(false);
    },
    onError: (e: Error) => {
      const msg = e.message || '验证码发送失败';
      if (e instanceof ApiError && e.code === 429) {
        // 上游限流（60s 内只能发一条），同样开始倒计时，避免连续点击继续请求
        mfaCountdown.start(60);
      }
      if (msg.includes('认证服务') || msg.includes('不可用') || msg.includes('人机验证')) {
        setError('人机验证失败，请重试');
        reportCaptchaResult(false);
      } else {
        setError(msg);
        reportCaptchaResult(true);
        setCaptchaModalOpen(false);
      }
    },
  });

  // 人机验证完成后自动发送验证码（按发起方分流）
  useEffect(() => {
    if (!captchaVerifyParam || !captchaModalOpen) return;
    if (captchaPurpose === 'mfa') {
      sendMfaCodeMutation.mutate(captchaVerifyParam);
    } else {
      sendCodeMutation.mutate(captchaVerifyParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captchaVerifyParam, captchaModalOpen]);

  const handleMfaSendCode = () => {
    if (mfaCountdown.running || sendMfaCodeMutation.isPending) return;
    if (captchaLoading) {
      setError('正在加载验证码配置，请稍候');
      return;
    }
    setError('');
    if (needCaptcha) {
      setCaptchaPurpose('mfa');
      setCaptchaModalOpen(true);
    } else {
      sendMfaCodeMutation.mutate('');
    }
  };

  const submitting = passwordLoginMutation.isPending || codeLoginMutation.isPending;

  const tabItems: { key: Tab; label: string }[] = [
    { key: 'password', label: '密码登录' },
    { key: 'code', label: '短信登录' },
  ];

  const sendBtnLabel = countdown.running
    ? `${countdown.count}s`
    : sendingCode
      ? '发送中…'
      : '获取验证码';
  const destValue = codeForm.watch('dest');

  return (
    <>
      {/* 授权页关闭后，换取本地登录态期间的小弹窗提示 */}
      {oneClickLoggingIn &&
        createPortal(
          <div className="fixed inset-0 z-[10001] flex items-center justify-center">
            <div className="flex flex-col items-center gap-3 rounded-xl border border-line bg-card px-8 py-6 shadow-2xl">
              <Loader2 className="h-7 w-7 animate-spin text-primary" />
              <p className="text-sm text-ink-2">正在登录…</p>
            </div>
          </div>,
          document.body
        )}
      <Dialog
        open={loginOpen}
        onOpenChange={(open) => !open && handleClose()}
        // 一键登录授权页展示 / 换登录态期间放开模态限制，否则焦点和点击会被弹窗劫持
        modal={!oneClickPageOpen && !oneClickLoggingIn}
      >
        <DialogContent
          className="flex h-auto max-w-[720px] gap-0 overflow-hidden rounded-xl border-line bg-card p-0 shadow-2xl md:h-[450px] md:max-h-[calc(100dvh-3rem)]"
          onInteractOutside={(e) => {
            // 授权页在弹窗之外渲染，点它不能被当成「点击弹窗外部」而关掉登录弹窗
            if (oneClickPageOpen || oneClickLoggingIn) e.preventDefault();
          }}
        >
          {/* 左侧：二维码登录 */}
          <div className="hidden w-[280px] flex-col items-center justify-center gap-4 border-r border-line bg-surface-2 p-6 md:flex">
            <h4 className="text-base font-semibold text-foreground">扫描二维码登录</h4>
            {loginOpen && (
              <QrLoginPanel
                onSuccess={(result) => {
                  handleLoginSuccess(result);
                }}
              />
            )}
          </div>

          {/* 右侧：表单 */}
          <div className="relative flex flex-1 flex-col p-6 sm:p-8">
            {loginNotice && (
              <div className="mb-4 rounded-md bg-primary-tint px-3 py-2 text-center text-xs font-medium text-primary">
                {loginNotice}
              </div>
            )}
            {/* 主体：二次验证 / 登录表单 共用一层 AnimatePresence，切换时左右滑入滑出 */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
              <AnimatePresence mode="wait">
                {mfaChallenge ? (
                  <motion.div
                    key="mfa"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 24 }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                    className="flex flex-1 flex-col"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setMfaChallenge(null);
                        setMfaType('');
                        setMfaCode('');
                        setMfaUseRecovery(false);
                        setError('');
                        mfaCountdown.reset();
                      }}
                      className="mb-4 flex items-center gap-1 text-sm text-ink-3 transition-colors hover:text-foreground"
                    >
                      <ArrowLeft className="h-4 w-4" />
                      返回登录
                    </button>

                    <h3 className="text-lg font-semibold text-foreground">二次验证</h3>
                    <p className="mt-1 text-sm text-ink-3">
                      请输入{mfaMethodLabel(mfaType)}完成验证
                    </p>

                    {mfaChallenge.methods.length > 1 && (
                      <div className="mt-4 flex flex-wrap gap-2">
                        {mfaChallenge.methods.map((m) => (
                          <button
                            key={m.mfaType}
                            type="button"
                            onClick={() => {
                              setMfaType(m.mfaType);
                              setMfaCode('');
                              setMfaUseRecovery(false);
                              setError('');
                            }}
                            className={`rounded-md border px-3 py-1.5 text-xs transition-colors ${
                              m.mfaType === mfaType
                                ? 'border-primary bg-primary-soft text-primary'
                                : 'border-line text-ink-3 hover:border-ink-3'
                            }`}
                          >
                            {mfaMethodLabel(m.mfaType)}
                          </button>
                        ))}
                      </div>
                    )}

                    {mfaCurrent?.maskedDest && (
                      <p className="mt-3 text-xs text-ink-3">发送至 {mfaCurrent.maskedDest}</p>
                    )}

                    <label className="mt-6 flex items-center gap-3 border-b border-line py-3">
                      <span className="w-12 shrink-0 text-sm text-ink-2">
                        {mfaUseRecovery ? '恢复码' : '验证码'}
                      </span>
                      <Input
                        autoFocus
                        type="text"
                        value={mfaCode}
                        onChange={(e) => setMfaCode(e.target.value)}
                        placeholder={mfaUseRecovery ? '请输入恢复码' : '请输入 6 位验证码'}
                        inputMode={mfaUseRecovery ? 'text' : 'numeric'}
                        maxLength={mfaUseRecovery ? 64 : 6}
                        className="h-auto flex-1 rounded-none border-none bg-transparent px-0 py-0 focus-visible:ring-0 focus-visible:border-none aria-invalid:ring-0 aria-invalid:border-none"
                      />
                      {(mfaType === 'email' || mfaType === 'sms') && !mfaUseRecovery && (
                        <button
                          type="button"
                          disabled={mfaCountdown.running || sendMfaCodeMutation.isPending}
                          onClick={handleMfaSendCode}
                          className="shrink-0 whitespace-nowrap text-xs font-medium text-primary transition-colors hover:underline disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {mfaCountdown.running
                            ? `${mfaCountdown.count}s`
                            : sendMfaCodeMutation.isPending
                              ? '发送中…'
                              : '获取验证码'}
                        </button>
                      )}
                    </label>

                    {mfaType === 'app' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMfaUseRecovery((v) => !v);
                          setMfaCode('');
                          setError('');
                        }}
                        className="mt-2 self-start text-xs text-primary hover:underline"
                      >
                        {mfaUseRecovery ? '使用验证器验证码' : '使用恢复码'}
                      </button>
                    )}

                    {error && <p className="mt-3 text-sm text-error">{error}</p>}

                    <div className="mt-auto space-y-3 pt-6">
                      <Button
                        type="button"
                        disabled={!mfaCode.trim() || mfaLoginMutation.isPending}
                        onClick={() => mfaLoginMutation.mutate()}
                        className="w-full"
                        {...buttonTap}
                      >
                        {mfaLoginMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                        {mfaLoginMutation.isPending ? '验证中…' : '验证'}
                      </Button>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="login"
                    initial={{ opacity: 0, x: -24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                    className="flex flex-1 flex-col"
                  >
                    {/* 本机号码检测在弹窗打开时自动进行，未检测到号码时直接展示表单 */}

                    {/* Tab 切换 */}
                    <div className="mb-6 flex items-center justify-center gap-8">
                      {tabItems.map((t) => (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => {
                            setTab(t.key);
                            setError('');
                            // 切到短信登录 tab 时默认 phone
                            if (t.key === 'code') setCodeType('phone');
                          }}
                          className="py-1.5 text-base font-medium transition-colors"
                        >
                          <span
                            className={
                              tab === t.key && !(t.key === 'code' && codeType === 'email')
                                ? 'text-primary'
                                : 'text-ink-3 hover:text-ink-2'
                            }
                          >
                            {t.label}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* 表单内容：统一用 AnimatePresence 管理所有视图切换 */}
                    <AnimatePresence mode="wait">
                      {/* 忘记密码菜单 */}
                      {tab === 'password' && forgotOpen && (
                        <motion.div
                          key="forgot-menu"
                          initial={{ opacity: 0, x: 20 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -20 }}
                          transition={{ duration: 0.2, ease: 'easeOut' }}
                          className="flex flex-1 flex-col"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setForgotOpen(false);
                              setError('');
                            }}
                            className="mb-4 flex items-center gap-1 text-sm text-ink-3 transition-colors hover:text-foreground"
                          >
                            <ArrowLeft className="h-4 w-4" />
                            返回登录
                          </button>

                          <div className="space-y-3">
                            <button
                              type="button"
                              onClick={handleForgotOption1}
                              className="w-full rounded-lg border border-line bg-card px-4 py-3 text-left transition-colors hover:border-primary hover:bg-primary-soft"
                            >
                              <p className="text-sm font-medium text-foreground">
                                发送短信快速登录
                              </p>
                              <p className="mt-1 text-xs text-ink-3">使用绑定的手机号登陆账号</p>
                            </button>
                            <button
                              type="button"
                              onClick={handleForgotOption2}
                              className="w-full rounded-lg border border-line bg-card px-4 py-3 text-left transition-colors hover:border-primary hover:bg-primary-soft"
                            >
                              <p className="text-sm font-medium text-foreground">去找回密码</p>
                              <p className="mt-1 text-xs text-ink-3">
                                通过绑定的手机号/邮箱重置密码
                              </p>
                            </button>
                          </div>
                        </motion.div>
                      )}

                      {/* 密码登录表单 */}
                      {tab === 'password' && !forgotOpen && (
                        <motion.div
                          key="password-form"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.15, ease: 'easeOut' }}
                          className="flex flex-1 flex-col"
                        >
                          <Form {...passwordForm}>
                            <form
                              onSubmit={passwordForm.handleSubmit((v) =>
                                passwordLoginMutation.mutate(v)
                              )}
                              className="flex flex-1 flex-col"
                            >
                              <FormField
                                control={passwordForm.control}
                                name="username"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel className="sr-only">账号</FormLabel>
                                    <FormControl>
                                      <label className="flex items-center gap-3 border-b border-line py-3">
                                        <span className="w-12 shrink-0 text-sm text-ink-2">
                                          账号
                                        </span>
                                        <Input
                                          type="text"
                                          placeholder="请输入用户名"
                                          autoComplete="username"
                                          className="h-auto flex-1 rounded-none border-none bg-transparent px-0 py-0 focus-visible:ring-0 focus-visible:border-none aria-invalid:ring-0 aria-invalid:border-none"
                                          {...field}
                                        />
                                      </label>
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={passwordForm.control}
                                name="password"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel className="sr-only">密码</FormLabel>
                                    <FormControl>
                                      <label className="flex items-center gap-3 border-b border-line py-3">
                                        <span className="w-12 shrink-0 text-sm text-ink-2">
                                          密码
                                        </span>
                                        <PasswordInput
                                          value={field.value}
                                          onChange={field.onChange}
                                        />
                                      </label>
                                    </FormControl>
                                    <div className="flex items-center justify-end">
                                      <button
                                        type="button"
                                        className="whitespace-nowrap text-xs text-primary hover:underline"
                                        onClick={() => setForgotOpen(true)}
                                      >
                                        忘记密码?
                                      </button>
                                    </div>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              {error && <p className="mt-3 text-sm text-error">{error}</p>}

                              <div className="mt-auto space-y-3 pt-6">
                                <div className="flex gap-3">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    {...buttonTap}
                                    onClick={() => {
                                      handleClose();
                                      navigate('/register');
                                    }}
                                    className="flex-1 text-foreground"
                                  >
                                    注册
                                  </Button>
                                  <Button
                                    type="submit"
                                    disabled={submitting}
                                    {...buttonTap}
                                    className="flex-1"
                                  >
                                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                                    {submitting ? '登录中…' : '登录'}
                                  </Button>
                                </div>
                              </div>
                            </form>
                          </Form>
                        </motion.div>
                      )}

                      {/* 验证码登录表单*/}
                      {tab === 'code' && (
                        <motion.div
                          key="code-form"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.15, ease: 'easeOut' }}
                          className="flex flex-1 flex-col"
                        >
                          <Form {...codeForm}>
                            <form
                              onSubmit={codeForm.handleSubmit((v) => codeLoginMutation.mutate(v))}
                              className="flex flex-1 flex-col"
                            >
                              <div>
                                {/* {手机号|邮箱} + 获取验证码*/}
                                <FormField
                                  control={codeForm.control}
                                  name="dest"
                                  render={({ field }) => (
                                    <FormItem>
                                      <FormLabel className="sr-only">
                                        {codeType === 'phone' ? '手机号' : '邮箱'}
                                      </FormLabel>
                                      <FormControl>
                                        <label className="flex items-center gap-3 border-b border-line py-3">
                                          <span className="w-12 shrink-0 text-sm text-ink-2">
                                            {codeType === 'phone' ? '手机号' : '邮箱'}
                                          </span>
                                          <Input
                                            type={codeType === 'phone' ? 'text' : 'email'}
                                            placeholder={
                                              codeType === 'phone' ? '请输入手机号' : '请输入邮箱'
                                            }
                                            autoComplete={codeType === 'phone' ? 'tel' : 'email'}
                                            className="h-auto flex-1 rounded-none border-none bg-transparent px-0 py-0 focus-visible:ring-0 focus-visible:border-none aria-invalid:ring-0 aria-invalid:border-none"
                                            {...field}
                                          />
                                          <button
                                            type="button"
                                            disabled={
                                              countdown.running || sendingCode || !destValue.trim()
                                            }
                                            onClick={handleSendCode}
                                            className="shrink-0 whitespace-nowrap text-xs font-medium text-primary transition-colors hover:underline disabled:cursor-not-allowed disabled:opacity-60"
                                          >
                                            {sendBtnLabel}
                                          </button>
                                        </label>
                                      </FormControl>
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />

                                {/* 验证码 */}
                                <FormField
                                  control={codeForm.control}
                                  name="code"
                                  render={({ field }) => (
                                    <FormItem>
                                      <FormLabel className="sr-only">验证码</FormLabel>
                                      <FormControl>
                                        <label className="flex items-center gap-3 border-b border-line py-3">
                                          <span className="w-12 shrink-0 text-sm text-ink-2">
                                            验证码
                                          </span>
                                          <Input
                                            type="text"
                                            placeholder="请输入验证码"
                                            inputMode="numeric"
                                            className="h-auto flex-1 rounded-none border-none bg-transparent px-0 py-0 focus-visible:ring-0 focus-visible:border-none aria-invalid:ring-0 aria-invalid:border-none"
                                            {...field}
                                          />
                                        </label>
                                      </FormControl>
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />
                              </div>

                              {error && <p className="mt-3 text-sm text-error">{error}</p>}

                              <div className="mt-auto space-y-3 pt-6">
                                <div className="flex gap-3">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    {...buttonTap}
                                    onClick={() => {
                                      handleClose();
                                      navigate('/register');
                                    }}
                                    className="flex-1 text-foreground"
                                  >
                                    注册
                                  </Button>
                                  <Button
                                    type="submit"
                                    disabled={submitting}
                                    {...buttonTap}
                                    className="flex-1"
                                  >
                                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                                    {submitting ? '登录中…' : '登录'}
                                  </Button>
                                </div>
                              </div>
                            </form>
                          </Form>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* 其他方式登录 */}
                    <div className="mt-6">
                      <div className="relative mb-4 flex items-center justify-center">
                        <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
                        <span className="relative bg-card px-3 text-xs text-ink-3">
                          其他方式登录
                        </span>
                      </div>
                      <div className="flex items-center justify-center gap-6">
                        {/* GitHub 登录：先取授权地址（带上设备头）再整页跳转；失败退回无设备信息的直跳 */}
                        <a
                          href={api.githubLoginURL()}
                          onClick={(e) => {
                            e.preventDefault();
                            handleClose();
                            void api
                              .githubLoginStartURL()
                              .then((url) => {
                                window.location.href = url;
                              })
                              .catch(() => {
                                window.location.href = api.githubLoginURL();
                              });
                          }}
                          className="flex flex-col items-center gap-1 text-ink-3 transition-colors hover:text-primary"
                        >
                          <Github className="h-6 w-6" />
                          <span className="text-[11px]">GitHub 登录</span>
                        </a>
                        <button
                          type="button"
                          className="flex flex-col items-center gap-1 text-ink-3 transition-colors hover:text-primary"
                          onClick={() => {
                            setTab('code');
                            setCodeType('email');
                            setError('');
                            codeForm.reset({ dest: '', code: '' });
                            countdown.reset();
                          }}
                        >
                          <Mail className="h-6 w-6" />
                          <span className="text-[11px]">邮箱登录</span>
                        </button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* 协议 */}
            <p className="mt-5 text-center text-[11px] leading-relaxed text-ink-3">
              登录或完成注册即代表你同意
              <button
                type="button"
                className="whitespace-nowrap text-primary hover:underline"
                onClick={() => openLegalDoc('/terms')}
              >
                用户协议
              </button>
              和
              <button
                type="button"
                className="whitespace-nowrap text-primary hover:underline"
                onClick={() => openLegalDoc('/privacy')}
              >
                隐私政策
              </button>
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* 人机验证弹窗*/}
      <AnimatePresence>
        {captchaModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-[220] flex items-center justify-center bg-black/40 px-4"
            onClick={() => setCaptchaModalOpen(false)}
          >
            <motion.div
              initial={{ scale: 0.95, y: 8 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="w-full max-w-sm rounded-lg border border-line bg-card p-5 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="text-sm font-medium text-foreground">请完成人机验证</span>
                <button
                  type="button"
                  onClick={() => setCaptchaModalOpen(false)}
                  className="text-ink-3 transition-colors hover:text-foreground"
                  aria-label="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-[44px]">
                {!captchaReady && (
                  <div className="flex items-center justify-center py-3">
                    <Loader2 className="h-5 w-5 animate-spin text-ink-3" />
                  </div>
                )}
                <div id="auth-captcha" />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/** 密码输入框：带显示/隐藏切换（RHF 受控） */
function PasswordInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <>
      <Input
        type={show ? 'text' : 'password'}
        placeholder="请输入密码"
        autoComplete="current-password"
        className="h-auto flex-1 rounded-none border-none bg-transparent px-0 py-0 shadow-none focus-visible:ring-0 focus-visible:border-none aria-invalid:ring-0 aria-invalid:border-none"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        className="text-ink-3 transition-colors hover:text-ink-2"
        aria-label={show ? '隐藏密码' : '显示密码'}
      >
        {show ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
      </button>
    </>
  );
}
