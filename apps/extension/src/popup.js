const fields = {
  url: document.querySelector("#url"),
  key: document.querySelector("#key"),
  sandbox: document.querySelector("#sandbox"),
  command: document.querySelector("#command"),
  output: document.querySelector("#output")
};

function setOutput(value) {
  fields.output.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

async function storageGet() {
  return chrome.storage.local.get(["b0xUrl", "b0xApiKey", "b0xSandbox"]);
}

async function api(path, options = {}) {
  const config = await storageGet();
  if (!config.b0xUrl || !config.b0xApiKey) throw new Error("Configure API URL and key first");
  const response = await fetch(`${config.b0xUrl.replace(/\/+$/, "")}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${config.b0xApiKey}`,
      "content-type": "application/json",
      ...(options.headers ?? {})
    }
  });
  if (!response.ok) throw new Error(await response.text());
  const contentType = response.headers.get("content-type") ?? "";
  return contentType.includes("application/json") ? response.json() : response.text();
}

async function currentTabContext() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab");
  return chrome.tabs.sendMessage(tab.id, { type: "b0x:get-page-context" });
}

async function run(action) {
  try {
    setOutput(await action());
  } catch (error) {
    setOutput(error?.message ?? String(error));
  }
}

document.querySelector("#save").addEventListener("click", () => run(async () => {
  await chrome.storage.local.set({
    b0xUrl: fields.url.value,
    b0xApiKey: fields.key.value,
    b0xSandbox: fields.sandbox.value
  });
  return "saved";
}));

document.querySelector("#health").addEventListener("click", () => run(() => api("/health", { headers: {} })));

document.querySelector("#inspect").addEventListener("click", () => run(async () => {
  const context = await currentTabContext();
  return api("/api/browser/inspect", {
    method: "POST",
    body: JSON.stringify({ url: context.url, screenshot: true, includeLinks: true })
  });
}));

document.querySelector("#selection").addEventListener("click", () => run(async () => {
  const context = await currentTabContext();
  const content = context.selection || context.text || context.title || context.url;
  return api("/api/artifacts", {
    method: "POST",
    body: JSON.stringify({
      name: `${context.title || "page"}.txt`,
      kind: "file",
      contentType: "text/plain",
      contentBase64: btoa(unescape(encodeURIComponent(content))),
      metadata: { url: context.url, title: context.title }
    })
  });
}));

document.querySelector("#exec").addEventListener("click", () => run(async () => {
  const sandboxId = fields.sandbox.value;
  if (!sandboxId) throw new Error("sandbox id required");
  await chrome.storage.local.set({ b0xSandbox: sandboxId });
  return api(`/api/sandboxes/${encodeURIComponent(sandboxId)}/exec`, {
    method: "POST",
    body: JSON.stringify({ command: fields.command.value })
  });
}));

storageGet().then((config) => {
  fields.url.value = config.b0xUrl ?? "";
  fields.key.value = config.b0xApiKey ?? "";
  fields.sandbox.value = config.b0xSandbox ?? "";
}).catch((error) => setOutput(error.message));
