import { AnimatePresence, motion } from 'framer-motion';
import { useAtomValue, useSetAtom } from 'jotai';
import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import RibbonBar from '@/editor/components/RibbonBar';
import Sidebar from '@/editor/components/Sidebar/index.tsx';
import SuspensePlaceHolder from '@/editor/components/SuspensePlaceHolder';
import { DragGhostRenderer } from '@/editor/modules/lyric-drag/DragGhostRenderer.tsx';
import { SyncKeyBinding } from '@/editor/modules/lyric-editor/components/sync-keybinding.tsx';
import { TouchSyncPanel } from '@/editor/modules/lyric-editor/components/TouchSyncPanel/index.tsx';
import { AutosaveManager } from '@/editor/modules/project/autosave/AutosaveManager.tsx';
import { EditorKeyBindings } from '@/editor/modules/keyboard/components/EditorKeyBindings.tsx';
import { showTouchSyncPanelAtom } from '@/editor/modules/settings/states/sync.ts';
import { ToolMode, toolModeAtom } from '@/editor/states/main.ts';
import { MetadataEditor } from '@/editor/modules/project/modals/MetadataEditor.tsx';
import {
  customBackgroundBlurAtom,
  customBackgroundBrightnessAtom,
  customBackgroundImageAtom,
  customBackgroundImageInitAtom,
  customBackgroundMaskAtom,
  customBackgroundOpacityAtom,
} from '@/editor/modules/settings/states/custom-background.ts';
import { AdvancedSegmentationDialog } from '@/editor/modules/segmentation/components/AdvancedSegmentation.tsx';
import { SplitWordDialog } from '@/editor/modules/segmentation/components/split-word.tsx';
import { ReplaceWordDialog } from '@/editor/modules/lyric-editor/tools/ReplaceWordDialog.tsx';
import { TimeShiftDialog } from '@/editor/modules/lyric-editor/tools/TimeShift.tsx';
import { ConfirmDialog } from '@/editor/components/ConfirmDialog.tsx';
import { ReduceStutterDialog } from '@/editor/components/ReduceStutterDialog.tsx';
import { useMediaSession } from '@/editor/modules/audio/hooks/useMediaSession.ts';
import { useAudioFeedback } from '@/editor/modules/audio/hooks/useAudioFeedback.ts';
import './editor-theme.css';

const LyricLinesView = lazy(() => import('@/editor/modules/lyric-editor/components'));
const AudioControls = lazy(() => import('@/editor/modules/audio/components/index.tsx'));

/** 自定义背景：铺满整个编辑器页面（含顶栏），由 LyricEditorPage 挂在最外层 */
export function CustomBackgroundLayer() {
  const image = useAtomValue(customBackgroundImageAtom);
  const opacity = useAtomValue(customBackgroundOpacityAtom);
  const mask = useAtomValue(customBackgroundMaskAtom);
  const blur = useAtomValue(customBackgroundBlurAtom);
  const brightness = useAtomValue(customBackgroundBrightnessAtom);
  const init = useSetAtom(customBackgroundImageInitAtom);

  // 启动时从 IndexedDB 读回自定义背景（只跑一次）
  useEffect(() => {
    void init();
  }, [init]);

  if (!image) return null;
  return (
    // 负 z-index + 页面级 isolate：背景图铺满整个编辑器，浮在页面底色之上、所有内容之下
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <img
        src={image}
        alt=""
        width={1600}
        height={900}
        className="h-full w-full object-cover"
        style={{ opacity, filter: `blur(${blur}px) brightness(${brightness})` }}
      />
      {mask > 0 && <div className="absolute inset-0 bg-background" style={{ opacity: mask }} />}
    </div>
  );
}

