import { createContext, useCallback, useEffect, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';

/** Opens the context menu of an entry; `text` is what Copy puts on the clipboard. */
export type OpenEntryMenu = (event: MouseEvent, text: string) => void;

export const EntryMenuContext = createContext<OpenEntryMenu>(() => undefined);

interface OpenMenu {
  x: number;
  y: number;
  text: string;
}

// A small menu of our own instead of a native one: it needs no round trip to
// main to open, and tests can drive it like a user does.
export function EntryMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  const open = useCallback<OpenEntryMenu>((event, text) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, text });
  }, []);

  useEffect(() => {
    if (!menu) return undefined;
    const close = (): void => setMenu(null);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  return (
    <EntryMenuContext.Provider value={open}>
      {children}
      {menu ? (
        <div className="entry-menu" role="menu" data-testid="entry-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            role="menuitem"
            data-testid="entry-menu-copy"
            onClick={() => {
              window.iskorka.copyText(menu.text);
              setMenu(null);
            }}
          >
            Copy
          </button>
        </div>
      ) : null}
    </EntryMenuContext.Provider>
  );
}
