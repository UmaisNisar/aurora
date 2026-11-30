/** Registers the service worker in production builds only (dev serves fresh files and no sw.js). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Unsupported or blocked (e.g. private mode): the app works without offline support.
    });
  });
}
