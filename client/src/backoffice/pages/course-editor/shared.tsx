import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../../lib/i18n/messages';
import { useLocale } from '../../lib/navigation';
import { fmtTimeInput, parseTimeInput } from './shared-utils';



export const Chip = ({
  children,
  tone = 'grey',
}: {
  children: React.ReactNode;
  tone?: 'grey' | 'green' | 'amber' | 'red' | 'blue';
}) => (
  <span
    style={{
      fontSize: 12,
      padding: '2px 10px',
      borderRadius: 999,
      background:
        tone === 'green'
          ? '#E7F6EC'
          : tone === 'amber'
            ? '#FFF6E5'
            : tone === 'red'
              ? '#FDECEC'
              : tone === 'blue'
                ? '#EEF3FF'
                : '#EEF1F6',
      color:
        tone === 'green'
          ? '#1E7A3C'
          : tone === 'amber'
            ? '#9A6B00'
            : tone === 'red'
              ? '#b42318'
              : tone === 'blue'
                ? '#2B58C8'
                : '#5A6577',
    }}
  >
    {children}
  </span>
);


/** 服务器报告的"没填完 / 无效"，红字放在对应的字段或行下面。没有就不显示。 */
export function IssueText({
  children,
  id,
  tone = 'error',
}: {
  children: string | null | undefined;
  id?: string;
  tone?: 'error' | 'neutral';
}) {
  if (!children) return null;
  return (
    <div
      id={id}
      data-testid="field-issue"
      data-tone={tone}
      style={{ fontSize: 12, color: tone === 'neutral' ? '#9A6B00' : '#b42318', marginTop: 4 }}
    >
      {children}
    </div>
  );
}

/**
 * 时间输入框（受控文本）：保留用户输入的原文，不在输入框里解析、不静默改成 0。
 * 能读成 mm:ss 的由请求层转成秒，读不懂的原样交给服务器，服务器回 INVALID_TIME 和行号，错误挂在这一行。
 */
export function TypedTimeInput({
  text,
  onText,
  placeholder = 'mm:ss',
  invalid,
  style,
  testId,
  describedBy,
  issueField,
  ariaLabel,
}: {
  text: string;
  onText: (text: string) => void;
  placeholder?: string;
  invalid?: boolean;
  style?: React.CSSProperties;
  testId?: string;
  describedBy?: string;
  issueField?: string;
  ariaLabel?: string;
}) {
  return (
    <input
      aria-label={ariaLabel}
      data-testid={testId}
      data-issue-field={issueField}
      value={text}
      placeholder={placeholder}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      onChange={(event) => onText(event.target.value)}
      style={{ ...style, ...(invalid ? { border: '1px solid #b42318' } : {}) }}
    />
  );
}

/** 时间输入框：编辑时保留原文并实时解析回传，失焦/回车时再整理显示格式，避免边打字边重排又不必先失焦才解锁保存。 */
export function TimeInput({
  seconds,
  onChange,
  disabled,
  placeholder = 'mm:ss',
  style,
  issueField,
}: {
  seconds: number | null | undefined;
  onChange: (seconds: number | null) => void;
  disabled?: boolean;
  placeholder?: string;
  style?: React.CSSProperties;
  issueField?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = draft ?? fmtTimeInput(seconds);
  return (
    <input
      data-issue-field={issueField}
      value={display}
      disabled={disabled}
      placeholder={placeholder}
      onFocus={() => setDraft(fmtTimeInput(seconds))}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        onChange(parseTimeInput(next));
      }}
      onBlur={() => {
        if (draft === null) return;
        onChange(parseTimeInput(draft));
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      style={style}
    />
  );
}


export function Modal({
  title,
  children,
  onClose,
  closeDisabled = false,
  returnFocusTo,
  width = 560,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  closeDisabled?: boolean;
  /** Element to focus when the dialog closes; defaults to the element focused when it opened. */
  returnFocusTo?: HTMLElement | null;
  width?: number;
}) {
  const locale = useLocale();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  // Captured on mount: the dialog is conditionally rendered, so the trigger is
  // already known when it opens and should not change while it stays open.
  const returnFocusRef = useRef(returnFocusTo);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const dialog = dialogRef.current;
    // A toolbar button that keeps the editor selection with preventDefault leaves
    // focus in the contenteditable editor, so callers can name the real trigger.
    const opener = returnFocusRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    // Move focus into the dialog (the first control after the close button, else the close button itself).
    if (dialog && !dialog.contains(document.activeElement)) {
      const items = focusable();
      (items.find((el) => !el.classList.contains('modalClose')) ?? items[0] ?? dialog).focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Return focus without scrolling: the opener (e.g. the text editor) may be
      // far down a long page inside a scrollable container.
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className="modalBackdrop course-ui-scrim"
      style={{ zIndex: 1000 }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal course-ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ width: `min(${width}px, 94vw)`, maxHeight: '90vh', overflow: 'auto' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modalHead">
          <div className="modalTitle" id={titleId}>{title}</div>
          <button type="button" className="modalClose" disabled={closeDisabled} onClick={onClose} aria-label={t(locale, 'common.close')}>
            ×
          </button>
        </div>
        <div className="course-ui-dRule" aria-hidden="true" />
        <div className="modalBody">{children}</div>
      </div>
    </div>
  );
}


export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label className="fieldLabel">{label}</label>
      {children}
      {hint && <div className="fieldHint">{hint}</div>}
    </div>
  );
}
