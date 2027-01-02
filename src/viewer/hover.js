// Opens a popup while the mouse rests on a link, and keeps it while the mouse
// is on the popup. A click on either keeps it open until it is closed.

const REST = 250; // ms on the link: passing over it opens nothing
const LEAVE = 300; // ms to get from the link to the popup

// open(value, link, { hover }) opens the popup of a link in the shell.
export function createHover({ shell, open, setTimeout, clearTimeout }) {
  let link = null,
    kept = false,
    timer = 0;
  const mine = () => shell.isOpen && !!link && shell.from === link;

  const stop = () => {
    clearTimeout(timer);
    timer = 0;
  };
  function leave() {
    stop();
    timer = setTimeout(() => {
      timer = 0;
      if (mine() && !kept) shell.close();
    }, LEAVE);
  }

  function show(value, target, hover) {
    // A new translation of the block replaces its links.
    if (!target.isConnected) return;
    link = target;
    kept = !hover;
    const box = open(value, target, { hover });
    box.onpointerenter = stop;
    box.onpointerleave = leave;
    box.onpointerdown = () => (kept = true);
  }

  return {
    enter(value, target, event) {
      // A button is down while text is being selected.
      if (event.pointerType !== "mouse" || event.buttons) return;
      // What was opened with a click stays.
      if (shell.isOpen && (!mine() || kept)) return;
      stop();
      if (mine() && link === target) return;
      timer = setTimeout(() => {
        timer = 0;
        show(value, target, true);
      }, REST);
    },
    leave,
    // For every move of the mouse: a link that was replaced under it does not
    // tell that the mouse left.
    moved(element) {
      if (timer || !mine() || kept || link.isConnected) return;
      if (!shell.contains(element)) leave();
    },
    press(value, target) {
      stop();
      if (mine() && link === target) {
        kept = true;
        shell.focus();
      } else show(value, target, false);
    },
    // Whether the open popup is one that only the mouse keeps open.
    get isPassing() {
      return mine() && !kept;
    },
    // Whether a press on the element is about the open popup.
    owns: (element) => mine() && link.contains(element),
  };
}
