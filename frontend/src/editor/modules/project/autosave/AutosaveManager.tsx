import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useEffect, useRef } from 'react';
import { autoSaveProject } from '$/modules/project/autosave/autosave';
import {
  autosaveEnabledAtom,
  autosaveIntervalAtom,
  autosaveLimitAtom,
} from '$/modules/settings/states';
import {
  isDirtyAtom,
  lastSavedTimeAtom,
  lyricLinesAtom,
  projectIdAtom,
  SaveStatus,
  saveStatusAtom,
} from '$/states/main';
import type { TTMLLyric } from '$/types/ttml';
import { projectLogger } from '../logger';

/** 两次写盘之间的最小间隔。历史版本间隔仍由 autosaveIntervalAtom 单独控制。 */
const SAVE_TICK_MS = 3000;

export const AutosaveManager = () => {
  const store = useStore();
  // 只订阅「是否脏」等轻量状态：真正写入时再从 store 取整树，
  // 避免每次击键都把整棵歌词树推给这个常驻组件
  const isDirty = useAtomValue(isDirtyAtom);
  const enabled = useAtomValue(autosaveEnabledAtom);
  const limit = useAtomValue(autosaveLimitAtom);
  const intervalMinutes = useAtomValue(autosaveIntervalAtom);
  const projectId = useAtomValue(projectIdAtom);

  const setSaveStatus = useSetAtom(saveStatusAtom);
  const setLastSavedTime = useSetAtom(lastSavedTimeAtom);

  const savedLinesRef = useRef<TTMLLyric | null>(null);

  // 有实际改动时把状态标回「等待保存」：订阅原始 atom 但不保留状态，
  // 只在状态确实需要变化时才写回，不会引起这个组件重渲染。
  useEffect(() => {
    if (!enabled) return;
    return store.sub(lyricLinesAtom, () => {
      const current = store.get(lyricLinesAtom);
      if (current.lyricLines.length === 0 || current === savedLinesRef.current) return;
      setSaveStatus((prev) => (prev === SaveStatus.Saving ? prev : SaveStatus.Pending));
    });
  }, [enabled, store, setSaveStatus]);

  useEffect(() => {
    if (!enabled) return;
    if (!isDirty) {
      setSaveStatus(SaveStatus.Saved);
      return;
    }

    let cancelled = false;
    let timer: number | undefined;

    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(tick, SAVE_TICK_MS);
    };

    const tick = async () => {
      if (cancelled) return;
      const lines = store.get(lyricLinesAtom);

      // 空歌词或内容没变就跳过这一拍，但继续轮询，后续编辑仍能落盘。
      if (lines.lyricLines.length === 0 || lines === savedLinesRef.current) {
        schedule();
        return;
      }

      setSaveStatus(SaveStatus.Saving);
      projectLogger.info('Auto-saving project...', projectId);
      try {
        await autoSaveProject(projectId, lines, limit, intervalMinutes * 60 * 1000);
        savedLinesRef.current = lines;
        setSaveStatus(SaveStatus.Saved);
        setLastSavedTime(Date.now());
      } catch (err) {
        projectLogger.error('Failed to autosave project', err);
        setSaveStatus(SaveStatus.Pending);
      }
      // 保存失败不推进 savedLinesRef，下一拍会重试。
      schedule();
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [isDirty, enabled, projectId, limit, intervalMinutes, store, setSaveStatus, setLastSavedTime]);

  return null;
};
