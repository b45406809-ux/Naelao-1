"use client";

import { botColor, initialOf } from "@/lib/bot-color";
import * as React from "react";
import { LiveIcon, type LiveIconName } from "./icons";

export interface PaletteItem {
  id: string;
  label: string;
  meta?: string;
  icon?: LiveIconName;
  /** Bot avatar instead of an icon. */
  botId?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  workspace: PaletteItem[];
  bots: PaletteItem[];
  recent: PaletteItem[];
  actions: PaletteItem[];
}

function matches(item: PaletteItem, query: string): boolean {
  if (!query) return true;
  const haystack = `${item.label} ${item.meta ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/** ⌘K overlay. Workspace pages live here instead of in the sidebar. */
export function CommandPalette({
  open,
  onClose,
  workspace,
  bots,
  recent,
  actions,
}: CommandPaletteProps) {
  const [query, setQuery] = React.useState("");
  const [cursor, setCursor] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  const sections = React.useMemo(() => {
    const list: Array<{ title: string; items: PaletteItem[]; grid?: boolean }> =
      [];
    const ws = workspace.filter((item) => matches(item, query));
    if (ws.length) list.push({ title: "Workspace", items: ws, grid: !query });
    const b = bots.filter((item) => matches(item, query));
    if (b.length)
      list.push({ title: "Bots", items: b.slice(0, query ? 8 : 4) });
    const r = recent.filter((item) => matches(item, query));
    if (r.length)
      list.push({ title: "Recent", items: r.slice(0, query ? 8 : 4) });
    const a = actions.filter((item) => matches(item, query));
    if (a.length) list.push({ title: "Do", items: a });
    return list;
  }, [workspace, bots, recent, actions, query]);
  const flat = React.useMemo(
    () => sections.flatMap((section) => section.items),
    [sections]
  );

  const updateQuery = (value: string) => {
    setQuery(value);
    setCursor(0);
  };

  if (!open) return null;

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(flat.length - 1, c + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(flat[cursor]);
    }
  };

  let index = -1;
  return (
    <div className="lp-palette-backdrop" onMouseDown={onClose}>
      <div
        className="lp-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search or jump to"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <span className="lp-sheet-grip" aria-hidden="true" />
        <div className="lp-palette-input">
          <LiveIcon name="search" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            placeholder="Search or jump to…"
            aria-label="Search or jump to"
            aria-describedby="lp-palette-hint"
          />
          <button
            type="button"
            className="lp-esc"
            aria-label="Close search"
            onClick={onClose}
          >
            <span className="lp-esc-key">esc</span>
            {/* Phone sheet (MCommand board): a plain "Cancel" beside the field. */}
            <span className="lp-esc-cancel">Cancel</span>
          </button>
        </div>
        <p id="lp-palette-hint" className="lp-visually-hidden">
          Use the arrow keys to move and Enter to open.
        </p>
        <div className="lp-palette-list">
          {sections.length === 0 ? (
            <p className="lp-palette-empty">Nothing matches “{query}”.</p>
          ) : null}
          {sections.map((section) => (
            <div key={section.title} className="lp-palette-section">
              <div className="lp-cap">{section.title}</div>
              <div
                className={section.grid ? "lp-palette-grid" : "lp-palette-rows"}
              >
                {section.items.map((item) => {
                  index += 1;
                  const selected = index === cursor;
                  const color = item.botId ? botColor(item.botId) : null;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      className={[
                        section.grid ? "lp-palette-tile" : "lp-palette-row",
                        selected ? "is-selected" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onMouseEnter={(
                        (i) => () =>
                          setCursor(i)
                      )(index)}
                      onClick={() => choose(item)}
                    >
                      {color ? (
                        <span
                          className="lp-avatar"
                          style={{
                            width: 26,
                            height: 26,
                            background: color.hex,
                            fontSize: 12,
                          }}
                        >
                          {initialOf(item.label.replace(/^Chat with /, ""))}
                        </span>
                      ) : item.icon ? (
                        <span className="lp-palette-icon">
                          <LiveIcon name={item.icon} size={16} />
                        </span>
                      ) : null}
                      <span className="lp-palette-text">
                        <strong>{item.label}</strong>
                        {item.meta && !section.grid ? (
                          <span>{item.meta}</span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
