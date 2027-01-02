// A pinch on a trackpad comes as a wheel event with ctrlKey, the same as
// scrolling with the Ctrl key held. Only the key itself tells them apart.
export function watchControlKey(window) {
  let held = false;
  for (const type of ["keydown", "keyup"])
    window.addEventListener(type, (event) => {
      if (event.key === "Control") held = type === "keydown";
    });
  // While another frame has the focus, the keys go there.
  for (const type of ["pointermove", "pointerdown"])
    window.addEventListener(type, (event) => {
      held = !!event.ctrlKey;
    });
  window.addEventListener("blur", () => {
    held = false;
  });
  return { isHeld: () => held };
}
