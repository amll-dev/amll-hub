import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import {
  avatarFileAtom,
  avatarPreviewAtom,
  registerErrorAtom,
  registerCaptchaOpenAtom,
  registerCaptchaTargetAtom,
  resetRegisterForm,
} from '@/atoms/registerForm';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, Camera, Eye, EyeOff, Loader2, X } from 'lucide-react';
import { z } from 'zod';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { useAliyunCaptcha } from '@/hooks/useAliyunCaptcha';
import { useCountdown } from '@/hooks/useCountdown';
import { api, ApiError } from '@/lib/api';
import { compressImageAreaTo, type CropArea } from '@/lib/image';
import { queryKeys } from '@/lib/query';
import { buttonTap } from '@/lib/motion';
import type { CaptchaConfig } from '@/lib/auth';
import { isMfaRequired } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import type { Control, FieldPath } from 'react-hook-form';
import type { ReactNode } from 'react';
import { PageContainer } from '@/components/PageContainer';
import { ImageCropDialog } from '@/components/shared/ImageCropDialog';

/** 注册表单 schema：字段必填 + 密码长度 + 两次密码一致；一键注册时手机号已验证，免手机验证码 */
const makeRegisterSchema = (oneClickMode: boolean) =>
  z
    .object({
      username: z.string().trim().min(1, '请输入用户名'),
      displayName: z.string().trim().min(1, '请输入昵称'),
      password: z
        .string()
        .min(8, '密码长度必须至少为 8 个字符')
        .refine(
          (v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v),
          '密码必须包含至少一个大写字母、一个小写字母和一个数字'
        ),
      confirmPassword: z.string().min(1, '请再次输入密码'),
      phone: z.string().trim().min(1, '请输入手机号'),
      phoneCode: oneClickMode ? z.string() : z.string().trim().min(1, '请输入手机验证码'),
      email: z.string().trim().min(1, '请输入邮箱').email('邮箱格式不正确'),
      emailCode: z.string().trim().min(1, '请输入邮箱验证码'),
    })
    .refine((d) => d.password === d.confirmPassword, {
      message: '两次输入的密码不一致',
      path: ['confirmPassword'],
    });
type RegisterValues = z.infer<ReturnType<typeof makeRegisterSchema>>;

/** 一键登录跳转注册页时携带的注册状态 */
interface OneClickSignupState {
  ticket: string;
  phone: string;
}

/** 表单输入框统一样式（在 Input 基础上加表单高度） */
const fieldClass = 'h-11 bg-card px-4';

/** 验证码组标题样式：与 FormLabel 的间距/字重保持一致 */
const codeLabelClass = 'mb-2 block text-sm font-normal text-ink-2';

