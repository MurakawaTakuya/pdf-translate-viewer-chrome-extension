// The box that opens beside something in the text. One is open at a time.

export const MARGIN = 8; // to the edges of the window
const HOLD = 120; // of the title bar that stays in the window
const SLIP = 3; // a press that moves less is not a drag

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
    opener = null,
    closed = null;

  function close({ focus = false } = {}) {
    if (!box) return;
    // A popup that opened under the mouse did not take the focus.
    const hadFocus = box.contains(document.activeElement);
    box.remove();
    box = null;
    if (focus && hadFocus) opener?.focus?.({ preventScroll: true });
    opener = null;
    closed?.();
    closed = null;
  }

  // Below the text, or above it where there is more room. Above, its lower
  // edge is fixed, so that it does not cover the text when it grows.
  function place(rect, top) {
    const { clientHeight } = document.documentElement;
    const below = clientHeight - rect.bottom,
      above = rect.top - top;
    const under = below >= 320 || below >= above;
    // Between two pixels the text and the picture would be blurred.
    if (under)
      box.style.top = window.scrollY + Math.round(rect.bottom) + 6 + "px";
    else
      box.style.bottom =
        clientHeight - (window.scrollY + Math.round(rect.top)) + 6 + "px";
  }
  function setWidth(rect, wanted) {
    const { clientWidth } = document.documentElement;
    const width = Math.min(wanted, clientWidth - 2 * MARGIN);
    box.style.width = width + "px";
    box.style.left =
      window.scrollX +
      Math.round(
        Math.max(MARGIN, Math.min(rect.left - 24, clientWidth - width - MARGIN))
      ) +
      "px";
  }

  // From now on the popup stays where it is on the screen.
  function fix(el) {
    const { left, top } = el.getBoundingClientRect();
    el.style.position = "fixed";
    el.style.left = left + "px";
    el.style.top = top + "px";
    el.style.bottom = "";
  }

  // The title bar moves the popup. Where the reader puts it, it stays on the
  // screen while the page scrolls.
  function makeMovable(moved, toolbar) {
    let grip = null;
    const { style, classList } = moved;
    moved.addEventListener("pointerdown", (event) => {
      if (event.button || !event.target.closest("header")) return;
      if (event.target.closest("button, a")) return;
      const { left, top } = moved.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      grip = { x, y, dx: x - left, dy: y - top, moving: false };
      moved.setPointerCapture(event.pointerId);
    });
    moved.addEventListener("pointermove", (event) => {
      if (!grip) return;
      const { clientX: x, clientY: y } = event;
      if (!grip.moving) {
        if (Math.hypot(x - grip.x, y - grip.y) < SLIP) return;
        grip.moving = true;
        classList.add("moving");
        fix(moved);
      }
      const { clientWidth, clientHeight } = document.documentElement;
      const clamp = (value, from, to) => Math.max(from, Math.min(value, to));
      const width = moved.offsetWidth;
      style.left = clamp(x - grip.dx, HOLD - width, clientWidth - HOLD) + "px";
      style.top = clamp(y - grip.dy, toolbar, clientHeight - 40) + "px";
    });
    for (const type of ["pointerup", "pointercancel"])
      moved.addEventListener(type, () => {
        grip = null;
        classList.remove("moving");
      });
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
    // Before the page under it is laid out anew.
    stay() {
      if (box) fix(box);
    },
    close,
    // rect: where the text is on the screen; top: the lower edge of the
    // toolbar; from: what gets the focus back. Returns the box, and a function
    // that puts it at { left, top, width, height } of the window instead. onClose
    // runs when it is closed in any way.
    open({
      rect,
      top = 0,
      from = null,
      label,
      width = 570,
      keys = {},
      focus = true,
      onClose = () => {},
    }) {
      close();
      closed = onClose;
      opener = from;
      box = document.createElement("section");
      box.className = "reference-popup";
      box.tabIndex = -1;
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", label);
      box.onkeydown = (event) => {
        // Cmd and + is for the page, also while the popup has the focus.
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const run =
          event.key === "Escape"
            ? () => close({ focus: true })
            : keys[event.key];
        if (!run) return;
        run();
        event.preventDefault();
        event.stopPropagation();
      };
      makeMovable(box, top);
      document.body.append(box);
      place(rect, top);
      setWidth(rect, width);
      if (focus) box.focus({ preventScroll: true });
      const { style } = box;
      const moveTo = (to) => {
        style.width = to.width + "px";
        style.bottom = "";
        if (style.position === "fixed") {
          // Moved by the reader, or the page was zoomed, in the meantime.
          const { left, top: y } = box.getBoundingClientRect();
          const { clientWidth, clientHeight } = document.documentElement;
          const fit = (value, from, end) =>
            Math.round(Math.max(from, Math.min(value, end - MARGIN))) + "px";
          style.left = fit(left, MARGIN, clientWidth - to.width);
          style.top = fit(y, top + MARGIN, clientHeight - to.height);
          return;
        }
        style.left = window.scrollX + Math.round(to.left) + "px";
        style.top = window.scrollY + Math.round(to.top) + "px";
      };
      return { box, moveTo };
    },
  };
}
