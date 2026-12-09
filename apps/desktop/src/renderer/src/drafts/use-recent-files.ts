import { useEffect, useState } from 'react';

/** Recent files, newest first, as main keeps them. */
export function useRecentFiles(): readonly string[] {
  const [files, setFiles] = useState<readonly string[]>([]);
  useEffect(() => {
    let current = true;
    window.iskorka.recentFiles().then(
      (loaded) => {
        if (current) setFiles(loaded);
      },
      (error: unknown) => console.error('cannot read recent files', error),
    );
    const off = window.iskorka.onRecentFilesChange(setFiles);
    return () => {
      current = false;
      off();
    };
  }, []);
  return files;
}
