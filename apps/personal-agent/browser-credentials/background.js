// Keeps site credentials in the browser extension, outside the agent service.

const STORAGE_KEY = "siteCredentials";

chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.kind !== "credentialForPage") return;
  const pageUrl = sender.url;
  if (!pageUrl) return;
  const origin = new URL(pageUrl).origin;
  chrome.storage.local.get(STORAGE_KEY).then((stored) => {
    const credential = stored[STORAGE_KEY]?.[origin];
    sendResponse(credential ?? null);
  });
  return true;
});
