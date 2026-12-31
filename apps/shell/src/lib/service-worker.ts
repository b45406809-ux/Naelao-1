// D22.W12: one place that registers public/sw.js (offline page and browser push).
export async function registerServiceWorker(nav: Navigator | undefined = typeof navigator === "undefined" ? undefined : navigator): Promise<ServiceWorkerRegistration | null> {
  if (!nav || !("serviceWorker" in nav)) return null;
  try {
    return await nav.serviceWorker.register("/sw.js");
  } catch {
    return null;
  }
}
