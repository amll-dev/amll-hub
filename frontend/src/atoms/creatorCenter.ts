import { atom, getDefaultStore } from 'jotai';

// 创作中心页状态 atoms

/** 页面主视图：内容管理拆分为歌词 / 每日推荐 / 搜索IP / 我的请愿四个独立页面 */
export type View =
  | 'home'
  | 'lyrics'
  | 'daily'
  | 'search-ip'
  | 'my-requests'
  | 'requests'
  | 'request-edit'
  | 'my-placeholders'
  | 'placeholders'
  | 'placeholder-edit'
  | 'plugins'
  | 'submit';

/** 投稿 Tab */
export type SubmitTab =
  | 'lyrics'
  | 'daily'
  | 'search-ip'
  | 'requests'
  | 'placeholders'
  | 'plugins';

/** 当前页面视图 */
export const viewAtom = atom<View>('home');
/** 当前投稿 Tab */
export const submitTabAtom = atom<SubmitTab>('lyrics');

/** 复位创作中心页状态（页面卸载时调用，保持与原 useState 卸载即重置一致的语义） */
export function resetCreatorCenter() {
  const store = getDefaultStore();
  store.set(viewAtom, 'home');
  store.set(submitTabAtom, 'lyrics');
}
