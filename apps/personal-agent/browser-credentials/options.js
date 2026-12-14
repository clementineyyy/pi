// Manages browser-local credentials without sending them to Personal Agent.

const STORAGE_KEY = "siteCredentials";
const form = document.querySelector("#credential-form");
const sites = document.querySelector("#sites");
const status = document.querySelector("#status");

async function readCredentials() {
  return (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] ?? {};
}

async function renderSites() {
  const credentials = await readCredentials();
  sites.replaceChildren();
  for (const origin of Object.keys(credentials).sort()) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = origin;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      const current = await readCredentials();
      delete current[origin];
      await chrome.storage.local.set({ [STORAGE_KEY]: current });
      await renderSites();
    });
    item.append(label, " ", remove);
    sites.append(item);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  try {
    const url = new URL(String(data.get("origin")));
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
      throw new Error("Enter an HTTPS origin without a path or credentials.");
    const current = await readCredentials();
    current[url.origin] = {
      username: String(data.get("username")),
      password: String(data.get("password")),
    };
    await chrome.storage.local.set({ [STORAGE_KEY]: current });
    form.reset();
    status.textContent = `Saved ${url.origin}`;
    await renderSites();
  } catch (error) {
    status.textContent = error.message;
  }
});

renderSites();
