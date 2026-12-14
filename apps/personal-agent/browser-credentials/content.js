// Fills login forms only when the browser credential service matches this exact origin.

chrome.runtime.sendMessage({ kind: "credentialForPage" }, (credential) => {
  if (!credential || chrome.runtime.lastError) return;
  const password = document.querySelector('input[type="password"]');
  if (!password) return;
  const form = password.form ?? document;
  const username = form.querySelector('input[autocomplete="username"], input[type="email"], input[name="username"], input[name="email"]');
  if (username && !username.value) {
    username.value = credential.username;
    username.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (!password.value) {
    password.value = credential.password;
    password.dispatchEvent(new Event("input", { bubbles: true }));
  }
});
