"use client";

import * as React from "react";
import type { WorkspaceFile, WorkspaceFileContent } from "@/lib/api";

export interface ViewportProps { files: WorkspaceFile[]; selected: WorkspaceFileContent | null; onSelect(path: string): void; onAction(action: string, payload?: Record<string, unknown>): void; onLease?(operation: "claim" | "renew" | "release", nodeId: string): Promise<{ acquired?: boolean; renewed?: boolean; released?: boolean; error_code?: string }>; bare?: boolean }
function Frame({ title, tools, children, bare = false }: { title: string; tools: React.ReactNode; children: React.ReactNode; bare?: boolean | undefined }) { if (bare) return <div className="canvas-native-content">{children}</div>; return <section style={{ minHeight: 520, display: "grid", gridTemplateRows: "46px 1fr 32px", border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden", background: "var(--surface)" }}><header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 14px", borderBottom: "1px solid var(--border)" }}><strong>{title}</strong>{tools}</header><div style={{ overflow: "auto", padding: 14 }}>{children}</div><footer style={{ padding: "7px 14px", borderTop: "1px solid var(--border)", color: "var(--text3)", fontSize: 11 }}>Live workspace · synchronized automatically</footer></section>; }
const Files = ({ files, onSelect }: Pick<ViewportProps, "files" | "onSelect">) => <div style={{ display: "grid", gap: 6 }}>{files.map(f => <button type="button" className="btn btn-ghost" style={{ justifyContent: "flex-start" }} key={f.path} onClick={() => onSelect(f.path)}>{f.path}</button>)}</div>;
export function CodeCanvas(p: ViewportProps) { return <Frame title="Code Canvas" tools={<span>main · clean</span>} bare={p.bare}><div className="canvas-native-code"><aside><div className="canvas-native-label">Files</div><Files {...p}/></aside><pre>{p.selected?.content ?? "Select a workspace file"}</pre></div></Frame>; }
/** Canonical name used by the polymorphic canvas registry. */
export const CodeWorkspaceCanvas = CodeCanvas;
