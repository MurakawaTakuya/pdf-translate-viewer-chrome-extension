// Tells the popup whether this tab shows a PDF, so that it offers the viewer only there.
// A PDF that a handler extension shows is text/html here: an empty page that Chrome
// makes around the viewer, with a body that fills the window. When in doubt, the
// answer is yes: a missing button is worse than a useless one.
function showsPdf() {
  if (document.contentType === "application/pdf") return true;
  if (document.contentType !== "text/html") return false;
  const body = document.body;
  if (!body || (!body.childElementCount && !body.textContent.trim()))
    return true;
  const { width, height, overflow } = body.style;
  return width === "100%" && height === "100%" && overflow === "hidden";
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === "isPdfPage") reply(showsPdf());
});
