// A picture in a box that can be scrolled and zoomed by itself: a pinch over it;
// + - 0; a double click for the part under the mouse.

const STEP = 1.25;
const CLOSER = 2; // by a double click
const PINCH = 0.007; // of the scale for one unit of the wheel, as for the page
const SETTLE = 140; // ms without a change before it is drawn again

// view is the box. size is the picture at scale 1, draw(scale) resolves to its
// canvas. start is the scale at which the region fits in the view; from there it
// gets smaller until all of the picture does.
export function createZoomView({
  view,
  size,
  region,
  start,
  largest,
  draw,
  isOpen,
  controlKey,
}) {
  const smallest = () =>
    Math.min(
      start,
      view.clientWidth / size.width,
      view.clientHeight / size.height
    );
  let scale = start,
    canvas = null,
    timer = 0,
    version = 0;

  function fit(el) {
    el.style.width = size.width * scale + "px";
    el.style.height = size.height * scale + "px";
  }

  // Gives the memory back at once.
  const free = (el) => void (el.width = el.height = 0);

  async function redraw() {
    const own = ++version;
    const next = await draw(scale);
    // Zoomed on, or closed, in the meantime.
    if (own !== version || !isOpen()) return free(next);
    fit(next);
    if (canvas) {
      const { scrollLeft, scrollTop } = view;
      canvas.replaceWith(next);
      free(canvas);
      view.scrollTo(scrollLeft, scrollTop);
    } else view.append(next);
    canvas = next;
  }

  // x and y: what stays in its place, in the view.
  function zoomTo(wanted, x = view.clientWidth / 2, y = view.clientHeight / 2) {
    const next = Math.max(smallest(), Math.min(largest, wanted));
    if (!canvas || next === scale) return;
    // A picture that is smaller than the view is in its middle.
    const left = (view.scrollLeft + x - canvas.offsetLeft) / scale,
      top = (view.scrollTop + y - canvas.offsetTop) / scale;
    scale = next;
    fit(canvas);
    view.scrollTo(
      left * scale - x + canvas.offsetLeft,
      top * scale - y + canvas.offsetTop
    );
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (isOpen()) redraw().catch((error) => console.error(error));
    }, SETTLE);
  }

  function showAll() {
    const spare = Math.max(0, view.clientWidth - region.width * scale);
    view.scrollTo(region.left * scale - spare / 2, region.top * scale);
  }

  function reset() {
    zoomTo(start);
    showAll();
  }

  const inView = (event) => {
    const { left, top } = view.getBoundingClientRect();
    return [event.clientX - left, event.clientY - top];
  };
  view.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation(); // or the page behind it would zoom
      const lines = event.deltaMode === 1 ? 16 : 1;
      if (controlKey.isHeld()) {
        view.scrollBy((event.deltaX || 0) * lines, event.deltaY * lines);
        return;
      }
      const change = Math.exp(-event.deltaY * lines * PINCH);
      zoomTo(scale * change, ...inView(event));
    },
    { passive: false }
  );
  view.addEventListener("dblclick", (event) => {
    event.preventDefault();
    if (scale !== start) reset();
    else zoomTo(scale * CLOSER, ...inView(event));
  });

  return {
    async show() {
      await redraw();
      showAll();
    },
    release() {
      version++;
      clearTimeout(timer);
      if (canvas) free(canvas);
      canvas = null;
    },
    keys: {
      "+": () => zoomTo(scale * STEP),
      "=": () => zoomTo(scale * STEP),
      "-": () => zoomTo(scale / STEP),
      0: reset,
    },
  };
}
