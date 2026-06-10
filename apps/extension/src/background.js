chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["b0xUrl", "b0xApiKey"], (value) => {
    if (!value.b0xUrl) chrome.storage.local.set({ b0xUrl: "" });
    if (!value.b0xApiKey) chrome.storage.local.set({ b0xApiKey: "" });
  });
});
