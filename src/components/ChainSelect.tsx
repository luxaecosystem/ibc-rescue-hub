import { useEffect, useId, useRef, useState } from "react";
import type { ChainSummary } from "../types";

export function ChainSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ChainSummary[];
  onChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = options.find((item) => item.name === value);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="chain-select" ref={rootRef}>
      <span className="chain-select-label">{label}</span>
      <button
        type="button"
        className="chain-select-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
      >
        <ChainMark image={selected?.image} name={selected?.prettyName ?? value} />
        <span>{selected?.prettyName ?? value}</span>
      </button>
      {open && (
        <ul className="chain-menu" id={listId} role="listbox">
          {options.map((item) => (
            <li key={item.name} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={item.name === value}
                className={item.name === value ? "on" : ""}
                onClick={() => {
                  onChange(item.name);
                  setOpen(false);
                }}
              >
                <ChainMark image={item.image} name={item.prettyName} />
                <span>{item.prettyName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChainMark({ image, name }: { image?: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!image || failed) {
    return <span className="chain-mark fallback">{name.slice(0, 1).toUpperCase()}</span>;
  }
  return <img className="chain-mark" src={image} alt="" loading="lazy" onError={() => setFailed(true)} />;
}
