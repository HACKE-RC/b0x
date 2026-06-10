chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "b0x:get-page-context") {
    sendResponse({
      url: location.href,
      title: document.title,
      selection: String(window.getSelection?.() ?? ""),
      text: document.body?.innerText?.slice(0, 12000) ?? ""
    });
  }
  return true;
});
