import { useEffect, useState } from 'react';

import { SYSTEM_THEME, resolveTheme } from '../../../shared/themes.ts';
import type { ThemeChoice } from '../../../shared/themes.ts';
import { applyTheme } from './apply-theme.ts';

const DARK_SCHEME = '(prefers-color-scheme: dark)';

function useSystemIsDark(): boolean {
  const [isDark, setIsDark] = useState(() => window.matchMedia(DARK_SCHEME).matches);
  useEffect(() => {
    const query = window.matchMedia(DARK_SCHEME);
    const onChange = (): void => setIsDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return isDark;
}

// Applies the chosen theme, and follows the OS appearance in `system` mode.
// Main gets the native appearance too, so menus, scroll bars and pickers of
// the window match the theme.
export function useTheme({ theme, lightTheme, darkTheme }: ThemeChoice): void {
  const systemIsDark = useSystemIsDark();
  const resolved = resolveTheme({ theme, lightTheme, darkTheme }, systemIsDark);

  useEffect(() => {
    applyTheme(resolved);
    window.iskorka.setTitleBarColors(resolved.palette.surface, resolved.palette.foreground);
  }, [resolved]);

  const nativeAppearance = theme === SYSTEM_THEME ? 'system' : resolved.kind;
  useEffect(() => {
    window.iskorka.setNativeAppearance(nativeAppearance);
  }, [nativeAppearance]);
}