export function Register() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, openLogin, loginRedirect, clearLoginRedirect } = useAuth();
  // 一键登录命中未注册手机号后跳来本页：携带一次性注册票据与已验证手机号
  const oneClickSignup = useMemo<OneClickSignupState | null>(() => {
    const state = location.state as { oneClickSignup?: unknown } | null;
    const raw = state?.oneClickSignup;
    if (!raw || typeof raw !== 'object') return null;
    const { ticket, phone } = raw as { ticket?: unknown; phone?: unknown };
    if (typeof ticket !== 'string' || !ticket.trim()) return null;
    return { ticket, phone: typeof phone === 'string' ? phone : '' };
  }, [location.state]);
  // 来自 GitHub 绑定流程的凭证（/register#token=<uuid>，放在 fragment 中避免入日志）
  const bindToken = useMemo(() => {
    const hash = window.location.hash.replace(/^#/, '');
    return new URLSearchParams(hash).get('token') ?? '';
  }, []);

  // 页面状态存全局 atoms（卸载时复位，语义同原 useState）
  const [avatarFile, setAvatarFile] = useAtom(avatarFileAtom);
  const [avatarPreview, setAvatarPreview] = useAtom(avatarPreviewAtom);
  const [error, setError] = useAtom(registerErrorAtom);
  // 一键票据失效或用户主动切换时退回普通注册（短信验证码）；按票据记录失效状态，
  // 重新一键登录拿到新票据后自动恢复一键注册模式
  const [oneClickFallback, setOneClickFallback] = useState<{
    ticket: string;
    notice: string;
  } | null>(null);
  const oneClickMode =
    oneClickSignup !== null && oneClickFallback?.ticket !== oneClickSignup.ticket;
  const oneClickFallbackNotice =
    oneClickSignup && oneClickFallback?.ticket === oneClickSignup.ticket
      ? oneClickFallback.notice
      : '';
  const switchToSmsRegister = (notice: string) => {
    if (!oneClickSignup) return;
    setOneClickFallback({ ticket: oneClickSignup.ticket, notice });
    setError('');
  };
  // 账号已创建但自动登录失败：用中性提示引导手动登录，不再走红色错误框
  // （走错误框会让用户以为注册失败，再点一次注册必然撞「用户名已存在」）
  const [manualLogin, setManualLogin] = useState(false);

  // 验证码相关
  const [captchaModalOpen, setCaptchaModalOpen] = useAtom(registerCaptchaOpenAtom);
  // 记录当前是给哪个目标发送验证码："phone" | "email"
  const [captchaTarget, setCaptchaTarget] = useAtom(registerCaptchaTargetAtom);
  const phoneCountdown = useCountdown();
  const emailCountdown = useCountdown();

  // 离开页面时复位（含撤销头像预览的 objectURL）
  useEffect(() => () => resetRegisterForm(), []);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // 待裁剪的原图：确认缩放后才写回 avatarFile，保证上传的是裁切压缩后的文件
  const [rawAvatarFile, setRawAvatarFile] = useState<File | null>(null);
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [avatarProcessing, setAvatarProcessing] = useState(false);

  const registerSchema = useMemo(() => makeRegisterSchema(oneClickMode), [oneClickMode]);
  const form = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      username: '',
      displayName: '',
      password: '',
      confirmPassword: '',
      phone: oneClickSignup?.phone ?? '',
      phoneCode: '',
      email: '',
      emailCode: '',
    },
  });

  // 一键注册：手机号以已验证号码为准，同步写回表单（并保持只读）
  useEffect(() => {
    if (!oneClickSignup) return;
    form.setValue('phone', oneClickSignup.phone);
  }, [oneClickSignup, form]);
  const password = form.watch('password');
  const confirmPassword = form.watch('confirmPassword');
  const phone = form.watch('phone');
  const email = form.watch('email');

  // 验证码配置（与 AuthDialog 共用缓存）
  const captchaQuery = useQuery({
    queryKey: queryKeys.captcha,
    queryFn: () => api.getCaptcha(),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const captchaConfig: CaptchaConfig = captchaQuery.isError
    ? { type: 'none' }
    : (captchaQuery.data ?? { type: 'none' });
  const captchaLoading = captchaQuery.isFetching;

  // GitHub 绑定场景：拉取 GitHub 资料用于预填
  const bindInfoQuery = useQuery({
    queryKey: ['github-bind-info', bindToken],
    queryFn: () => api.getGithubBindInfo(bindToken),
    enabled: !!bindToken,
    retry: false,
  });
  const bindInfo = bindInfoQuery.data;

  useEffect(() => {
    if (!bindInfo) return;
    form.reset({
      username: bindInfo.githubLogin,
      displayName: bindInfo.githubLogin,
      email: bindInfo.githubEmail || '',
      password: '',
      confirmPassword: '',
      phone: '',
      phoneCode: '',
      emailCode: '',
    });
  }, [bindInfo, form]);

  useEffect(() => {
    if (bindInfoQuery.isError) {
      setError('授权已过期，请重新使用 GitHub 登录');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindInfoQuery.isError]);

  const {
    captchaVerifyParam,
    isReady: captchaReady,
    reportResult: reportCaptchaResult,
  } = useAliyunCaptcha(captchaConfig, 'register-captcha', captchaModalOpen);

  const needCaptcha =
    !!captchaConfig &&
    captchaConfig.type !== 'none' &&
    captchaConfig.type !== 'default' &&
    captchaConfig.type !== '';

  // 倒计时由 useCountdown 提供

  // 头像选择：先弹裁剪框调缩放，确认后再压缩（与个人中心「更换头像」一致）
  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // 清空 value，取消弹窗后重选同一张图也能再次触发 change
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('请选择图片文件');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('图片大小不能超过 50MB');
      return;
    }
    setError('');
    setRawAvatarFile(file);
    setAvatarDialogOpen(true);
  };

  const closeAvatarDialog = () => {
    setAvatarDialogOpen(false);
    setRawAvatarFile(null);
  };

  const handleAvatarConfirm = async (crop: CropArea) => {
    if (!rawAvatarFile) return;
    setAvatarProcessing(true);
    try {
      const compressed = await compressImageAreaTo(rawAvatarFile, crop, {
        width: 512,
        height: 512,
        maxSizeMB: 0.4,
        initialQuality: 0.92,
      });
      if (avatarPreview) URL.revokeObjectURL(avatarPreview);
      setAvatarFile(compressed);
      setAvatarPreview(URL.createObjectURL(compressed));
      closeAvatarDialog();
    } catch (err) {
      // 压缩会拒绝 SVG 与超高分辨率图；错误必须显示出来，
      // 同时收起裁切弹窗，否则提示被遮罩挡住，用户只看到弹窗没反应
      closeAvatarDialog();
      setError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setAvatarProcessing(false);
    }
  };

  // 实际发送验证码（target: phone / email）
  const sendCodeMutation = useMutation({
    mutationFn: (vars: { target: 'phone' | 'email'; dest: string; token: string }) =>
      api.sendCode({
        checkType: vars.target,
        dest: vars.dest,
        method: 'signup',
        captchaType: needCaptcha ? (captchaConfig?.type ?? '') : '',
        captchaToken: vars.token,
      }),
    onSuccess: (_d, vars) => {
      if (vars.target === 'phone') phoneCountdown.start(60);
      else emailCountdown.start(60);
      reportCaptchaResult(true);
      setCaptchaModalOpen(false);
    },
    onError: (e: Error) => {
      const msg = e.message || '验证码发送失败';
      if (msg.includes('认证服务') || msg.includes('不可用')) {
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

  // 点击发送验证码：先检查账号是否已注册，再走人机验证
  const checkUserMutation = useMutation({
    mutationFn: (vars: { target: 'phone' | 'email'; dest: string }) =>
      api.checkUser({ checkType: vars.target, dest: vars.dest, method: 'signup' }),
    onMutate: () => setError(''),
    onSuccess: (_d, vars) => {
      if (needCaptcha) {
        setCaptchaModalOpen(true);
      } else {
        sendCodeMutation.mutate({ target: vars.target, dest: vars.dest, token: '' });
      }
    },
    onError: (e: Error, vars) => {
      const msg = e.message || '校验失败';
      if (msg.includes('已存在')) {
        setError(
          vars.target === 'phone' ? '该手机号已注册，请直接登录' : '该邮箱已注册，请直接登录'
        );
      } else {
        setError(msg);
      }
    },
  });

  const handleSendCode = (target: 'phone' | 'email') => {
    const dest = (target === 'phone' ? phone : email).trim();
    if (!dest) {
      setError(target === 'phone' ? '请先输入手机号' : '请先输入邮箱');
      return;
    }
    if (captchaLoading) {
      setError('正在加载验证码配置，请稍候');
      return;
    }
    setCaptchaTarget(target);
    setError('');
    checkUserMutation.mutate({ target, dest });
  };

  // 人机验证完成后自动发送（弹窗保持打开，发送成功后才关闭）
  useEffect(() => {
    if (captchaVerifyParam && captchaModalOpen) {
      const dest = (captchaTarget === 'phone' ? phone : email).trim();
      sendCodeMutation.mutate({ target: captchaTarget, dest, token: captchaVerifyParam });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captchaVerifyParam, captchaModalOpen]);

  // 提交注册：注册 → 自动登录 → 上传头像（失败不阻塞）
  // GitHub 绑定场景改为调用 bind/register，后端直接返回登录态与绑定结果
  const registerMutation = useMutation({
    mutationFn: async (vars: RegisterValues) => {
      if (bindToken) {
        return api.githubBindRegister({
          token: bindToken,
          username: vars.username,
          password: vars.password,
          phone: vars.phone,
          code: vars.phoneCode,
          email: vars.email,
          emailCode: vars.emailCode,
          displayName: vars.displayName,
        });
      }
      await api.register({
        username: vars.username,
        password: vars.password,
        phone: vars.phone,
        code: oneClickMode ? '' : vars.phoneCode,
        email: vars.email,
        emailCode: vars.emailCode,
        displayName: vars.displayName,
        ...(oneClickMode && oneClickSignup ? { oneClickTicket: oneClickSignup.ticket } : {}),
      });
      try {
        return await api.login(vars.username, vars.password);
      } catch {
        // 账号已经建好了，只是自动登录失败：返回标记让 onSuccess 走「请手动登录」分支
        return { loginFailed: true } as const;
      }
    },
    onMutate: () => {
      setError('');
      setManualLogin(false);
    },
    onSuccess: async (result) => {
      if ('loginFailed' in result) {
        setManualLogin(true);
        return;
      }
      if (isMfaRequired(result)) {
        // 注册同样成功了，只是登录被二次验证打断，也需要走手动登录提示
        setManualLogin(true);
        return;
      }
      login(result.token, result.user);
      if (avatarFile) {
        try {
          await api.uploadAvatar(avatarFile);
        } catch {
          // 头像上传失败不阻塞
        }
      }
      if (bindToken) {
        // 必须 await 完再跳转：落地页会立刻读绑定状态，
        // 先跳会看到「尚未绑定 GitHub」，用户以为绑定丢了
        try {
          await api.completeGithubBind(bindToken);
          navigate('/profile/migration?githubBound=1');
        } catch (e) {
          const msg = e instanceof Error ? e.message : '绑定失败';
          // 此时账号已注册并登录，只是 GitHub 没绑上，必须把原因说清楚
          toast.error(`GitHub 绑定未完成：${msg}`);
          navigate('/profile/migration');
        }
        return;
      }
      if (loginRedirect) {
        navigate(loginRedirect);
        clearLoginRedirect();
        return;
      }
      navigate('/profile');
    },
    onError: (e: Error) => {
      // 一键注册票据失效（过期 / Redis 丢票）：退回普通注册，保留已填字段改用短信验证码
      if (oneClickMode && e instanceof ApiError && e.code === 4106) {
        switchToSmsRegister(
          '一键注册凭证已失效，已切换为短信验证码注册，请重新获取并填写手机验证码，或点击「重新一键登录」重新验证。'
        );
        return;
      }
      setError(e.message || '注册失败');
    },
  });

  const submitting = registerMutation.isPending;
  const sendingPhoneCode =
    (checkUserMutation.isPending && captchaTarget === 'phone') ||
    (sendCodeMutation.isPending && sendCodeMutation.variables?.target === 'phone');
  const sendingEmailCode =
    (checkUserMutation.isPending && captchaTarget === 'email') ||
    (sendCodeMutation.isPending && sendCodeMutation.variables?.target === 'email');

  const phoneBtnLabel = phoneCountdown.running
    ? `${phoneCountdown.count}s`
    : sendingPhoneCode
      ? '发送中…'
      : '获取验证码';

  const emailBtnLabel = emailCountdown.running
    ? `${emailCountdown.count}s`
    : sendingEmailCode
      ? '发送中…'
      : '获取验证码';

  return (
    <PageContainer width="form">
      <div className="rounded-xl border border-line bg-card p-8 shadow-sm">
        <h1 className="mb-6 text-center text-2xl font-bold tracking-tight text-foreground">
          {bindToken ? '注册并绑定 GitHub' : '注册账号'}
        </h1>

        {bindInfo && (
          <div className="mb-6 flex items-center gap-3 rounded-lg border border-line bg-surface-2 p-4">
            {bindInfo.githubAvatar ? (
              <img
                src={bindInfo.githubAvatar}
                alt={bindInfo.githubLogin}
                width={40}
                height={40}
                className="h-10 w-10 rounded-full object-cover"
              />
            ) : null}
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">
                即将绑定：{bindInfo.githubLogin}
              </p>
              {bindInfo.githubEmail && (
                <p className="truncate text-xs text-ink-3">{bindInfo.githubEmail}</p>
              )}
            </div>
          </div>
        )}

        {oneClickMode && oneClickSignup && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-primary-soft px-4 py-3 text-sm text-ink-2">
            <span>
              <span className="font-medium text-primary">{oneClickSignup.phone}</span>{' '}
              已通过本机号码验证，注册时无需重新验证手机号。
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                switchToSmsRegister('已切换为短信验证码注册，请获取并填写手机验证码。')
              }
            >
              改用短信验证码
            </Button>
          </div>
        )}

        {oneClickFallbackNotice && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm text-ink-2">
            <span>{oneClickFallbackNotice}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => openLogin()}>
              重新一键登录
            </Button>
          </div>
        )}

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((v) => registerMutation.mutate(v))}
            className="space-y-5"
          >
            {/* 头像（可选）*/}
            <div className="flex justify-center">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                onChange={handleAvatarChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border-2 border-line bg-surface-2 transition-colors hover:border-primary"
              >
                {avatarPreview || bindInfo?.githubAvatar ? (
                  <img
                    src={avatarPreview || bindInfo?.githubAvatar}
                    alt="头像预览"
                    width={80}
                    height={80}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-1 text-ink-3">
                    <Camera className="h-5 w-5" />
                    <span className="text-xs">头像</span>
                  </div>
                )}
              </button>
            </div>
            <p className="-mt-2 text-center text-xs text-ink-3">
              {bindInfo?.githubAvatar && !avatarPreview
                ? '将使用你的 GitHub 头像，点击可更换'
                : '头像可选，其余均为必填'}
            </p>

            <ImageCropDialog
              open={avatarDialogOpen}
              file={rawAvatarFile}
              pending={avatarProcessing}
              onCancel={closeAvatarDialog}
              onConfirm={({ crop }) => void handleAvatarConfirm(crop)}
              title="上传头像"
              hint="拖动选区调整构图，比例固定 1:1"
              aspect={1}
            />

            {/* 两列布局：用户名 + 昵称 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormFields
                control={form.control}
                name="username"
                label="用户名"
                fieldClass={fieldClass}
              />
              <FormFields
                control={form.control}
                name="displayName"
                label="昵称"
                fieldClass={fieldClass}
              />
            </div>

            {/* 两列布局：密码 + 确认密码 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormFieldPassword
                control={form.control}
                name="password"
                label="密码"
                placeholder="至少 8 位，含大小写字母和数字"
                fieldClass={fieldClass}
              />
              <FormFieldPassword
                control={form.control}
                name="confirmPassword"
                label="确认密码"
                placeholder="请再次输入密码"
                fieldClass={fieldClass}
                hint={
                  confirmPassword && confirmPassword !== password ? (
                    <p className="mt-1.5 text-xs text-error">两次输入的密码不一致</p>
                  ) : undefined
                }
              />
            </div>

            {/* 手机号 + 手机验证码（一键登录注册时手机号已验证，只读展示并免验证码） */}
            {oneClickMode ? (
              <FormField
                control={form.control}
                name="phone"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-sm font-normal text-ink-2">手机号</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="text"
                        readOnly
                        aria-readonly="true"
                        className={`${fieldClass} cursor-not-allowed bg-surface-2 text-ink-2`}
                      />
                    </FormControl>
                    <p className="mt-1.5 text-xs text-ink-3">已通过本机号码验证，无需重新验证</p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormFieldPhone
                  control={form.control}
                  name="phone"
                  label="手机号"
                  fieldClass={fieldClass}
                />
                <div>
                  <label className={codeLabelClass}>手机验证码</label>
                  <div className="flex gap-2">
                    <FormFields
                      control={form.control}
                      name="phoneCode"
                      placeholder="短信验证码"
                      inputMode="numeric"
                      fieldClass={`${fieldClass} flex-1`}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={phoneCountdown.running || sendingPhoneCode || !phone.trim()}
                      onClick={() => handleSendCode('phone')}
                      className="h-11 shrink-0 px-4 font-medium"
                    >
                      {phoneBtnLabel}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* 邮箱 + 邮箱验证码 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormFieldEmail
                control={form.control}
                name="email"
                label="邮箱"
                fieldClass={fieldClass}
              />
              <div>
                <label className={codeLabelClass}>邮箱验证码</label>
                <div className="flex gap-2">
                  <FormFields
                    control={form.control}
                    name="emailCode"
                    placeholder="邮件验证码"
                    inputMode="numeric"
                    fieldClass={`${fieldClass} flex-1`}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={emailCountdown.running || sendingEmailCode || !email.trim()}
                    onClick={() => handleSendCode('email')}
                    className="h-11 shrink-0 px-4 font-medium"
                  >
                    {emailBtnLabel}
                  </Button>
                </div>
              </div>
            </div>

            {error && <p className="text-sm text-error">{error}</p>}

            {manualLogin && (
              <div className="rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink-2">
                <p>账号已注册成功，但自动登录没有完成。请使用刚才的用户名和密码手动登录。</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => openLogin()}
                >
                  去登录
                </Button>
              </div>
            )}

            <Button
              type="submit"
              disabled={submitting || manualLogin}
              {...buttonTap}
              className="w-full"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? '注册中…' : '注册'}
            </Button>

            <Link
              to="/"
              className="flex items-center justify-center gap-1 text-sm text-ink-3 transition-colors hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
              返回主页
            </Link>
          </form>
        </Form>
      </div>

      {/* 人机验证弹窗 */}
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
                <div id="register-captcha" />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </PageContainer>
  );
}

/** 注册表单字段公共 props */
interface RegisterFieldProps {
  control: Control<RegisterValues>;
  name: FieldPath<RegisterValues>;
  label?: string;
  placeholder?: string;
  fieldClass?: string;
  type?: string;
  autoComplete?: string;
  inputMode?: 'text' | 'tel' | 'email' | 'numeric';
  hint?: ReactNode;
}

/** 通用文本字段：label + Input + 错误信息 */
function FormFields({
  control,
  name,
  label,
  placeholder,
  fieldClass,
  type = 'text',
  autoComplete,
  inputMode,
}: RegisterFieldProps) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          {label && <FormLabel className="text-sm font-normal text-ink-2">{label}</FormLabel>}
          <FormControl>
            <Input
              type={type}
              placeholder={placeholder ?? (label ? `请输入${label}` : '')}
              autoComplete={autoComplete}
              inputMode={inputMode}
              className={fieldClass}
              {...field}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** 密码字段：带显示/隐藏切换 */
function FormFieldPassword({
  control,
  name,
  label,
  placeholder,
  fieldClass,
  hint,
}: RegisterFieldProps) {
  const [show, setShow] = useState(false);
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          {label && <FormLabel className="text-sm font-normal text-ink-2">{label}</FormLabel>}
          <FormControl>
            <div className="relative">
              <Input
                type={show ? 'text' : 'password'}
                placeholder={placeholder}
                autoComplete="new-password"
                className={`${fieldClass} pr-10`}
                {...field}
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-3 transition-colors hover:text-ink-2"
                aria-label={show ? '隐藏密码' : '显示密码'}
              >
                {show ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
            </div>
          </FormControl>
          {hint}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** 手机号字段 */
function FormFieldPhone(props: RegisterFieldProps) {
  return <FormFields {...props} type="text" autoComplete="tel" inputMode="tel" />;
}

/** 邮箱字段 */
function FormFieldEmail(props: RegisterFieldProps) {
  return <FormFields {...props} type="text" autoComplete="email" inputMode="email" />;
}
