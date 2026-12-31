"use client";

// The frame and fields of the pages outside the app: sign in, sign up, invites and errors.

import * as React from "react";
import Link from "next/link";
import { t } from "@/lib/i18n/screens/shell";
import { LogoTile } from "../avatar";
import { Button, Field, Input } from "../kit";
import { useThemeMode } from "../theme";

/** An address outside the shell, written the way the shell writes its own. */
export const productHref = (slug: string, path = "") => `${process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG === slug ? "" : `/p/${encodeURIComponent(slug)}`}/${path}`;

export function AuthPage({ title, lead, foot, children }: { title: React.ReactNode; lead?: React.ReactNode; foot?: React.ReactNode; children?: React.ReactNode }) {
  useThemeMode();
  return (
    <main className="n-page">
      <div className="n-page-card">
        <span className="n-brand"><LogoTile size={32} />naelao</span>
        <div className="n-stack" style={{ gap: 6 }}><h1>{title}</h1>{lead ? <p className="n-lead">{lead}</p> : null}</div>
        {children}
        {foot ? <p className="n-lead">{foot}</p> : null}
      </div>
    </main>);
}

export const AuthLink = ({ href, children }: { href: string; children: React.ReactNode }) => <Link className="n-link" href={href}>{children}</Link>;

/** A link that looks like the button of the page. */
export const AuthButtonLink = ({ href, children, newTab }: { href: string; children: React.ReactNode; newTab?: boolean }) =>
  <Link className="n-btn dark big" href={href} {...(newTab ? { target: "_blank", rel: "noreferrer" } : {})}>{children}</Link>;

export function Or() {
  const line = <span aria-hidden="true" style={{ flex: 1, height: 1, background: "var(--line)" }} />;
  return <div className="n-line n-grey n-small">{line}{t("shell.auth.or")}{line}</div>;
}

export function PasswordField({ label, ...rest }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = React.useState(false);
  return (
    <div style={{ position: "relative" }}>
      <Field label={label}><Input {...rest} type={shown ? "text" : "password"} /></Field>
      <Button size="small" aria-pressed={shown} aria-label={t(shown ? "shell.auth.hideLetters" : "shell.auth.showLetters")} onClick={() => setShown((now) => !now)} style={{ position: "absolute", right: -10, top: -5, color: "var(--grey)" }}>{t(shown ? "shell.hide" : "shell.auth.show")}</Button>
    </div>);
}

export const failure = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;
