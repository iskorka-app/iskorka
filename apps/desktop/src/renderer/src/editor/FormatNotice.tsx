interface FormatNoticeProps {
  text: string;
  /** A path the text is about, on a line of its own. */
  detail?: string;
  onDismiss: () => void;
}

// Why Prettier left the shown draft's code as it was: a
// syntax error, or a config file the app does not read.
export function FormatNotice({ text, detail, onDismiss }: FormatNoticeProps) {
  return (
    <div className="editor-banner" role="status" data-testid="format-notice">
      <span className="editor-banner-text">
        {text}
        {detail ? <span className="editor-banner-detail">{detail}</span> : null}
      </span>
      <button type="button" data-testid="format-notice-dismiss" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
