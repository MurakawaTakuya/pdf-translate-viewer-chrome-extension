// The box that opens beside something in the text. One is open at a time.

export const MARGIN = 8; // to the edges of the window

export const popupElements = (document) => {
  const element = (tag, className = "", text = "") => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  const button = (className, text, label, run) => {
    const el = element("button", className, text);
    el.type = "button";
    if (label) {
      el.title = label;
      el.setAttribute("aria-label", label);
    }
    el.onclick = run;
    return el;
  };
  return { element, button };
};

export function createPopup({ document, window }) {
  let box = null,
    opener = null;

  function close({ focus = false } = {}) {
    if (!box) return;
    // A popup that opened under the mouse did not take the focus.
    const hadFocus = box.contains(document.activeElement);
    box.remove();
    box = null;
    if (focus && hadFocus) opener?.focus?.({ preventScroll: true });
    opener = null;
  }

  // Below the text, or above it where there is more room. Above, its lower
  // edge is fixed, so that it does not cover the text when it grows.
  function place(rect, top) {
    const { clientHeight } = document.documentElement;
    const below = clientHeight - rect.bottom,
      above = rect.top - top;
    const under = below >= 320 || below >= above;
    if (under) box.style.top = window.scrollY + rect.bottom + 6 + "px";
    else
      box.style.bottom = clientHeight - (window.scrollY + rect.top) + 6 + "px";
  }
  function setWidth(rect, wanted) {
    const { clientWidth } = document.documentElement;
    const width = Math.min(wanted, clientWidth - 2 * MARGIN);
    box.style.width = width + "px";
    box.style.left =
      window.scrollX +
      Math.max(MARGIN, Math.min(rect.left - 24, clientWidth - width - MARGIN)) +
      "px";
  }

  return {
    get isOpen() {
      return !!box;
    },
    get from() {
      return opener;
    },
    contains: (node) => !!box?.contains(node),
    focus: () => box?.focus({ preventScroll: true }),
    close,
    // rect: where the text is on the screen; top: the lower edge of the
    // toolbar; from: what gets the focus back. Returns the box, and a function
    // that puts it at { left, top, width } of the window instead.
    open({
      rect,
      top = 0,
      from = null,
      label,
      width = 570,
      keys = {},
      focus = true,
    }) {
      close();
      opener = from;
      box = document.createElement("section");
      box.className = "reference-popup";
      box.tabIndex = -1;
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", label);
      box.onkeydown = (event) => {
        const run =
          event.key === "Escape"
            ? () => close({ focus: true })
            : keys[event.key];
        if (!run) return;
        run();
        event.preventDefault();
        event.stopPropagation();
      };
      document.body.append(box);
      place(rect, top);
      setWidth(rect, width);
      if (focus) box.focus({ preventScroll: true });
      const { style } = box;
      const moveTo = (to) => {
        style.left = window.scrollX + to.left + "px";
        style.top = window.scrollY + to.top + "px";
        style.bottom = "";
        style.width = to.width + "px";
      };
      return { box, moveTo };
    },
  };
}