export function EditorWorkbench({ textOnly = false }: { textOnly?: boolean }) {
  const toolMode = useAtomValue(toolModeAtom);
  const showTouchSyncPanel = useAtomValue(showTouchSyncPanelAtom);
  const setToolMode = useSetAtom(toolModeAtom);

  // 媒体控制中心
  useMediaSession();
  // 播放时的视觉/触觉反馈
  useAudioFeedback();
  useEffect(() => {
    if (toolMode === ToolMode.Preview) {
      setToolMode(ToolMode.Edit);
    }
    // 无参考音频时没有打轴基准，强制留在编辑模式
    if (textOnly && toolMode === ToolMode.Sync) {
      setToolMode(ToolMode.Edit);
    }
  }, [setToolMode, textOnly, toolMode]);

  useEffect(() => {
    document.body.classList.add('editor-body');
    return () => document.body.classList.remove('editor-body');
  }, []);

  const rootRef = useRef<HTMLDivElement>(null);
  const bottomOverlayRef = useRef<HTMLDivElement>(null);

  /** 底部播放面板是悬浮玻璃层 */
  useEffect(() => {
    const root = rootRef.current;
    const overlay = bottomOverlayRef.current;
    if (!root) return;
    if (!overlay) {
      root.style.removeProperty('--editor-bottom-inset');
      return;
    }
    const syncInset = () => {
      root.style.setProperty('--editor-bottom-inset', `${overlay.offsetHeight}px`);
    };
    syncInset();
    const observer = new ResizeObserver(syncInset);
    observer.observe(overlay);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--editor-bottom-inset');
    };
  }, [textOnly]);

  return (
    <EditorTheme>
      <AutosaveManager />
      <EditorKeyBindings textOnly={textOnly} />
      {!textOnly && toolMode === ToolMode.Sync && <SyncKeyBinding />}
      <div ref={rootRef} className="relative flex h-full flex-col overflow-hidden">
        <RibbonBar />

        <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
          {/* 侧边栏紧贴 RibbonBar：顶部的 Tab 选中指示条需要顶到内容区最上沿 */}
          <Sidebar />

          <div className="mt-2 min-w-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait">
              <SuspensePlaceHolder key="edit">
                <motion.div
                  layout="position"
                  style={{ height: '100%', maxHeight: '100%', overflowY: 'hidden' }}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  <LyricLinesView key="edit" />
                </motion.div>
              </SuspensePlaceHolder>
            </AnimatePresence>
          </div>
        </div>

        {!textOnly && (
          <div
            ref={bottomOverlayRef}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col"
          >
            <AnimatePresence initial={false}>
              <motion.div
                key="audio-controls"
                style={{ flexShrink: 0, overflow: 'hidden' }}
                initial={{ height: 0, opacity: 0, y: 20 }}
                animate={{ height: 'auto', opacity: 1, y: 0 }}
                exit={{ height: 0, opacity: 0, y: 20 }}
                transition={{ duration: 0.22, ease: 'easeInOut' }}
                data-audio-controls
              >
                {/* 只有卡片本身接管指针事件，两侧留白仍可点击 */}
                <div className="pointer-events-auto">
                  <Suspense fallback={null}>
                    <AudioControls />
                  </Suspense>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
        )}

        {/* 触控打轴面板独立悬浮在右下角，不参与 --editor-bottom-inset 的高度计算，
            避免把左侧大纲/侧边栏的高度一起挤掉 */}
        {!textOnly && showTouchSyncPanel && toolMode === ToolMode.Sync && (
          <div
            className="pointer-events-auto absolute right-2 z-30"
            style={{ bottom: 'calc(var(--editor-bottom-inset, 0px) + 8px)' }}
          >
            <TouchSyncPanel />
          </div>
        )}
      </div>

      <DragGhostRenderer />
      <MetadataEditor />
      {/* 顶栏「工具」菜单几个菜单项只是置位 atom，缺了这些渲染者就会点了没反应 */}
      <AdvancedSegmentationDialog />
      <SplitWordDialog />
      <ReplaceWordDialog />
      <TimeShiftDialog />
      <ConfirmDialog />
      <ReduceStutterDialog />
    </EditorTheme>
  );
}

export function EditorTheme({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
