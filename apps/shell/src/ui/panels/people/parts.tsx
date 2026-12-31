"use client";

// Small pieces the people, project and settings panels share.

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { listBotGroupCandidates, listSpaceMembers, type SessionCredentials } from "@/lib/api";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";
import { BotTile, LetterAvatar } from "../../avatar";
import { Note, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { codeText } from "./words";

export interface Scope { spaceId: string; session: SessionCredentials }

export function errorText(cause: unknown, fallback = t("people.notThrough")): string {
  const known = codeText(cause);
  if (known) return known;
  const text = userFacingErrorMessage(cause, undefined, fallback).trim();
  return !text || /^\w+(_\w+)+$/.test(text) || /^Request failed/.test(text) || text.length > 240 ? fallback : text;
}
export const statusOf = (cause: unknown): number => typeof cause === "object" && cause && "status" in cause ? Number(cause.status) : 0;

/** One change at a time; says plainly when it fails. Resolves to true when it worked. */
export function useAct() {
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const running = React.useRef(false);
  const act = React.useCallback(async (key: string, run: () => Promise<unknown>, done?: string, undo?: () => void): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(key); setError("");
    try { await run(); if (done) say(done, undo); return true; } catch (cause) { setError(errorText(cause)); return false; } finally { running.current = false; setBusy(""); }
  }, [say]);
  return { busy, error, setError, act };
}
export const Problem = ({ children }: { children: string }) => children ? <Note tone="bad">{children}</Note> : null;

/** Names for the people and bots of a Space. The lists may be refused; a panel still works with plain words. */
export function useNames({ spaceId, session }: Scope) {
  const { me, botById } = useShell();
  const lists = useLoad(async () => {
    const [people, bots] = await Promise.all([listSpaceMembers(spaceId, session).catch(() => []), listBotGroupCandidates(spaceId, session).catch(() => [])]);
    return { people, bots };
  }, [spaceId]);
  const people = lists.data?.people ?? [], bots = lists.data?.bots ?? [];
  const person = (id: string) => {
    if (id === session.endUserId) return me?.display_name?.trim() || t("people.you");
    const found = people.find((item) => item.end_user_id === id);
    return found?.display_name?.trim() || found?.email || t("people.aMember");
  };
  const bot = (id: string) => bots.find((item) => item.id === id)?.name ?? botById(id)?.name ?? t("people.aBot");
  const ownsBot = (id: string) => bots.some((item) => item.id === id && item.owned_by_viewer);
  return { people, bots, person, bot, ownsBot, ready: lists.data !== null };
}

export function BotFace({ id, name, size = 30 }: { id: string; name: string; size?: number }) {
  const { botById } = useShell();
  return <BotTile id={id} name={name} avatarKey={botById(id)?.avatar_key} size={size} />;
}
export const PersonFace = ({ name, size = 30 }: { name: string; size?: number }) => <LetterAvatar name={name} size={size} />;

/** A square with the first letter, for a Space or a part of one. */
export const SpaceFace = ({ name, size = 34 }: { name: string; size?: number }) =>
  <span className="n-tile" aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), color: "#fff", fontSize: size * 0.42 }}>{name.trim().slice(0, 1).toUpperCase() || "S"}</span>;
