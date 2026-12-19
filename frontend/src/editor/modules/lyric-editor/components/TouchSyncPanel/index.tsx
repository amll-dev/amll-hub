import { useStore } from 'jotai';
import type { FC } from 'react';
import { Button } from '@/components/ui/button';
import {
  cmdMoveNextWord,
  cmdMovePrevWord,
  cmdSyncEnd,
  cmdSyncNext,
  cmdSyncStart,
} from '$/modules/keyboard/commands';
import { forceInvokeKeyBindingAtom } from '$/utils/keybindings.ts';

type SyncCommand = typeof cmdSyncStart;

const TouchSyncButton: FC<{ label: string; cmd: SyncCommand }> = ({ label, cmd }) => {
  const store = useStore();

  const trigger = (evt: React.PointerEvent<HTMLButtonElement>) => {
    if (evt.pointerType === 'mouse' && evt.button !== 0) return;
    evt.preventDefault();
    evt.stopPropagation();
    forceInvokeKeyBindingAtom(store, cmd.atom, evt.nativeEvent);
  };

  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      className="size-20 touch-manipulation select-none rounded-full border border-line bg-card/55 p-0 text-base font-medium shadow-lg backdrop-blur-xl transition-transform active:scale-95"
      aria-label={label}
      onPointerDown={trigger}
      onContextMenu={(evt) => evt.preventDefault()}
    >
      {label}
    </Button>
  );
};

export const TouchSyncPanel: FC = () => {
  return (
    <div
      className="pointer-events-auto grid touch-manipulation grid-cols-2 gap-3 select-none"
      role="group"
      aria-label="触控打轴按钮"
    >
      <TouchSyncButton label="起始轴" cmd={cmdSyncStart} />
      <span aria-hidden />
      <TouchSyncButton label="连续" cmd={cmdSyncNext} />
      <TouchSyncButton label="跳上" cmd={cmdMovePrevWord} />
      <TouchSyncButton label="结束" cmd={cmdSyncEnd} />
      <TouchSyncButton label="跳下" cmd={cmdMoveNextWord} />
    </div>
  );
};
