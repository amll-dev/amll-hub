import { atom, getDefaultStore } from 'jotai';
import { queryClient, queryKeys } from '@/lib/query';
import {
  clearAuth,
  clearStoredUser,
  clearToken,
  getStoredUser,
  setStoredUser,
  setToken,
  type UserProfile,
} from '@/lib/auth';
import { resetMessages } from '@/atoms/message';

// ===== 登录态 atoms（全局唯一，替代原 AuthContext 的 useState） =====

/** 当前用户（初值取 localStorage 缓存，避免刷新时头像闪烁） */
export const userAtom = atom<UserProfile | null>(getStoredUser());
/** 登录弹窗是否打开 */
export const loginOpenAtom = atom(false);
/** 登录成功后要跳转的路径（点击需登录功能时带入，登录完成后自动前往） */
export const loginRedirectAtom = atom<string | null>(null);
/** 登录弹窗顶部的引导文案 */
export const loginNoticeAtom = atom<string | null>(null);

const store = getDefaultStore();

// ===== 命令式动作（组件外可直接调用，供 boot 与 hook 共用） =====

export function login(token: string, u: UserProfile) {
  setToken(token);
  setStoredUser(u);
  store.set(userAtom, u);
  // 直接写入缓存，避免 enabled 翻转后重复请求 profile
  queryClient.setQueryData(queryKeys.profile, u);
}

export function logout() {
  clearAuth();
  store.set(userAtom, null);
  // 清消息中心（atom + query 缓存），防止换账号后串号
  resetMessages();
  queryClient.removeQueries({ queryKey: queryKeys.profile });
  queryClient.removeQueries({ queryKey: ['notifications'] });
  // 个性配置随账号走：清掉缓存，避免换号后读到上一个账号的设置
  queryClient.removeQueries({ queryKey: queryKeys.userPreferences });
}

export function openLogin(redirectTo?: string, notice?: string) {
  if (redirectTo) store.set(loginRedirectAtom, redirectTo);
  store.set(loginNoticeAtom, notice ?? null);
  store.set(loginOpenAtom, true);
}

export function closeLogin() {
  store.set(loginOpenAtom, false);
  store.set(loginNoticeAtom, null);
}

export function clearLoginRedirect() {
  store.set(loginRedirectAtom, null);
}

/** 拉取最新资料并更新 user（资料页保存后用；结果由 AuthBoot 的 Query 同步进 atom） */
export async function refreshUser() {
  await queryClient.refetchQueries({ queryKey: queryKeys.profile, exact: true });
}

/** 401 事件处理（api.ts 派发）：清登录态并弹登录窗 */
export function handleUnauthorized() {
  clearToken();
  clearStoredUser();
  store.set(userAtom, null);
  store.set(loginNoticeAtom, null);
  store.set(loginOpenAtom, true);
  resetMessages();
  queryClient.removeQueries({ queryKey: ['notifications'] });
}

/** 未登录访问需鉴权接口时的处理 */
export function handleAuthRequired(notice?: string | null) {
  store.set(loginNoticeAtom, notice ?? null);
  store.set(loginOpenAtom, true);
}
