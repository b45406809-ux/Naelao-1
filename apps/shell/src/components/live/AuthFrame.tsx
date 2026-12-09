"use client";

// Shared layout for the sign-in family (Live plan LPLogin / MLogin boards): brand top-left, a
// form column with a Space Grotesk heading, and on desktop a warm illustration panel on the right.
// The panel is decorative (aria-hidden) and shows no account data — nobody is signed in yet.

import "@/app/live-auth.css";
import * as React from "react";
import { BOT_COLORS } from "@/lib/bot-color";
import { useProduct } from "@/lib/product-context";
import { NaelaoBrand } from "@naelao/ui";

function Dot({ index, letter, size = 22 }: { index: number; letter: string; size?: number }) {
  const color = BOT_COLORS[index % BOT_COLORS.length] ?? BOT_COLORS[0];
  return (
    <span className="lau-av" style={{ width: size, height: size, background: color.hex, fontSize: Math.round(size * 0.45) }}>
      {letter}
    </span>
  );
}

export function AuthFrame({
  title,
  sub,
  children,
  foot,
  wide,
}: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  children: React.ReactNode;
  foot?: React.ReactNode;
  /** Wider form column for pages with longer copy (invitations). */
  wide?: boolean;
}) {
  const product = useProduct();
  const isNaelao = product.slug.toLowerCase() === "naelao" || product.product_name.trim().toLowerCase() === "naelao";
  return (
    <div className="lau">
      <div className="lau-main">
        {isNaelao ? (
          <NaelaoBrand className="lau-brand" wordmark="Naelao" size={34} />
        ) : product.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="lau-logo" src={product.logo_url} alt={product.product_name} />
        ) : (
          <span className="lau-brand" style={product.brand_color ? { color: product.brand_color } : undefined}>
            {product.product_name}
          </span>
        )}
        <div className="lau-crew" aria-hidden="true">
          <Dot index={0} letter="S" size={36} />
          <Dot index={1} letter="O" size={36} />
          <Dot index={2} letter="W" size={36} />
          <Dot index={3} letter="R" size={36} />
        </div>
        <div className={`lau-form${wide ? " lau-form-wide" : ""}`}>
          <h1>{title}</h1>
          {sub ? <p className="lau-sub">{sub}</p> : null}
          {children}
          {foot ? <div className="lau-foot">{foot}</div> : null}
        </div>
      </div>

      <div className="lau-art" aria-hidden="true">
        <div className="lau-card lau-card-a">
          <span className="lau-label">OVERNIGHT</span>
          <span className="lau-line">
            <Dot index={2} letter="W" />
            Finished work waits for you
          </span>
          <span className="lau-line">
            <Dot index={3} letter="R" />
            Research lands as a brief
          </span>
          <span className="lau-line">
            <Dot index={1} letter="O" />
            Orders wait for your OK
          </span>
        </div>
        <div className="lau-card lau-card-b">
          <span className="lau-line">
            <Dot index={3} letter="R" size={26} />
            <strong>Research bot</strong>
          </span>
          <span className="lau-steps">
            <span>✓ Read the brief</span>
            <span>✓ Gather what it needs</span>
            <strong>○ Compare · waiting on you</strong>
            <span className="lau-muted">○ Hand to the next bot</span>
          </span>
        </div>
        <div className="lau-card lau-card-c">
          <Dot index={0} letter="S" size={30} />
          <span className="lau-ask">Approve this before I send it?</span>
          <span className="lau-fake-btn">Approve</span>
        </div>
        <p className="lau-tagline">Bots that show their plan, ask before they spend, and work together like a real crew.</p>
      </div>
    </div>
  );
}

/** Board-style labelled field. Keeps the label as the input's accessible name. */
export function AuthField({
  id,
  label,
  ...input
}: React.InputHTMLAttributes<HTMLInputElement> & { id: string; label: React.ReactNode }) {
  return (
    <div className="lau-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...input} />
    </div>
  );
}
