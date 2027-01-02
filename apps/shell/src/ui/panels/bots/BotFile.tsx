"use client";

// Pieces shared by a bot's files and its skills: checking an import before it is saved, and earlier versions.

import * as React from "react";
import { dateLocale } from "@/lib/i18n/translator";
import { t } from "@/lib/i18n/screens/panels-b";
import { Button, Dialog, More, Note } from "../../kit";
import type { Notice } from "./botFileLogic";

const say = (notice: Notice) => notice.id === "settings" ? t("panelsB.doc.n.settings", { names: notice.names }) : t(`panelsB.doc.n.${notice.id}`);

/** Nothing from a file is saved before this is accepted. The buttons that accept it are the children. */
export function ImportCheck({ text, notices, onClose, children }: { text: string; notices: Notice[]; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog wide title={t("panelsB.doc.importQ")} onClose={onClose}>
      {notices.map((notice) => <Note key={notice.id} tone="warn">{say(notice)}</Note>)}
      <p className="n-lead">{t("panelsB.doc.adds")}</p>
      <pre className="n-pre" style={{ maxHeight: "40vh" }}>{text}</pre>
      <div className="n-dialog-end"><Button onClick={onClose}>{t("panelsB.doc.cancel")}</Button>{children}</div>
    </Dialog>
  );
}

export function Versions({ versions, busy, onRestore, open }: { open?: boolean; versions: Array<{ id: string; at: string; text: string }>; busy: boolean; onRestore: (text: string) => void }) {
  if (!versions.length) return null;
  return (
    <More title={t("panelsB.doc.versions")} open={Boolean(open)}>
      <div className="n-stack">
        {versions.map((version) => <More key={version.id} title={new Date(version.at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })}>
          <pre className="n-pre" style={{ maxHeight: "30vh" }}>{version.text || t("panelsB.doc.empty")}</pre>
          <span><Button tone="line" busy={busy} onClick={() => onRestore(version.text)}>{t("panelsB.doc.restore")}</Button></span>
        </More>)}
      </div>
    </More>
  );
}
