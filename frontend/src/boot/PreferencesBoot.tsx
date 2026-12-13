import { useEffect, useRef } from 'react';
import { useSetAtom, useStore } from 'jotai';
import { useAuth } from '@/hooks/useAuth';
import { useUpdateUserPreferences, useUserPreferences } from '@/hooks/useUserPreferences';
import { api } from '@/lib/api';
import {
  readStoredTranslationAskDisabled,
  readStoredTranslationLanguage,
} from '@/lib/lyricTranslation';
import {
  customBackgroundBlurAtom,
  customBackgroundBrightnessAtom,
  customBackgroundImageAtom,
  customBackgroundMaskAtom,
  customBackgroundOpacityAtom,
  readAppliedBackgroundKey,
  writeAppliedBackgroundKey,
} from '@/editor/modules/settings/states/custom-background';

interface PreferencesBootProps {
  /** 是否同步 AMLL 歌词页设置；歌词编辑器路由用不到 AMLL，避免额外拉 chunk */
  syncAmll?: boolean;
}

/**
 * 个性化配置引导：登录后拉取账号偏好并写回本地 atoms。
 *
 * 渲染 null，挂在站点 Layout 与歌词编辑器 Shell 各一次；
 * AMLL 部分的模块动态加载，避免把歌词播放器打进首屏 chunk。
 */
export function PreferencesBoot({ syncAmll = true }: PreferencesBootProps) {
  const { user } = useAuth();
  const { data } = useUserPreferences();
  const { mutate: updatePreferences } = useUpdateUserPreferences();
  const store = useStore();
  // 本地翻译语言已回写到账号的标记，避免同一值反复提交
  const syncedTranslationLangRef = useRef<string | null>(null);
  const setImage = useSetAtom(customBackgroundImageAtom);
  const setOpacity = useSetAtom(customBackgroundOpacityAtom);
  const setMask = useSetAtom(customBackgroundMaskAtom);
  const setBlur = useSetAtom(customBackgroundBlurAtom);
  const setBrightness = useSetAtom(customBackgroundBrightnessAtom);

  // 退出登录后清掉上一个账号的编辑器背景图，避免同浏览器换号后串用
  const previousUserRef = useRef<string | null>(null);
  useEffect(() => {
    if (user) {
      previousUserRef.current = user.name;
      return;
    }
    if (!previousUserRef.current) return;
    previousUserRef.current = null;
    writeAppliedBackgroundKey('');
    void setImage(null);
  }, [user, setImage]);

  // 编辑器背景观感参数 + AMLL 歌词页设置
  useEffect(() => {
    if (!data) return;
    setOpacity(data.editor.opacity);
    setMask(data.editor.mask);
    setBlur(data.editor.blur);
    setBrightness(data.editor.brightness);
    if (!syncAmll) return;

    let cancelled = false;
    void import('@/lib/amllPreferences').then(
      ({
        applyAmllPreferences,
        applyLyricTranslationAskPreference,
        applyLyricTranslationPreference,
      }) => {
        if (cancelled) return;
        applyAmllPreferences(store, data.amll);
        // 账号已设置翻译语言时以账号为准；未设置时保留启动时读到的本地记忆
        if (data.amll.translationLanguage) {
          applyLyricTranslationPreference(store, data.amll.translationLanguage);
          applyLyricTranslationAskPreference(store, data.amll.translationAskDisabled);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [data, syncAmll, store, setOpacity, setMask, setBlur, setBrightness]);

  // 未登录时保存在本地的翻译语言，登录且账号仍未设置时回写到账号
  useEffect(() => {
    if (!data || !user) return;
    if (data.amll.translationLanguage) return;
    const local = readStoredTranslationLanguage();
    if (!local || syncedTranslationLangRef.current === local) return;
    syncedTranslationLangRef.current = local;
    updatePreferences(
      {
        amll: {
          ...data.amll,
          translationLanguage: local,
          translationAskDisabled: readStoredTranslationAskDisabled(),
        },
      },
      { onError: () => (syncedTranslationLangRef.current = null) }
    );
  }, [data, user, updatePreferences]);

  // 账号背景图：key 与本地已同步的不一致时下载并写入 IndexedDB
  const remoteKey = data?.editor.backgroundKey ?? '';
  useEffect(() => {
    if (!remoteKey || remoteKey === readAppliedBackgroundKey()) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(api.uploadFileUrl(remoteKey));
        if (!res.ok) return;
        const blob = await res.blob();
        if (cancelled) return;
        await setImage(blob);
        writeAppliedBackgroundKey(remoteKey);
      } catch {
        // 网络失败时保留本地背景，下次启动再试
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [remoteKey, setImage]);

  return null;
}
