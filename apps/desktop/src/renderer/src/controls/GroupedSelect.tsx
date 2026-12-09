import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** One line under the label: what sets this option apart from the others. */
  description: string;
}

export interface SelectGroup<T extends string> {
  label: string;
  options: ReadonlyArray<SelectOption<T>>;
}

interface GroupedSelectProps<T extends string> {
  value: T;
  groups: ReadonlyArray<SelectGroup<T>>;
  /** What the button says; an option's label alone may need its group to be clear. */
  buttonLabel: string;
  /** The control's name for screen readers and its tooltip. */
  label: string;
  testId: string;
  className: string;
  onChange: (value: T) => void;
  /** The list may be drawn over a Browser page, which is a view of its own over the window. */
  onOpenChange?: (open: boolean) => void;
}

interface Placement {
  top: number;
  left: number;
  maxHeight: number;
}

/** Room kept between the list and the window's edges. */
const EDGE_MARGIN_PX = 8;
const GAP_UNDER_BUTTON_PX = 4;
/** Keys typed within this time add up to one search, as in a native select. */
const TYPEAHEAD_RESET_MS = 1000;

// A select with a line of description under each option, which a native
// <select> cannot show. It follows the WAI-ARIA select-only
// combobox: a button opens a listbox, focus moves into it and comes back.
// Like EntryMenu it is a fixed element of our own, rendered in place rather
// than in a portal so it stays inside a modal <dialog>'s top layer.
export function GroupedSelect<T extends string>({ value, groups, buttonLabel, label, testId, className, onChange, onOpenChange }: GroupedSelectProps<T>) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [active, setActive] = useState<T>(value);
  const typed = useRef({ text: '', at: 0 });
  const open = placement !== null;
  const options = groups.flatMap((group) => group.options);
  const optionId = (option: T): string => `${id}-option-${option}`;

  const show = (): void => {
    const button = buttonRef.current;
    if (!button) return;
    const { left, bottom } = button.getBoundingClientRect();
    setActive(value);
    setPlacement({ top: bottom + GAP_UNDER_BUTTON_PX, left, maxHeight: window.innerHeight - bottom - GAP_UNDER_BUTTON_PX - EDGE_MARGIN_PX });
  };
  const close = (refocus: boolean): void => {
    setPlacement(null);
    if (refocus) buttonRef.current?.focus();
  };
  const choose = (option: T): void => {
    close(true);
    if (option !== value) onChange(option);
  };

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  // Once drawn: keep the list inside the window (the title bar's button sits at its right edge) and take the keyboard.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !placement) return;
    const fitting = Math.max(EDGE_MARGIN_PX, Math.min(placement.left, window.innerWidth - list.offsetWidth - EDGE_MARGIN_PX));
    if (fitting !== placement.left) setPlacement({ ...placement, left: fitting });
    list.focus();
  }, [placement]);

  const activeId = optionId(active);
  useLayoutEffect(() => {
    if (open) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId, open]);

  useEffect(() => {
    if (!open) return undefined;
    const dismiss = (event: MouseEvent): void => {
      // A press on the button closes the list through its click.
      if (event.target instanceof Node && buttonRef.current?.contains(event.target)) return;
      setPlacement(null);
    };
    const leave = (): void => setPlacement(null);
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('blur', leave);
    window.addEventListener('resize', leave);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('blur', leave);
      window.removeEventListener('resize', leave);
    };
  }, [open]);

  const move = (offset: number): void => {
    const index = options.findIndex((option) => option.value === active);
    const next = options[Math.min(options.length - 1, Math.max(0, index + offset))];
    if (next) setActive(next.value);
  };

  const typeAhead = (key: string): void => {
    const now = Date.now();
    const text = (now - typed.current.at > TYPEAHEAD_RESET_MS ? key : typed.current.text + key).toLowerCase();
    typed.current = { text, at: now };
    // A repeated first letter steps through the options starting with it.
    const repeated = [...text].every((letter) => letter === text[0]);
    const start = options.findIndex((option) => option.value === active) + (repeated ? 1 : 0);
    const ordered = [...options.slice(start), ...options.slice(0, start)];
    const found = ordered.find((option) => option.label.toLowerCase().startsWith(repeated ? text[0] ?? '' : text));
    if (found) setActive(found.value);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      Home: () => move(-options.length),
      End: () => move(options.length),
      Enter: () => choose(active),
      ' ': () => choose(active),
      // Inside Settings, Esc would also close the dialog.
      Escape: () => close(true),
      Tab: () => close(true),
    };
    const handle = keys[event.key];
    if (handle) handle();
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) typeAhead(event.key);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    show();
  };

  const listId = `${id}-list`;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        title={label}
        aria-label={`${label}: ${buttonLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-testid={testId}
        data-value={value}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={onButtonKeyDown}
      >
        <span>{buttonLabel}</span>
        <ChevronDown className="grouped-select-chevron" size={14} strokeWidth={1.8} aria-hidden />
      </button>
      {placement ? (
        <div
          ref={listRef}
          id={listId}
          className="grouped-select-list"
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={activeId}
          data-testid={`${testId}-list`}
          style={{ top: placement.top, left: placement.left, maxHeight: placement.maxHeight }}
          onKeyDown={onListKeyDown}
          onMouseDown={(event) => {
            // Keeps the focus in the list and the list open.
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {groups.map((group, index) => (
            <div key={group.label} role="group" aria-labelledby={`${id}-group-${index}`}>
              <div id={`${id}-group-${index}`} className="grouped-select-group">
                {group.label}
              </div>
              {group.options.map((option) => (
                <div
                  key={option.value}
                  id={optionId(option.value)}
                  role="option"
                  className="grouped-select-option"
                  aria-label={option.label}
                  aria-describedby={`${optionId(option.value)}-description`}
                  aria-selected={option.value === value}
                  data-active={option.value === active}
                  onMouseMove={() => setActive(option.value)}
                  onClick={() => choose(option.value)}
                >
                  <span className="grouped-select-check">{option.value === value ? <Check size={14} strokeWidth={2} aria-hidden /> : null}</span>
                  <span className="grouped-select-text">
                    <span className="grouped-select-label">{option.label}</span>
                    <span id={`${optionId(option.value)}-description`} className="grouped-select-description">
                      {option.description}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
