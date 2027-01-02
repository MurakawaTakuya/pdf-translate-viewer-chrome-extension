// The popup of "Fig. 3" in the text: the figure, without leaving the line.
import { MARGIN, popupElements } from "./popup.js";
import { createZoomView } from "./zoom-view.js";

const NAMES = {
  figure: ["図", "この図へ移動"],
  table: ["表", "この表へ移動"],
  equation: ["式", "この式へ移動"],
  algorithm: ["アルゴリズム", "このアルゴリズムへ移動"],
};
const TITLE = 47; // the height of the bar above the picture
const BORDER = 2; // of both sides
const NARROWEST = 340; // for the title and the buttons
const LARGEST = 1.7; // times the size of the page on paper
const LARGEST_ZOOM = 4;
const READABLE = 1.15;
const SLOW = 400; // ms after which the popup says that it is loading

export const placeName = ({ kind, label, text }) =>
  NAMES[kind] ? `${NAMES[kind][0]}${label}` : text || "飛び先";

// Where the popup goes, so that all of the picture is in the window: below or
// above the text, or beside it where that leaves too little height. rect is the
// text, and window the part below the toolbar: { top, width, height }.
export function fitPicture({ region, size }, rect, window) {
  const bottom = window.top + window.height;
  const sides = [
    ["below", window.width, bottom - rect.bottom - 6],
    ["above", window.width, rect.top - 6 - window.top],
    ["right", window.width - rect.right - MARGIN, window.height - MARGIN],
    ["left", rect.left - MARGIN, window.height - MARGIN],
  ]
    .filter(([, width]) => width - 2 * MARGIN >= NARROWEST)
    .map(([side, width, height]) => ({
      side,
      scale: Math.min(
        LARGEST / size,
        (width - 2 * MARGIN - BORDER) / region.width,
        Math.max(1, height - MARGIN - TITLE - BORDER) / region.height
      ),
    }));
  const best = (list) => list.reduce((a, b) => (b.scale > a.scale ? b : a));
  const any = best(sides);
  // Beside the text it covers the rest of the line.
  const near = best(sides.slice(0, 2));
  const { side, scale } =
    near.scale * size >= READABLE || near.scale >= any.scale * 0.8 ? near : any;
  const width = Math.round(Math.max(NARROWEST, region.width * scale)) + BORDER;
  const height = Math.round(region.height * scale) + TITLE + BORDER;
  const clamp = (value, from, to) => Math.max(from, Math.min(value, to));
  const along = clamp(rect.left - 24, MARGIN, window.width - width - MARGIN);
  const beside = clamp(
    (rect.top + rect.bottom - height) / 2,
    window.top + MARGIN,
    bottom - height - MARGIN
  );
  const [left, top] = {
    below: [along, rect.bottom + 6],
    above: [along, rect.top - 6 - height],
    right: [rect.right + MARGIN, beside],
    left: [rect.left - MARGIN - width, beside],
  }[side];
  return { side, scale, left, top, width, height };
}

// draw(place) finds the picture: { page, region, size, whole, render }. region
// is in the coordinates of the page, whole is the size of the page in them, size
// is how much they are larger than on paper, and render(scale) draws the page.
export function createPlacePopup({
  document,
  shell,
  controlKey,
  draw,
  goToPlace,
}) {
  const { element, button } = popupElements(document);

  function header(place, page) {
    const head = element("header");
    const title = element("div", "place-title", placeName(place));
    if (page !== undefined)
      title.append(element("span", "", `${page + 1}ページ`));
    const controls = element("div", "reference-controls");
    controls.append(
      button(
        "reference-button primary",
        NAMES[place.kind]?.[1] ?? "ここへ移動",
        "",
        () => {
          shell.close();
          goToPlace(place);
        }
      ),
      button("icon-close", "", "閉じる", () => shell.close({ focus: true }))
    );
    head.append(title, controls);
    return head;
  }

  function note(text) {
    const body = element("div", "reference-body");
    const line = element("p", "reference-note", text);
    line.setAttribute("role", "status");
    body.append(line);
    return body;
  }

  async function show(place, { box, moveTo }, { rect, top = 0 }, zooming) {
    const fill = (page, body) => box.replaceChildren(header(place, page), body);
    // Mostly the picture is there at once, and then only that is seen.
    // Not with visibility, which would take the focus from it.
    Object.assign(box.style, { opacity: "0", pointerEvents: "none" });
    const reveal = () =>
      Object.assign(box.style, { opacity: "", pointerEvents: "" });
    fill(undefined, note("読み込んでいます…"));
    const slow = setTimeout(reveal, SLOW);
    try {
      const found = await draw(place);
      if (!box.isConnected) return;
      const { region } = found;
      const { clientWidth, clientHeight } = document.documentElement;
      const at = fitPicture(found, rect, {
        top,
        width: clientWidth,
        height: clientHeight - top,
      });
      const view = element("div", "place-view");
      view.tabIndex = 0;
      view.setAttribute("aria-label", `${placeName(place)}とそのまわり`);
      view.style.height = Math.round(region.height * at.scale) + "px";
      const zoom = createZoomView({
        view,
        size: found.whole,
        region,
        start: at.scale,
        largest: Math.max(at.scale, LARGEST_ZOOM / found.size),
        draw: found.render,
        isOpen: () => box.isConnected,
        controlKey,
      });
      zooming.view = zoom;
      Object.assign(zooming.keys, zoom.keys);
      fill(found.page, view);
      moveTo(at);
      await zoom.show();
    } catch (error) {
      console.error("飛び先を表示できませんでした", error);
      fill(undefined, note("ここには表示できませんでした。"));
    } finally {
      clearTimeout(slow);
      reveal();
    }
  }

  return {
    // Returns the box at once; done tells when the picture is there.
    open(place, at) {
      const zooming = { keys: {}, view: null };
      const opened = shell.open({
        ...at,
        label: placeName(place),
        width: 480,
        keys: zooming.keys,
        onClose: () => zooming.view?.release(),
      });
      return { box: opened.box, done: show(place, opened, at, zooming) };
    },
  };
}
