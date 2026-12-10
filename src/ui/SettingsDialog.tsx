import type { CSSProperties } from 'react';

import { PAPERS, usePaper, type Paper } from '../state/paper.ts';
import type { ThemeChoice } from '../state/theme.ts';
import { useEffect, useRef } from 'react';

import { useWritingSettings } from '../state/writingSettings.ts';

interface Switch {
  key: 'animatedCaret' | 'welcome';
  label: string;
  note: string;
}

const WRITING: Switch[] = [
  {
    key: 'animatedCaret',
    label: 'Animated cursor',
    note: 'The cursor slides between positions rather than jumping, the way Word does it.',
  },
];

const LAUNCH: Switch[] = [
  {
    key: 'welcome',
    label: 'Greeting on launch',
    note: 'Somewhere to start, before the writing. Escape always goes straight to the page.',
  },
];

/**
 * Settings, all of them.
 *
 * There are two, and the brief is clear that there should never be many
 * more: anything that needs a switch usually needed a decision instead. They
 * sit here rather than in a menu because a menu is for doing things and these
 * are for changing how things behave — and because a toggle you have to
 * rediscover in a dropdown is a toggle nobody flips twice.
 */
const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const PAPER_CHOICES: Paper[] = ['a4', 'letter'];

export function SettingsDialog({
  theme,
  onTheme,
  onClose,
  onOpenGuide,
}: {
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
  onClose: () => void;
  onOpenGuide: () => void;
}) {
  const writing = useWritingSettings();
  const [paper, setPaper] = usePaper();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('input')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const group = (legend: string, switches: Switch[]) => (
    <fieldset className="field">
      <legend>{legend}</legend>
      {switches.map((item) => (
        <label className="setting" key={item.key}>
          <input
            type="checkbox"
            checked={writing.settings[item.key]}
            onChange={() => writing.toggle(item.key)}
          />
          <span>
            <span className="setting-label">{item.label}</span>
            <span className="setting-note">{item.note}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div
        className="dialog is-narrow"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        ref={panel}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 className="dialog-title">Settings</h2>

        {/* The theme was an icon in the title bar that cycled — three states
            behind one button that showed only the current one, so choosing
            Dark meant clicking until it happened. All three, said at once. */}
        <fieldset className="field">
          <legend>Appearance</legend>
          <div
            className="segmented"
            role="radiogroup"
            aria-label="Theme"
            style={{ '--at': THEMES.findIndex((entry) => entry.id === theme) } as CSSProperties}
          >
            {THEMES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={theme === entry.id}
                className={`segment${theme === entry.id ? ' is-on' : ''}`}
                onClick={() => onTheme(entry.id)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </fieldset>

        {/* The one page setup there is: which paper. Page view draws it, and
            the .docx and the PDF are set on it, so all three agree. */}
        <fieldset className="field">
          <legend>Paper</legend>
          <div
            className="segmented"
            role="radiogroup"
            aria-label="Paper size"
            style={{ '--at': PAPER_CHOICES.indexOf(paper), '--segments': PAPER_CHOICES.length } as CSSProperties}
          >
            {PAPER_CHOICES.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={paper === id}
                className={`segment${paper === id ? ' is-on' : ''}`}
                onClick={() => setPaper(id)}
              >
                {PAPERS[id].label}
              </button>
            ))}
          </div>
          <p className="setting-note paper-note">For page view, Word documents and PDFs, with one-inch margins.</p>
        </fieldset>

        {group('Writing', WRITING)}
        {group('Launch', LAUNCH)}

        <fieldset className="field">
          <legend>Learning it</legend>
          <button
            type="button"
            className="setting-action"
            onClick={() => {
              onClose();
              onOpenGuide();
            }}
          >
            <span className="setting-label">Everything, and what it does</span>
            <span className="setting-note">
              Every key, every gesture and every menu, in one place — and searchable, for the
              question that turns up mid-sentence.
            </span>
          </button>
        </fieldset>

        {writing.reducedMotion && (
          <p className="dialog-body">
            Your system is set to reduce motion, so the cursor is drawn without animation whatever
            this says.
          </p>
        )}

        <div className="dialog-foot">
          <span className="dialog-note" />
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
