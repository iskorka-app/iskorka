interface FileChangedBannerProps {
  fileName: string;
  onKeepMine: () => void;
  onLoadFromDisk: () => void;
}

// A file tab's file changed outside the app while the tab had unsaved edits:
// the user picks which version stays.
export function FileChangedBanner({ fileName, onKeepMine, onLoadFromDisk }: FileChangedBannerProps) {
  return (
    <div className="editor-banner" role="alert" data-testid="file-changed-banner">
      <span className="editor-banner-text">{fileName} changed on disk, and this tab has unsaved edits.</span>
      <button type="button" data-testid="file-keep-mine" onClick={onKeepMine}>
        Keep mine
      </button>
      <button type="button" data-testid="file-load-disk" onClick={onLoadFromDisk}>
        Load from disk
      </button>
    </div>
  );
}
