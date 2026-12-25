"use client";

import type { SessionCredentials } from "@/lib/api";
import { useProductAuth } from "@/lib/auth-provider";
import { cancelWebsiteKnowledgeCrawl, createKbDocument, applyWebsiteKnowledgeRefresh, setWebsiteKnowledgeRefreshSchedule, previewKbPdf, previewWebsiteKnowledgeSource, previewWebsiteKnowledgeCrawl, deleteKbDocument, getExternalKnowledgePublicationSources, getWebsiteKnowledgeCrawlCapability, getWebsiteKnowledgeCrawlStatus, listWebsiteConnections, listExternalKnowledgePublicationEvents, listExternalKnowledgePublications, searchExternalKnowledgePublication, listSpaceTemplateInstallations, listSpaceSharedChannelKnowledge, publishExternalKnowledge, setExternalKnowledgePublicationArchived, setSpaceSharedChannelKnowledge, unpublishExternalKnowledge, type ExternalKnowledgePublicationEvent, type ExternalKnowledgePublication, type ExternalKnowledgeSearchPreviewResult, type SpaceSharedChannelKnowledgeInstallation, type KbDocument, type WebsiteConnection, type WebsiteKnowledgeCrawlResult, type WebsiteKnowledgePreview } from "@/lib/api";
import { knowledgeContentByteLength, PROJECT_KNOWLEDGE_MAX_CONTENT_BYTES } from "@/lib/knowledge-upload-limits";
import { readKnowledgePdfFile } from "@/lib/knowledge-pdf-preview";
import { KnowledgeCsvPreview } from "@/components/KnowledgeCsvPreview";
import { Button, FormInput, FormTextarea, useToast } from "@naelao/ui";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";

