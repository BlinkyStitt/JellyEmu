import { useEffect, useRef, type PointerEvent } from 'react';
import type { InputButtonDefinition } from '../../types/player';
import { PlayerBridge } from '../services/playerBridge';
import { VirtualStick } from './VirtualStick';

const directions: Record<number, [string, string]> = {
  4: ['↑', 'col-start-2 row-start-1'],
  5: ['↓', 'col-start-2 row-start-3'],
  6: ['←', 'col-start-1 row-start-2'],
  7: ['→', 'col-start-3 row-start-2'],
};

const playStationFaces = [
  [9, '△', 'col-start-2 row-start-1 text-emerald-200'],
  [1, '□', 'col-start-1 row-start-2 text-pink-200'],
  [8, '○', 'col-start-3 row-start-2 text-rose-200'],
  [0, '×', 'col-start-2 row-start-3 text-blue-200']
] as const;

export function VirtualGamepad({ buttons, schemeId, lefty }: {
  buttons: InputButtonDefinition[];
  schemeId?: string;
  lefty: boolean;
}) {
  const active = useRef(new Map<number, number>());

  useEffect(() => {
    const releaseAll = () => {
      const held = new Set(active.current.values());
      active.current.clear();
      for (const id of held) PlayerBridge.sendVirtualInput(id, false, new Set());
    };
    const onVisibilityChange = () => {
      if (document.hidden) releaseAll();
    };
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      releaseAll();
    };
  }, []);

  const press = (event: PointerEvent<HTMLButtonElement>, id: number) => {
    if (event.button !== 0 || active.current.has(event.pointerId)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const held = new Set(active.current.values());
    active.current.set(event.pointerId, id);
    if (!held.has(id)) {
      held.add(id);
      PlayerBridge.sendVirtualInput(id, true, held);
    }
  };

  const release = (event: PointerEvent<HTMLButtonElement>) => {
    const id = active.current.get(event.pointerId);
    if (id === undefined) return;
    active.current.delete(event.pointerId);
    const held = new Set(active.current.values());
    if (!held.has(id)) PlayerBridge.sendVirtualInput(id, false, held);
  };

  const renderButton = (button: InputButtonDefinition, style?: string, text?: string) => {
    const direction = directions[button.id];
    return (
      <button
        key={button.id}
        type="button"
        aria-label={button.label}
        tabIndex={-1}
        onPointerDown={(event) => press(event, button.id)}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        className={`pointer-events-auto touch-none min-h-11 min-w-11 border border-white/40
          bg-black/70 px-1 active:bg-white/30 ${style ?? 'rounded-lg text-xs text-white'} ${direction?.[1] ?? ''}`}
      >
        {direction?.[0] ?? text ?? button.label}
      </button>
    );
  };

  const dpad = buttons.filter((button) => button.id in directions);
  const actions = buttons.filter((button) => button.id >= 0 && button.id < 24 && !(button.id in directions));

  if (schemeId === 'psx' || schemeId === 'ps2') {
    const actionsById = new Map(actions.map((button) => [button.id, button]));
    const renderAction = (id: number, style: string, text?: string) => {
      const button = actionsById.get(id);
      return button ? renderButton(button, style, text) : null;
    };
    const shoulderStyle = 'rounded-lg text-xs text-white';
    const centerStyle = 'rounded-full px-2 text-[10px] text-white';

    return (
      <div role="group" aria-label="Virtual gamepad" className="je-ps-gamepad font-semibold" data-left-handed={lefty}>
        <div className="je-ps-top">
          <div className="je-ps-left-shoulders flex gap-1" role="group" aria-label="Left shoulders">
            {renderAction(12, shoulderStyle)}
            {renderAction(10, shoulderStyle)}
          </div>
          <div className="je-ps-center flex justify-center gap-1">
            {renderAction(2, centerStyle)}
            {renderAction(3, centerStyle)}
          </div>
          <div className="je-ps-right-shoulders flex gap-1" role="group" aria-label="Right shoulders">
            {renderAction(11, shoulderStyle)}
            {renderAction(13, shoulderStyle)}
          </div>
        </div>

        <div className="je-ps-controls">
          <div className="je-ps-dpad grid grid-cols-3 grid-rows-3" role="group" aria-label="Directional pad">
            {dpad.map((button) => renderButton(button, 'rounded-md text-lg text-white'))}
          </div>
          <div className="je-ps-faces grid grid-cols-3 grid-rows-3" role="group" aria-label="Action buttons">
            {playStationFaces.map(([id, symbol, position]) => renderAction(id, `rounded-full text-xl ${position}`, symbol))}
          </div>
          <div className="je-ps-sticks flex justify-center gap-3">
            {actionsById.has(16) && <VirtualStick side="left" clickId={actionsById.has(14) ? 14 : undefined} />}
            {actionsById.has(20) && <VirtualStick side="right" clickId={actionsById.has(15) ? 15 : undefined} />}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="Virtual gamepad"
      className={`fixed inset-x-2 bottom-[max(5rem,env(safe-area-inset-bottom))] z-30 flex
        items-end justify-between gap-2 ${lefty ? 'flex-row-reverse' : ''}`}
    >
      <div className="grid grid-cols-3 grid-rows-3 gap-0.5">
        {dpad.map((button) => renderButton(button))}
      </div>
      <div className="grid max-w-[60%] grid-cols-3 gap-1">
        {actions.map((button) => renderButton(button))}
      </div>
    </div>
  );
}
