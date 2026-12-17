import { useState } from "react";
import type { Lang } from "../i18n";
import { t } from "../i18n";

export function CopyButton({ value, lang, compact, label }: { value: string; lang: Lang; compact?: boolean; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={compact ? "term-copy" : "ghost"}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setDone(true);
        window.setTimeout(() => setDone(false), 1200);
      }}
    >
      {compact && (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5" y="5" width="8" height="9" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M3.5 10.5V3.2A1.2 1.2 0 0 1 4.7 2h6.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      )}
      {done ? t(lang, "copied") : (label ?? t(lang, "copy"))}
    </button>
  );
}