/** The bot's Knowledge panel: documents, websites, published collections and shared channel knowledge. */
export function KnowledgeSection({ creds, activeSpaceId, params, session, searchParams, show, refreshDocs, docsLoading, docs }: {
  creds: SessionCredentials | null;
  activeSpaceId: string;
  params: { projectId: string };
  session: ReturnType<typeof useProductAuth>["session"];
  searchParams: ReturnType<typeof useSearchParams>;
  show: ReturnType<typeof useToast>["show"];
  refreshDocs: (showLoading?: boolean) => Promise<void>;
  docsLoading: boolean;
  docs: KbDocument[];
}) {
  const externalKnowledgeSetupRef = React.useRef<HTMLDivElement>(null);
  const [newDocTitle, setNewDocTitle] = React.useState("");
  const [newDocContent, setNewDocContent] = React.useState("");
  const [csvPreviewActive, setCsvPreviewActive] = React.useState(false);
  const [xlsxPreviewActive, setXlsxPreviewActive] = React.useState(false);
  const [addingDoc, setAddingDoc] = React.useState(false);
  const [pdfPreview, setPdfPreview] = React.useState<{ base64: string; receipt: Awaited<ReturnType<typeof previewKbPdf>> } | null>(null);
  const [previewingPdf, setPreviewingPdf] = React.useState(false);
  const [websiteConnections, setWebsiteConnections] = React.useState<WebsiteConnection[]>([]);
  const [websiteConnectionId, setWebsiteConnectionId] = React.useState("");
  const [websiteSourceUrl, setWebsiteSourceUrl] = React.useState("");
  const [websitePreview, setWebsitePreview] = React.useState<WebsiteKnowledgePreview | null>(null);
  const [previewingWebsite, setPreviewingWebsite] = React.useState(false);
  const [websiteCrawlAvailable, setWebsiteCrawlAvailable] = React.useState(false);
  const [websiteCrawlConcurrencyLimit, setWebsiteCrawlConcurrencyLimit] = React.useState(2);
  const [websiteCrawlTermsConfirmed, setWebsiteCrawlTermsConfirmed] = React.useState(false);
  const [websiteCrawl, setWebsiteCrawl] = React.useState<WebsiteKnowledgeCrawlResult | null>(null);
  const [crawlingWebsite, setCrawlingWebsite] = React.useState(false);
  const [cancellingWebsiteCrawl, setCancellingWebsiteCrawl] = React.useState(false);
  const [websiteRefreshDraft, setWebsiteRefreshDraft] = React.useState<{ documentId: string; content: string; preview: WebsiteKnowledgePreview } | null>(null);
  const [refreshingWebsiteId, setRefreshingWebsiteId] = React.useState<string | null>(null);
  const [savingWebsiteScheduleId, setSavingWebsiteScheduleId] = React.useState<string | null>(null);
  const [websiteScheduleIntervals, setWebsiteScheduleIntervals] = React.useState<Record<string, 24 | 168>>({});
  const websiteRefreshRequestKeysRef = React.useRef(new Map<string, string>());
  const websiteCrawlRequestKeyRef = React.useRef<string | null>(null);
  const createIdempotencyKeyRef = React.useRef<string | null>(null);
  const [externalPublications, setExternalPublications] = React.useState<ExternalKnowledgePublication[]>([]);
  const [publicationId, setPublicationId] = React.useState("course_material");
  const [publicationName, setPublicationName] = React.useState("Course material");
  const [publishedDocumentIds, setPublishedDocumentIds] = React.useState<string[]>([]);
  const [savingPublication, setSavingPublication] = React.useState(false);
  const [publicationLoadError, setPublicationLoadError] = React.useState(false);
  const [loadingPublicationSources, setLoadingPublicationSources] = React.useState<string | null>(null);
  const [loadingPublicationHistory, setLoadingPublicationHistory] = React.useState<string | null>(null);
  const [publicationHistory, setPublicationHistory] = React.useState<{ publicationId: string; events: ExternalKnowledgePublicationEvent[] } | null>(null);
  const [collectionPreviewQuery, setCollectionPreviewQuery] = React.useState("");
  const [collectionPreview, setCollectionPreview] = React.useState<ExternalKnowledgeSearchPreviewResult | null>(null);
  const [previewingPublication, setPreviewingPublication] = React.useState<string | null>(null);
  const [sharedChannelKnowledge, setSharedChannelKnowledge] = React.useState<SpaceSharedChannelKnowledgeInstallation[]>([]);
  const [sharedChannelKnowledgeDrafts, setSharedChannelKnowledgeDrafts] = React.useState<Record<string, string[]>>({});
  const [sharedChannelKnowledgeLoadError, setSharedChannelKnowledgeLoadError] = React.useState(false);
  const [savingSharedKnowledge, setSavingSharedKnowledge] = React.useState<string | null>(null);

  React.useEffect(() => {
    let current = true;
    setWebsiteCrawlAvailable(false);
    setWebsiteCrawlConcurrencyLimit(2);
    if (!creds) return () => { current = false; };
    void getWebsiteKnowledgeCrawlCapability(activeSpaceId, params.projectId, creds)
      .then((capability) => { if (current) {
        setWebsiteCrawlAvailable(capability.available);
        setWebsiteCrawlConcurrencyLimit(capability.active_operations_per_tenant);
      } })
      .catch(() => { if (current) setWebsiteCrawlAvailable(false); });
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, session]);

  React.useEffect(() => {
    let current = true;
    if (!creds || typeof window === "undefined") return () => { current = false; };
    const storageKey = `naelao:website-crawl:${activeSpaceId}:${params.projectId}`;
    const saved = window.sessionStorage.getItem(storageKey);
    if (!saved) return () => { current = false; };
    let receipt: { operationId?: unknown; idempotencyKey?: unknown; connectionId?: unknown };
    try { receipt = JSON.parse(saved) as typeof receipt; }
    catch { window.sessionStorage.removeItem(storageKey); return () => { current = false; }; }
    if (typeof receipt.operationId !== "string" || !/^[0-9a-f-]{36}$/i.test(receipt.operationId)
      || typeof receipt.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(receipt.idempotencyKey)
      || typeof receipt.connectionId !== "string" || !receipt.connectionId) {
      window.sessionStorage.removeItem(storageKey);
      return () => { current = false; };
    }
    websiteCrawlRequestKeyRef.current = receipt.idempotencyKey;
    setWebsiteConnectionId(receipt.connectionId);
    void getWebsiteKnowledgeCrawlStatus(activeSpaceId, params.projectId, receipt.operationId, creds)
      .then((status) => {
        if (!current) return;
        setWebsiteCrawl(status);
        const root = status.pages.find(page => page.depth === 0)?.requested_url;
        if (root) setWebsiteSourceUrl(root);
        if (!status.continuation_available) websiteCrawlRequestKeyRef.current = null;
      })
      .catch(() => {
        if (!current) return;
        window.sessionStorage.removeItem(storageKey);
        websiteCrawlRequestKeyRef.current = null;
      });
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, session]);

  React.useEffect(() => {
    let current = true;
    if (!creds || typeof window === "undefined") return () => { current = false; };
    const storageKey = `naelao:website-crawl:${activeSpaceId}:${params.projectId}`;
    const saved = window.sessionStorage.getItem(storageKey);
    if (!saved) return () => { current = false; };
    let receipt: { operationId?: unknown; idempotencyKey?: unknown; connectionId?: unknown; rootUrl?: unknown };
    try { receipt = JSON.parse(saved) as typeof receipt; }
    catch { window.sessionStorage.removeItem(storageKey); return () => { current = false; }; }
    if (typeof receipt.operationId !== "string" || !/^[0-9a-f-]{36}$/i.test(receipt.operationId)
      || typeof receipt.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(receipt.idempotencyKey)
      || typeof receipt.connectionId !== "string" || !receipt.connectionId || typeof receipt.rootUrl !== "string") {
      window.sessionStorage.removeItem(storageKey);
      return () => { current = false; };
    }
    websiteCrawlRequestKeyRef.current = receipt.idempotencyKey;
    setWebsiteConnectionId(receipt.connectionId);
    setWebsiteSourceUrl(receipt.rootUrl);
    void getWebsiteKnowledgeCrawlStatus(activeSpaceId, params.projectId, receipt.operationId, creds)
      .then((status) => {
        if (!current) return;
        setWebsiteCrawl(status);
        const root = status.pages.find(page => page.depth === 0)?.requested_url;
        if (root) setWebsiteSourceUrl(root);
      })
      .catch(() => {
        if (!current) return;
        window.sessionStorage.removeItem(storageKey);
        websiteCrawlRequestKeyRef.current = null;
      });
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, session]);

  const refreshWebsiteConnections = React.useCallback(async () => {
    if (!creds) return;
    try {
      const connections = (await listWebsiteConnections(activeSpaceId, creds))
        .filter((connection) => connection.project_id === params.projectId);
      setWebsiteConnections(connections);
      setWebsiteConnectionId((current) => connections.some((connection) => connection.id === current)
        ? current : connections[0]?.id ?? "");
      setWebsiteSourceUrl((current) => current || connections[0]?.start_url || "");
    } catch {
      setWebsiteConnections([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.projectId, session]);

  const refreshExternalKnowledge = React.useCallback(async () => {
    if (!creds) return;
    setPublicationLoadError(false);
    setSharedChannelKnowledgeLoadError(false);
    const [publicationsResult, sharedKnowledgeResult, templateInstallationsResult] = await Promise.allSettled([
      listExternalKnowledgePublications(activeSpaceId, params.projectId, creds),
      listSpaceSharedChannelKnowledge(activeSpaceId, params.projectId, creds),
      listSpaceTemplateInstallations(activeSpaceId, creds),
    ]);
    const publications = publicationsResult.status === "fulfilled" ? publicationsResult.value : [];
    const installRecords = templateInstallationsResult.status === "fulfilled" ? templateInstallationsResult.value.installations : [];
    const activationSelections: Record<string, string[]> = {};
    for (const record of installRecords) {
      const selected = record.extension_requirements_review?.project_knowledge_selections?.[params.projectId];
      for (const [extensionId, publicationIds] of Object.entries(selected ?? {}))
        activationSelections[extensionId] = [...new Set([...(activationSelections[extensionId] ?? []), ...publicationIds])].sort();
    }
    if (publicationsResult.status === "fulfilled") setExternalPublications(publications);
    else {
      setExternalPublications([]);
      setPublicationLoadError(true);
    }
    if (sharedKnowledgeResult.status === "fulfilled") {
      const installationsByExtension = new Map<string, number>();
      for (const installation of sharedKnowledgeResult.value) installationsByExtension.set(installation.extension_id, (installationsByExtension.get(installation.extension_id) ?? 0) + 1);
      const installations = sharedKnowledgeResult.value.map(installation => ({ ...installation,
        ...(installationsByExtension.get(installation.extension_id) === 1 && activationSelections[installation.extension_id]?.length
          ? { activation_selected_publication_ids: activationSelections[installation.extension_id] } : {}) }));
      setSharedChannelKnowledge(installations);
      const currentPublications = new Set(publications.filter(publication => !publication.archived).map(publication => publication.id));
      setSharedChannelKnowledgeDrafts(Object.fromEntries(installations.map(installation => [installation.instance_id,
        (installation.configured ? installation.granted_publication_ids : installation.activation_selected_publication_ids ?? [])
          .filter(id => installation.declared_publication_ids.includes(id) && currentPublications.has(id)),
      ])));
    } else {
      setSharedChannelKnowledgeLoadError(true);
    }
  }, [activeSpaceId, params.projectId, session]);

  React.useEffect(() => {
    if (searchParams.get("setup") !== "knowledge") return;
    const timer = window.setTimeout(() => externalKnowledgeSetupRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 250);
    return () => window.clearTimeout(timer);
  }, [searchParams, params.projectId]);

  // Upload bounded text directly; PDFs are parsed in this project scope and require review.
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  async function handlePickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    createIdempotencyKeyRef.current = null;
    setWebsitePreview(null);
    setCsvPreviewActive(false);
    setXlsxPreviewActive(false);
    if (/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i.test(file.name)) {
      if (!creds) return;
      setPdfPreview(null);
      setPreviewingPdf(true);
      try {
        const base64 = await readKnowledgePdfFile(file, params.projectId);
        const receipt = await previewKbPdf(activeSpaceId, creds, {
          content: base64, source_file_name: file.name, project_id: params.projectId,
        });
        if (!newDocTitle.trim()) setNewDocTitle(file.name.replace(/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i, ""));
        setNewDocContent(receipt.content);
        setPdfPreview({ base64, receipt });
        setXlsxPreviewActive(/\.xlsx$/i.test(file.name));
      } catch (err) {
        show(err instanceof Error ? err.message : "Couldn't preview that document.");
      } finally {
        setPreviewingPdf(false);
      }
      return;
    }
    setPdfPreview(null);
    const looksText = /^text\//.test(file.type) || file.type === "" || /\.(md|txt|csv|json|html|xml|log|ya?ml)$/i.test(file.name);
    if (!looksText) {
      show("Only readable text files are supported by this upload form.");
      return;
    }
    if (file.size > PROJECT_KNOWLEDGE_MAX_CONTENT_BYTES) {
      show("Bot Knowledge text files are limited to 5 MiB.");
      return;
    }
    try {
      const text = await file.text();
      if (!/\S/.test(text)) {
        show("That file has no readable text (it may be a PDF/image/binary — paste the text instead).");
        return;
      }
      if (!newDocTitle.trim()) setNewDocTitle(file.name.replace(/\.[^.]+$/, ""));
      setNewDocContent(text);
      setCsvPreviewActive(/\.csv$/i.test(file.name));
      setXlsxPreviewActive(false);
    } catch {
      show("Couldn't read that file.");
    }
  }

  async function handlePreviewWebsiteSource() {
    if (!creds || !websiteConnectionId || !websiteSourceUrl.trim() || previewingWebsite) return;
    createIdempotencyKeyRef.current = null;
    setPdfPreview(null);
    setCsvPreviewActive(false);
    setXlsxPreviewActive(false);
    setWebsitePreview(null);
    setPreviewingWebsite(true);
    try {
      const receipt = await previewWebsiteKnowledgeSource(activeSpaceId, params.projectId, creds, {
        connection_id: websiteConnectionId,
        url: websiteSourceUrl.trim(),
      });
      setWebsitePreview(receipt);
      setWebsiteSourceUrl(receipt.requested_url);
      setNewDocContent(receipt.content);
      if (!newDocTitle.trim()) {
        const finalUrl = new URL(receipt.final_url);
        const pathLeaf = finalUrl.pathname.split("/").filter(Boolean).pop();
        setNewDocTitle(pathLeaf ? pathLeaf.replace(/[-_]+/g, " ") : finalUrl.hostname);
      }
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't preview this website page.");
    } finally {
      setPreviewingWebsite(false);
    }
  }

  async function handlePreviewWebsiteCrawl() {
    if (!creds || !websiteCrawlAvailable || !websiteCrawlTermsConfirmed || !websiteConnectionId
      || !websiteSourceUrl.trim() || crawlingWebsite) return;
    const idempotencyKey = websiteCrawlRequestKeyRef.current ?? crypto.randomUUID();
    websiteCrawlRequestKeyRef.current = idempotencyKey;
    setCrawlingWebsite(true);
    try {
      const result = await previewWebsiteKnowledgeCrawl(activeSpaceId, params.projectId, creds, {
        connection_id: websiteConnectionId, url: websiteSourceUrl.trim(), idempotency_key: idempotencyKey,
        max_pages: 8, max_depth: 2, owner_confirmed_site_terms: true,
      });
      setWebsiteCrawl(result);
      if (typeof window !== "undefined") window.sessionStorage.setItem(`naelao:website-crawl:${activeSpaceId}:${params.projectId}`,
        JSON.stringify({ operationId: result.operation_id, idempotencyKey, connectionId: websiteConnectionId }));
      if (!result.continuation_available) websiteCrawlRequestKeyRef.current = null;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't discover approved website pages.");
    } finally {
      setCrawlingWebsite(false);
    }
  }

  async function handleCancelWebsiteCrawl() {
    if (!creds || !websiteCrawl || cancellingWebsiteCrawl) return;
    setCancellingWebsiteCrawl(true);
    try {
      await cancelWebsiteKnowledgeCrawl(activeSpaceId, params.projectId, websiteCrawl.operation_id, creds);
      setWebsiteCrawl(null);
      websiteCrawlRequestKeyRef.current = null;
      if (typeof window !== "undefined") window.sessionStorage.removeItem(`naelao:website-crawl:${activeSpaceId}:${params.projectId}`);
      show("Website discovery cancelled and its URL frontier removed. Page text was not indexed.");
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't cancel website discovery.");
    } finally {
      setCancellingWebsiteCrawl(false);
    }
  }

  async function handlePreviewWebsiteRefresh(document: KbDocument) {
    const requestedUrl = document.source_requested_url ?? document.source_url;
    if (!creds || !requestedUrl || document.source_adapter !== "website" || refreshingWebsiteId) return;
    if (document.source_next_attempt_at && Date.parse(document.source_next_attempt_at) > Date.now()) {
      show(`Retry is available after ${new Date(document.source_next_attempt_at).toLocaleString()}.`);
      return;
    }
    const idempotencyKey = websiteRefreshRequestKeysRef.current.get(document.id) ?? crypto.randomUUID();
    websiteRefreshRequestKeysRef.current.set(document.id, idempotencyKey);
    setRefreshingWebsiteId(document.id);
    setWebsiteRefreshDraft(null);
    try {
      const preview = await previewWebsiteKnowledgeSource(activeSpaceId, params.projectId, creds, {
        document_id: document.id,
        idempotency_key: idempotencyKey,
        url: requestedUrl,
      });
      if (!preview.refresh_operation_id || !Number.isSafeInteger(preview.expected_source_revision)) {
        throw new Error("The refresh preview did not include a current source version. Reload and try again.");
      }
      setWebsiteRefreshDraft({ documentId: document.id, content: preview.content, preview });
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't refresh this website page.");
    } finally {
      setRefreshingWebsiteId(null);
      await refreshDocs();
    }
  }

  async function handleSaveWebsiteRefresh(document: KbDocument) {
    if (!creds || !websiteRefreshDraft || websiteRefreshDraft.documentId !== document.id || addingDoc) return;
    const { preview, content } = websiteRefreshDraft;
    if (!preview.refresh_operation_id || preview.expected_source_revision === undefined) return;
    setAddingDoc(true);
    try {
      await applyWebsiteKnowledgeRefresh(activeSpaceId, document.id, params.projectId, creds, {
        title: document.title,
        content,
        requested_url: preview.requested_url,
        final_url: preview.final_url,
        preview_sha256: preview.preview_sha256,
        preview_token: preview.preview_token,
        refresh_operation_id: preview.refresh_operation_id,
        expected_source_revision: preview.expected_source_revision,
      });
      websiteRefreshRequestKeysRef.current.delete(document.id);
      setWebsiteRefreshDraft(null);
      show("Website snapshot refreshed and indexed");
      await refreshDocs();
      await refreshExternalKnowledge();
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't save the refreshed website snapshot.");
    } finally {
      setAddingDoc(false);
    }
  }

  async function handleWebsiteRefreshSchedule(document: KbDocument, enabled: boolean) {
    if (!creds || savingWebsiteScheduleId) return;
    const intervalHours = websiteScheduleIntervals[document.id]
      ?? (document.source_refresh_interval_hours === 168 ? 168 : 24);
    setSavingWebsiteScheduleId(document.id);
    try {
      await setWebsiteKnowledgeRefreshSchedule(activeSpaceId, params.projectId, document.id, creds,
        { enabled, interval_hours: intervalHours });
      show(enabled ? `Automatic website refresh enabled (${intervalHours === 24 ? "daily" : "weekly"})` : "Automatic website refresh paused");
      await refreshDocs();
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't update the website refresh schedule");
    } finally {
      setSavingWebsiteScheduleId(null);
    }
  }

  async function handleAddDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!creds || !newDocTitle.trim() || !newDocContent.trim()) return;
    const submittedContent = newDocContent.trim();
    if (knowledgeContentByteLength(submittedContent) > PROJECT_KNOWLEDGE_MAX_CONTENT_BYTES) {
      show("Bot Knowledge content is limited to 5 MiB.");
      return;
    }
    setAddingDoc(true);
    try {
      const idempotencyKey = createIdempotencyKeyRef.current ?? (createIdempotencyKeyRef.current = crypto.randomUUID());
      const created = await createKbDocument(activeSpaceId, creds, websitePreview ? {
        title: newDocTitle.trim(),
        content: submittedContent,
        content_type: "url",
        source_url: websitePreview.final_url,
        idempotency_key: idempotencyKey,
        project_id: params.projectId,
        website_connection_id: websiteConnectionId,
        website_requested_url: websitePreview.requested_url,
        website_preview_sha256: websitePreview.preview_sha256,
        website_preview_token: websitePreview.preview_token,
      } : pdfPreview ? {
        title: newDocTitle.trim(),
        content: pdfPreview.base64,
        content_type: /\.docx$/i.test(pdfPreview.receipt.source_file_name) ? "docx"
          : /\.xlsx$/i.test(pdfPreview.receipt.source_file_name) ? "xlsx"
            : /\.pptx$/i.test(pdfPreview.receipt.source_file_name) ? "pptx"
              : /\.(?:png|jpe?g)$/i.test(pdfPreview.receipt.source_file_name) ? "image" : "pdf",
        idempotency_key: idempotencyKey,
        ...(pdfPreview.receipt.source_file_name ? { source_file_name: pdfPreview.receipt.source_file_name } : {}),
        preview_content: submittedContent,
        preview_token: pdfPreview.receipt.preview_token,
        preview_extraction_sha256: pdfPreview.receipt.extraction_sha256,
        project_id: params.projectId,
      } : {
        title: newDocTitle.trim(),
        content: submittedContent,
        idempotency_key: idempotencyKey,
        project_id: params.projectId,
      });
      if (created.status === "failed") {
        createIdempotencyKeyRef.current = null;
        show("This earlier upload attempt failed. Submit again to start a new attempt.");
        await refreshDocs();
        return;
      }
      createIdempotencyKeyRef.current = null;
      setNewDocTitle("");
      setNewDocContent("");
      setCsvPreviewActive(false);
      setXlsxPreviewActive(false);
      setPdfPreview(null);
      setWebsitePreview(null);
      await refreshDocs();
      await refreshExternalKnowledge();
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to add document");
    } finally {
      setAddingDoc(false);
    }
  }

  async function handleDeleteDoc(docId: string) {
    if (!creds) return;
    try {
      const result = await deleteKbDocument(activeSpaceId, docId, creds);
      await refreshDocs();
      await refreshExternalKnowledge();
      if (result.state === "pending") show("Deletion is still in progress. This list will update when cleanup finishes.");
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to delete document");
    }
  }

  async function handleSaveExternalPublication(e: React.FormEvent) {
    e.preventDefault();
    if (!creds || !publicationId.trim() || !publicationName.trim() || savingPublication) return;
    setSavingPublication(true);
    try {
      await publishExternalKnowledge(activeSpaceId, params.projectId, publicationId.trim(), creds, {
        name: publicationName.trim(), document_ids: publishedDocumentIds,
        expected_revision: externalPublications.find(item => item.id === publicationId.trim())?.revision ?? 0,
      });
      show("Published Knowledge collection updated");
      await refreshExternalKnowledge();
    } catch (error) {
      await refreshExternalKnowledge();
      show(error instanceof Error ? error.message : "Couldn't publish this Knowledge collection");
    } finally {
      setSavingPublication(false);
    }
  }

  async function handleUnpublishExternalCollection(id: string) {
    if (!creds) return;
    try {
      const publication = externalPublications.find(item => item.id === id);
      if (!publication) throw new Error("Reload the current collection list before unpublishing");
      await unpublishExternalKnowledge(activeSpaceId, params.projectId, id, creds, publication.revision);
      setExternalPublications(items => items.filter(item => item.id !== id));
      if (publicationId === id) setPublishedDocumentIds([]);
      show("Knowledge collection unpublished");
      await refreshExternalKnowledge();
      await showExternalCollectionHistory(id);
    } catch (error) {
      await refreshExternalKnowledge();
      show(error instanceof Error ? error.message : "Couldn't unpublish this Knowledge collection");
    }
  }

  async function handleArchiveExternalCollection(id: string, archived: boolean) {
    if (!creds) return;
    try {
      const publication = externalPublications.find(item => item.id === id);
      if (!publication) throw new Error("Reload the current collection list before changing its archive state");
      await setExternalKnowledgePublicationArchived(activeSpaceId, params.projectId, id, creds, publication.revision, archived);
      if (publicationId === id) setPublishedDocumentIds([]);
      show(archived
        ? "Collection archived; extension access is paused and its published document list was removed."
        : "Collection restored as an empty draft; select documents, publish the new revision, then approve extension access again.");
      await refreshExternalKnowledge();
    } catch (error) {
      await refreshExternalKnowledge();
      show(error instanceof Error ? error.message : "Couldn't change the collection archive state");
    }
  }

  async function handleSaveSharedChannelKnowledge(installation: SpaceSharedChannelKnowledgeInstallation) {
    if (!creds || savingSharedKnowledge) return;
    setSavingSharedKnowledge(installation.instance_id);
    try {
      await setSpaceSharedChannelKnowledge(activeSpaceId, params.projectId, installation.instance_id, creds,
        installation.revision, sharedChannelKnowledgeDrafts[installation.instance_id] ?? []);
      show("Bot Knowledge access updated");
      await refreshExternalKnowledge();
    } catch (error) {
      await refreshExternalKnowledge();
      show(error instanceof Error ? error.message : "Couldn't update Bot Knowledge access");
    } finally {
      setSavingSharedKnowledge(null);
    }
  }

  async function editExternalCollection(publication: ExternalKnowledgePublication) {
    if (!creds || loadingPublicationSources) return;
    setLoadingPublicationSources(publication.id);
    try {
      const sources = await getExternalKnowledgePublicationSources(activeSpaceId, params.projectId, publication.id, creds);
      const current = externalPublications.find(item => item.id === publication.id);
      if (!current || current.archived || current.revision !== sources.revision)
        throw new Error("The collection changed while loading its sources. Reload and try again.");
      setPublicationId(publication.id);
      setPublicationName(publication.name);
      setPublishedDocumentIds(sources.document_ids);
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't read collection sources");
    } finally {
      setLoadingPublicationSources(null);
    }
  }

  async function showExternalCollectionHistory(publicationId: string) {
    if (!creds || loadingPublicationHistory) return;
    setLoadingPublicationHistory(publicationId);
    try {
      const events = await listExternalKnowledgePublicationEvents(activeSpaceId, params.projectId, publicationId, creds);
      setPublicationHistory({ publicationId, events });
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't load Knowledge collection history");
    } finally {
      setLoadingPublicationHistory(null);
    }
  }

  async function handlePreviewExternalCollection(publication: ExternalKnowledgePublication) {
    if (!creds || previewingPublication) return;
    const query = collectionPreviewQuery.trim();
    if (!query) {
      show("Enter a search phrase to preview this collection");
      return;
    }
    setPreviewingPublication(publication.id);
    setCollectionPreview(null);
    try {
      const result = await searchExternalKnowledgePublication(activeSpaceId, params.projectId, publication.id, creds, {
        expected_revision: publication.revision,
        query,
        top_k: 3,
      });
      const current = externalPublications.find(item => item.id === publication.id);
      if (!current || current.archived || current.revision !== result.revision) {
        throw new Error("The collection changed during preview. Reload and try again.");
      }
      setCollectionPreview(result);
    } catch (error) {
      await refreshExternalKnowledge();
      show(error instanceof Error ? error.message : "Couldn't preview this Knowledge collection");
    } finally {
      setPreviewingPublication(null);
    }
  }
  React.useEffect(() => {
    void refreshWebsiteConnections();
    void refreshExternalKnowledge();
  }, [refreshExternalKnowledge, refreshWebsiteConnections]);

  return (
    <section className="lp-bx-sub lp-bs-legacy" aria-label="Knowledge">
      <div className="page-header" style={{ marginTop: 24 }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Knowledge Base
        </div>
        <div className="page-subtitle">
          Documents added here are isolated to this project — they never appear in the space-wide knowledge base, and vice versa.
        </div>
      </div>

      <form onSubmit={handleAddDoc} className="settings-block" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
        <FormInput placeholder="Document title" value={newDocTitle} onChange={(e) => { createIdempotencyKeyRef.current = null; setNewDocTitle(e.target.value); }} required />
        <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, display: "grid", gap: 8 }}>
          <strong style={{ fontSize: 13 }}>Add an approved website page</strong>
          {websiteConnections.length === 0 ? (
            <div style={{ color: "var(--text3)", fontSize: 12 }}>
              No active website connection is scoped to this Project. <Link href="/connectors">Manage website connections</Link>.
            </div>
          ) : (
            <>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                Website connection
                <select value={websiteConnectionId} onChange={(event) => {
                  const connection = websiteConnections.find((item) => item.id === event.target.value);
                  setWebsiteConnectionId(event.target.value);
                  setWebsiteSourceUrl(connection?.start_url ?? "");
                  setWebsitePreview(null);
                  setWebsiteCrawl(null);
                  setWebsiteCrawlTermsConfirmed(false);
                  websiteCrawlRequestKeyRef.current = null;
                  createIdempotencyKeyRef.current = null;
                }}>
                  {websiteConnections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
                </select>
              </label>
              <FormInput
                type="url"
                placeholder="HTTPS page URL within the approved origins"
                value={websiteSourceUrl}
                onChange={(event) => {
                  setWebsiteSourceUrl(event.target.value);
                  setWebsitePreview(null);
                  setWebsiteCrawl(null);
                  setWebsiteCrawlTermsConfirmed(false);
                  websiteCrawlRequestKeyRef.current = null;
                  createIdempotencyKeyRef.current = null;
                }}
              />
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={previewingWebsite || addingDoc || !websiteSourceUrl.trim()}
                  onClick={() => void handlePreviewWebsiteSource()}>
                  {previewingWebsite ? "Fetching page…" : "Fetch and review page"}
                </button>
                {websitePreview && <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                  setWebsitePreview(null);
                  createIdempotencyKeyRef.current = null;
                }}>Clear website source</button>}
              </div>
              {websiteCrawlAvailable ? (
                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "grid", gap: 8 }}>
                  <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12 }}>
                    <input type="checkbox" checked={websiteCrawlTermsConfirmed}
                      onChange={(event) => setWebsiteCrawlTermsConfirmed(event.target.checked)} />
                    <span>I confirm I have permission to crawl this site and its applicable terms allow this bounded discovery.</span>
                  </label>
                  <div className="settings-row-sub">Discovery is limited to 8 same-origin pages, depth 2, 100 links per page, 5 redirects, 512 KiB per page, 2 MiB total, 20 seconds per request and {websiteCrawlConcurrencyLimit} active operations per tenant. It never stores or indexes page text; every selected page still requires its own preview and owner review.</div>
                  <Button size="sm" variant="ghost" type="button"
                    disabled={!websiteCrawlTermsConfirmed || !websiteSourceUrl.trim() || crawlingWebsite}
                    onClick={() => void handlePreviewWebsiteCrawl()}>
                    {crawlingWebsite ? "Discovering pages…" : websiteCrawl?.continuation_available ? "Continue discovery" : "Discover related pages"}
                  </Button>
                </div>
              ) : <div role="status" className="settings-row-sub">Multi-page discovery remains disabled while site-terms and live acceptance gates are open.</div>}
              {websiteCrawl && <div role="status" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, fontSize: 12 }}>
                <strong>Discovery {websiteCrawl.status} · {websiteCrawl.totals.page_count} pages · {websiteCrawl.totals.byte_count.toLocaleString()} bytes</strong>
                  <Button size="sm" variant="ghost" type="button" onClick={() => {
                    setWebsiteCrawl(null);
                    websiteCrawlRequestKeyRef.current = null;
                    if (typeof window !== "undefined") window.sessionStorage.removeItem(`naelao:website-crawl:${activeSpaceId}:${params.projectId}`);
                  }}>Forget discovery status</Button>
                  {(websiteCrawl.status === "running" || websiteCrawl.continuation_available) &&
                    <Button size="sm" variant="ghost" type="button" disabled={cancellingWebsiteCrawl}
                      onClick={() => void handleCancelWebsiteCrawl()}>
                      {cancellingWebsiteCrawl ? "Cancelling…" : "Cancel and discard discovery"}
                    </Button>}
                {websiteCrawl.pages.map((page) => <div key={page.requested_url} className="settings-row-sub" style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                  <span style={{ paddingLeft: page.depth * 12 }}>{page.status} · {page.requested_url}{page.error_code ? ` · ${page.error_code}` : ""}</span>
                  {page.status === "preview_ready" && <Button size="sm" variant="ghost" type="button" onClick={() => {
                    setWebsiteSourceUrl(page.requested_url);
                    setWebsitePreview(null);
                    websiteCrawlRequestKeyRef.current = null;
                  }}>Select page</Button>}
                </div>)}
                {websiteCrawl.continuation_available && <div className="settings-row-sub" style={{ marginTop: 6 }}>Continue discovery to process the remaining bounded pages.</div>}
              </div>}
              {websitePreview && <div role="status" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, fontSize: 12 }}>
                <strong>Website snapshot preview</strong>
                <div>Source: <a href={websitePreview.final_url} target="_blank" rel="noreferrer">{websitePreview.final_url}</a></div>
                <div>Fetched as {websitePreview.content_type} · approval expires in 15 minutes</div>
                <p>Review and edit the extracted text below. Saving stores this approved snapshot; refresh is manual.</p>
                <ul>{websitePreview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
              </div>}
            </>
          )}
        </div>
        <FormTextarea
          placeholder={websitePreview ? "Review and edit the approved website text…" : "Paste content to ingest into this bot's KB…"}
          value={newDocContent}
          onChange={(e) => { createIdempotencyKeyRef.current = null; setNewDocContent(e.target.value); }}
          rows={4}
          required
        />
        {csvPreviewActive && <KnowledgeCsvPreview content={newDocContent} />}
        {xlsxPreviewActive && <KnowledgeCsvPreview content={newDocContent} delimiter="\t" kind="XLSX worksheet" />}
        <div style={{ fontSize: 12, color: "var(--text3)" }}>
          Project-private text limit: 5 MiB ({knowledgeContentByteLength(newDocContent.trim()).toLocaleString()} bytes entered).
        </div>
        {pdfPreview && <div role="status" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, fontSize: 12 }}>
          <strong>{/\.docx$/i.test(pdfPreview.receipt.source_file_name) ? "DOCX" : /\.xlsx$/i.test(pdfPreview.receipt.source_file_name) ? "XLSX" : /\.pptx$/i.test(pdfPreview.receipt.source_file_name) ? "PPTX" : /\.(?:png|jpe?g)$/i.test(pdfPreview.receipt.source_file_name) ? "IMAGE OCR" : "PDF"} extraction preview · {pdfPreview.receipt.parser_version}</strong>
          <div>Source SHA-256: <code>{pdfPreview.receipt.source_sha256}</code></div>
          <div>{pdfPreview.receipt.source_bytes.toLocaleString()} source bytes · {pdfPreview.receipt.extracted_bytes.toLocaleString()} extracted bytes (5 MiB project limit)</div>
          <p>Review and edit the extracted text before adding it to this bot. This file preview expires after 15 minutes.</p>
          <ul>{pdfPreview.receipt.extraction_warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </div>}
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Button size="sm" disabled={addingDoc || previewingPdf || knowledgeContentByteLength(newDocContent.trim()) > PROJECT_KNOWLEDGE_MAX_CONTENT_BYTES}>
            {addingDoc ? "Adding…" : "Add document"}
          </Button>
          <input ref={fileInputRef} type="file" accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.txt,.md,.csv,.json,.html,.xml,.log,text/*" style={{ display: "none" }} onChange={(event) => void handlePickFile(event)} />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => fileInputRef.current?.click()}
            style={{ fontSize: 12.5 }}
          >
            {previewingPdf ? "Preparing document preview…" : "Upload text, PDF, DOCX, XLSX, PPTX, PNG or JPEG"}
          </button>
        </div>
      </form>

      {docsLoading ? (
        <p style={{ color: "var(--text3)", fontSize: 13 }}>Loading knowledge base…</p>
      ) : docs.length === 0 ? (
        <p style={{ color: "var(--text3)", fontSize: 13 }}>No documents in this bot's knowledge base yet.</p>
      ) : (
        <div className="settings-block">
          {docs.map((d) => (
            <div key={d.id} style={{ borderBottom: "1px solid var(--border)", padding: "10px 14px" }}>
              <div className="settings-row" style={{ border: 0, padding: 0 }}>
                <div>
                  <div className="settings-row-label">{d.title}</div>
                  <div className="settings-row-sub">
                    {d.chunk_count} chunk{d.chunk_count === 1 ? "" : "s"} · {d.status}
                    {d.source_adapter === "website" && ` · website snapshot v${d.source_revision ?? 1}`}
                  </div>
                  {d.source_adapter === "website" && <div className="settings-row-sub" style={{ marginTop: 4 }}>
                    Last attempted refresh: {d.source_last_attempt_at ? new Date(d.source_last_attempt_at).toLocaleString() : "not recorded"}
                    {` · last indexed ${d.source_last_success_at ? new Date(d.source_last_success_at).toLocaleString() : "not recorded"}`}
                    {d.source_refresh_failures ? ` · ${d.source_refresh_failures} failed attempt${d.source_refresh_failures === 1 ? "" : "s"}` : ""}
                    {d.source_last_error_code ? " · latest attempt failed" : ""}
                    {d.source_next_attempt_at && ` · retry after ${new Date(d.source_next_attempt_at).toLocaleString()}`}
                  </div>}
                  {d.source_adapter === "website" && <div className="settings-row-sub" style={{ marginTop: 4 }}>
                    {d.source_refresh_schedule_enabled === 1
                      ? d.source_refresh_schedule_available === false
                        ? "Automatic refresh is paused while this capability is unavailable"
                        : `Automatic refresh ${d.source_refresh_interval_hours === 168 ? "weekly" : "daily"}${d.source_refresh_next_run_at ? ` · next ${new Date(d.source_refresh_next_run_at).toLocaleString()}` : ""}`
                      : d.source_refresh_schedule_available === true ? "Automatic refresh is off"
                        : d.source_refresh_last_result ? "Automatic refresh is paused" : ""}
                    {d.source_refresh_last_result && ` · last result ${d.source_refresh_last_result}`}
                    {d.source_refresh_last_error_code && ` (${d.source_refresh_last_error_code})`}
                  </div>}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {d.source_adapter === "website" && <Button size="sm" variant="ghost"
                    disabled={!d.source_url || d.source_state !== "current" || !["indexed", "failed"].includes(d.status) || refreshingWebsiteId !== null || addingDoc}
                    onClick={() => void handlePreviewWebsiteRefresh(d)}>
                    {refreshingWebsiteId === d.id ? "Fetching…" : "Refresh page"}
                  </Button>}
                  {d.source_adapter === "website" && d.source_state === "current"
                    && (d.source_refresh_schedule_available === true || d.source_refresh_schedule_enabled === 1) && <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {d.source_refresh_schedule_enabled === 1 ? <Button size="sm" variant="ghost"
                      disabled={savingWebsiteScheduleId !== null}
                      onClick={() => void handleWebsiteRefreshSchedule(d, false)}>
                      {savingWebsiteScheduleId === d.id ? "Saving…" : "Pause automatic refresh"}
                    </Button> : <>
                      <label className="sr-only" htmlFor={`website-refresh-interval-${d.id}`}>Automatic refresh interval for {d.title}</label>
                      <select id={`website-refresh-interval-${d.id}`} className="input input-sm"
                        value={websiteScheduleIntervals[d.id] ?? 24}
                        onChange={(event) => setWebsiteScheduleIntervals(current => ({ ...current,
                          [d.id]: Number(event.target.value) === 168 ? 168 : 24 }))}>
                        <option value={24}>Daily</option><option value={168}>Weekly</option>
                      </select>
                      <Button size="sm" variant="ghost"
                        disabled={!d.source_url || d.status !== "indexed" || savingWebsiteScheduleId !== null}
                        onClick={() => void handleWebsiteRefreshSchedule(d, true)}>
                        {savingWebsiteScheduleId === d.id ? "Saving…" : "Enable automatic refresh"}
                      </Button>
                    </>}
                  </div>}
                  <Button size="sm" variant="ghost" onClick={() => handleDeleteDoc(d.id)} disabled={d.status === "deleting"}>
                    {d.status === "deleting" ? "Deleting…" : "Remove"}
                  </Button>
                </div>
              </div>
              {d.source_adapter === "website" && (d.source_refresh_schedule_available === true || d.source_refresh_schedule_enabled === 1) && <p className="settings-row-sub" style={{ margin: "6px 0 0" }}>
                {d.source_refresh_schedule_enabled === 1 ? "Changed page text is reindexed automatically without another review and may use your existing Knowledge processing quota. Pausing or revoking its website connection stops later runs."
                  : "Opt in to recheck this one page daily or weekly. If its text changes, it is reindexed automatically without another review and may use your existing Knowledge processing quota. Pausing or revoking its website connection stops later runs."}
              </p>}
              {websiteRefreshDraft?.documentId === d.id && <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                <div role="status" className="settings-row-sub">
                  Review the refreshed page before replacing version {websiteRefreshDraft.preview.expected_source_revision}. Saving updates this snapshot and any published collection revision.
                </div>
                <div className="settings-row-sub">Fetched source: <a href={websiteRefreshDraft.preview.final_url} target="_blank" rel="noreferrer">{websiteRefreshDraft.preview.final_url}</a></div>
                <FormTextarea aria-label={`Review refreshed ${d.title}`} rows={6} value={websiteRefreshDraft.content}
                  onChange={(event) => setWebsiteRefreshDraft(current => current?.documentId === d.id ? { ...current, content: event.target.value } : current)} />
                <ul className="settings-row-sub" style={{ margin: 0 }}>{websiteRefreshDraft.preview.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button size="sm" disabled={addingDoc || !websiteRefreshDraft.content.trim()} onClick={() => void handleSaveWebsiteRefresh(d)}>
                    {addingDoc ? "Indexing…" : "Approve and update snapshot"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={addingDoc} onClick={() => setWebsiteRefreshDraft(null)}>Cancel</Button>
                </div>
              </div>}
            </div>
          ))}
        </div>
      )}

      <div ref={externalKnowledgeSetupRef} className="page-header" style={{ marginTop: 24 }}>
        <div className="section-label" style={{ marginBottom: 0 }}>External extension Knowledge</div>
        <div className="page-subtitle">
          Select indexed project documents to publish as a named collection. Only a channel extension explicitly configured for this collection can retrieve it; publishing does not connect a provider or enable a bot.
        </div>
      </div>
      {searchParams.get("setup") === "knowledge" && <p role="status" className="settings-block" style={{ padding: 12, color: "var(--text2)" }}>
        This template requires owner-published Knowledge for a Space-shared channel. Publish a collection here, then grant only that current collection in the Project access controls below. No extension receives Project Knowledge until you save an explicit grant.
      </p>}
      {publicationLoadError ? (
        <div role="status" className="settings-block" style={{ padding: 12, color: "var(--text2)" }}>
          Couldn't load published collections. Check project access and try again.
        </div>
      ) : externalPublications.length > 0 ? (
        <div className="settings-block" aria-label="Published Knowledge collections">
          {externalPublications.map(publication => (
            <div key={publication.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
              <div className="settings-row">
                <div>
                  <div className="settings-row-label">{publication.name}{publication.archived ? " · Archived" : ""}</div>
                  <div className="settings-row-sub">{publication.id} · revision {publication.revision} · {publication.document_count} published document{publication.document_count === 1 ? "" : "s"}</div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {publication.archived ? (
                    <Button size="sm" variant="ghost" onClick={() => void handleArchiveExternalCollection(publication.id, false)}>Restore draft</Button>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" disabled={loadingPublicationSources !== null}
                        onClick={() => void editExternalCollection(publication)}>
                        {loadingPublicationSources === publication.id ? "Loading…" : "Edit"}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={loadingPublicationHistory !== null}
                        onClick={() => void showExternalCollectionHistory(publication.id)}>
                        {loadingPublicationHistory === publication.id ? "Loading…" : "History"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void handleArchiveExternalCollection(publication.id, true)}>Archive</Button>
                      <Button size="sm" variant="ghost" onClick={() => void handleUnpublishExternalCollection(publication.id)}>Delete</Button>
                    </>
                  )}
                  {publication.archived && (
                    <Button size="sm" variant="ghost" disabled={loadingPublicationHistory !== null}
                      onClick={() => void showExternalCollectionHistory(publication.id)}>
                      {loadingPublicationHistory === publication.id ? "Loading…" : "History"}
                    </Button>
                  )}
                </div>
              </div>
              {!publication.archived && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <FormInput aria-label={`Search preview for ${publication.name}`} placeholder="Test a query against this collection"
                      value={collectionPreviewQuery} disabled={previewingPublication !== null}
                      onChange={event => {
                        setCollectionPreviewQuery(event.target.value);
                        setCollectionPreview(null);
                      }} />
                    <Button size="sm" variant="ghost" disabled={previewingPublication !== null || !collectionPreviewQuery.trim()}
                      onClick={() => void handlePreviewExternalCollection(publication)}>
                      {previewingPublication === publication.id ? "Searching…" : "Preview search"}
                    </Button>
                  </div>
                  {collectionPreview?.publication_id === publication.id && collectionPreview.revision === publication.revision && (
                    <div className="settings-block" aria-label={`Search preview results for ${publication.name}`} style={{ marginTop: 10, padding: 12 }}>
                      <div className="settings-row-label">Preview · revision {collectionPreview.revision}</div>
                      {collectionPreview.data.length === 0 ? (
                        <div className="settings-row-sub" style={{ marginTop: 6 }}>No matching passages in this published collection.</div>
                      ) : collectionPreview.data.map(result => (
                        <div key={result.chunk_id} style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                          <div className="settings-row-label">{result.title}</div>
                          <div className="settings-row-sub">
                            {result.provenance.source_adapter} · lines {result.provenance.line_start}–{result.provenance.line_end}
                            {result.provenance.heading_path?.length ? ` · ${result.provenance.heading_path.join(" / ")}` : ""}
                          </div>
                          <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{result.content}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p style={{ color: "var(--text3)", fontSize: 13 }}>No documents are published for external extensions.</p>
      )}
      {publicationHistory && (
        <div className="settings-block" aria-label="Knowledge collection archive history" style={{ marginTop: 12, padding: 14 }}>
          <div className="settings-row-label">Lifecycle history · {publicationHistory.publicationId}</div>
          {publicationHistory.events.length === 0 ? (
            <div className="settings-row-sub" style={{ marginTop: 6 }}>No archive or restore actions are recorded.</div>
          ) : publicationHistory.events.map(event => {
            const label = { published: "Published", updated: "Updated published sources", archived: "Archived",
              restored_as_draft: "Restored as draft", deleted: "Deleted" }[event.action];
            return (
              <div className="settings-row" key={event.event_id}>
                <div className="settings-row-label">{label}</div>
                <div className="settings-row-sub">Revision {event.from_revision} → {event.to_revision} · {event.actor_id} · <time dateTime={event.created_at}>{event.created_at}</time></div>
              </div>
            );
          })}
          <Button size="sm" variant="ghost" onClick={() => setPublicationHistory(null)}>Close history</Button>
        </div>
      )}
      <div className="page-header" style={{ marginTop: 24 }}>
        <div className="section-label" style={{ marginBottom: 0 }}>Space-shared channel access for this bot</div>
        <div className="page-subtitle">
          Space-shared channel extensions receive no Project Knowledge by default. Owners and admins can grant only collections declared by the signed package and currently published in this Project. Saving an empty selection revokes access.
        </div>
      </div>
      {sharedChannelKnowledgeLoadError ? (
        <div role="status" className="settings-block" style={{ padding: 12, color: "var(--text2)" }}>
          Couldn't load Space-shared channel access. Only Space owners and admins can view or change these selections.
        </div>
      ) : sharedChannelKnowledge.length === 0 ? (
        <p style={{ color: "var(--text3)", fontSize: 13 }}>No active Space-shared channel extensions declare Bot Knowledge collections.</p>
      ) : (
        <div className="settings-block" aria-label="Space-shared channel Bot Knowledge access">
          {sharedChannelKnowledge.map(installation => {
            const draft = sharedChannelKnowledgeDrafts[installation.instance_id] ?? [];
            const available = externalPublications.filter(publication => !publication.archived && installation.declared_publication_ids.includes(publication.id));
            const unavailableGrants = installation.granted_publication_ids.filter(id => !available.some(publication => publication.id === id));
            const staleGrants = (installation.granted_publications ?? []).filter(grant => {
              const current = externalPublications.find(publication => publication.id === grant.id);
              return current && current.revision !== grant.revision;
            });
            const activationSelectionsPending = (installation.activation_selected_publication_ids ?? [])
              .filter(id => !installation.granted_publication_ids.includes(id));
            return (
              <div className="settings-row" key={installation.instance_id} style={{ alignItems: "flex-start" }}>
                <div style={{ flex: 1 }}>
                  <div className="settings-row-label">{installation.name}</div>
                  <div className="settings-row-sub">
                    {installation.configured
                      ? `Owner selection active · revision ${installation.revision}`
                      : "No owner selection saved · this extension has no Bot Knowledge access"}
                  </div>
                  <div className="settings-row-sub" style={{ marginTop: 6 }}>
                    Signed package collection IDs: {installation.declared_publication_ids.join(", ")}
                  </div>
                  {(installation.grant_history?.length ?? 0) > 0 && (
                    <details style={{ marginTop: 8 }}>
                      <summary style={{ cursor: "pointer", fontSize: 13 }}>Project Knowledge grant history ({installation.grant_history!.length})</summary>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                        {installation.grant_history!.map(event => (
                          <div className="settings-row-sub" key={event.revision}>
                            Revision {event.revision} · {event.publication_ids.length ? event.publication_ids.map(id => `${id} @${event.publication_revisions[id] ?? "legacy"}`).join(", ") : "no collections (revoked)"}
                            · {event.actor_id} · <time dateTime={event.created_at}>{event.created_at}</time>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  {activationSelectionsPending.length > 0 && <div role="status" className="settings-row-sub" style={{ marginTop: 8 }}>
                    Space Template review selected {activationSelectionsPending.join(", ")} for this Project. This is a pending setup choice, not access: publish each exact collection above, then explicitly save Project access to commit it. Current publication and signed package declaration are checked again when you save.
                  </div>}
                  {publicationLoadError ? (
                    <div role="status" className="settings-row-sub" style={{ marginTop: 8 }}>Current Bot publications are unavailable; retry before changing access.</div>
                  ) : available.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                      {available.map(publication => (
                        <label key={publication.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={draft.includes(publication.id)}
                            onChange={event => setSharedChannelKnowledgeDrafts(current => ({
                              ...current,
                              [installation.instance_id]: event.target.checked
                                ? [...new Set([...(current[installation.instance_id] ?? []), publication.id])]
                                : (current[installation.instance_id] ?? []).filter(id => id !== publication.id),
                            }))}
                          />
                          <span>{publication.name} <span style={{ color: "var(--text3)" }}>({publication.id})</span></span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <div className="settings-row-sub" style={{ marginTop: 8 }}>
                      No signed package collection is published in this Project yet. Publish a collection above with one of the declared IDs, then save an explicit grant.
                    </div>
                  )}
                  {unavailableGrants.length > 0 && (
                    <div role="status" className="settings-row-sub" style={{ marginTop: 8 }}>
                      These saved selections are not currently selectable and will be revoked when you save: {unavailableGrants.join(", ")}.
                    </div>
                  )}
                  {staleGrants.length > 0 && (
                    <div role="status" className="settings-row-sub" style={{ marginTop: 8 }}>
                      Access is paused for collections whose published contents changed: {staleGrants.map(grant => grant.id).join(", ")}. Review the current documents and save Project access to approve the new revision.
                    </div>
                  )}
                  <div style={{ marginTop: 10 }}>
                    <Button size="sm" variant="ghost" disabled={savingSharedKnowledge !== null || publicationLoadError}
                      onClick={() => void handleSaveSharedChannelKnowledge(installation)}>
                      {savingSharedKnowledge === installation.instance_id ? "Saving…" : "Save Bot access"}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <form onSubmit={handleSaveExternalPublication} className="settings-block" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="settings-row-label">Publish a collection</div>
        <FormInput aria-label="Stable collection ID" placeholder="course_material" value={publicationId} onChange={event => setPublicationId(event.target.value)} required />
        <FormInput aria-label="Collection name" placeholder="Course material" value={publicationName} onChange={event => setPublicationName(event.target.value)} required />
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {docs.filter(document => document.status === "indexed").map(document => (
            <label key={document.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={publishedDocumentIds.includes(document.id)}
                onChange={event => setPublishedDocumentIds(ids => event.target.checked ? [...new Set([...ids, document.id])] : ids.filter(id => id !== document.id))}
              />
              <span>{document.title}</span>
            </label>
          ))}
          {!docsLoading && docs.every(document => document.status !== "indexed") && (
            <span style={{ color: "var(--text3)", fontSize: 13 }}>Indexed documents will appear here. New or processing files cannot be published yet.</span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Button size="sm" disabled={savingPublication || docsLoading}>
            {savingPublication ? "Saving…" : "Save published collection"}
          </Button>
          <span style={{ color: "var(--text3)", fontSize: 12 }}>Owner or admin permission required. An empty selection revokes all documents in this collection.</span>
        </div>
      </form>
              </section>
  );
}
