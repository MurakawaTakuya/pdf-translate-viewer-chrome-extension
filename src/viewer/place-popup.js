// The popup of "Fig. 3" in the text: the figure, without leaving the line.
import { popupElements } from "./popup.js";

const NAMES = {
  figure: ["図", "この図へ移動"],
  table: ["表", "この表へ移動"],
  equation: ["式", "この式へ移動"],
  algorithm: ["アルゴリズム", "このアルゴリズムへ移動"],
};
const SCREEN = 0.62; // of the height of the window, for the picture
const AROUND_PICTURE = 110; // the title and the button
const LARGEST = 1.7; // times the size of the page on paper

export const placeName = ({ kind, label, text }) =>
  NAMES[kind] ? `${NAMES[kind][0]}${label}` : text || "飛び先";

// draw(place) finds the picture: { region, size, render }. region is in the
// coordinates of the page, size is how much they are larger than on paper, and
// render(scale) draws the whole page.
export function createPlacePopup({ document, window, shell, draw, goToPlace }) {
  const { element, button } = popupElements(document);

  // As large as fits, but all of it if that leaves it readable.
  function scaleOf({ region, size }, width, height) {
    const wide = Math.min(width / region.width, LARGEST / size);
    const whole = Math.min(wide, height / region.height);
    return whole > wide * 0.6 ? whole : wide;
  }

  function header(place, page) {
    const head = element("header");
    const title = element("div", "place-title", placeName(place));
    if (page !== undefined)
      title.append(element("span", "", `${page + 1}ページ`));
    const controls = element("div", "reference-controls");
    controls.append(
      button("", "×", "閉じる", () => shell.close({ focus: true }))
    );
    head.append(title, controls);
    return head;
  }

  function footer(place) {
    const foot = element("footer");
    const go = NAMES[place.kind]?.[1] ?? "ここへ移動";
    foot.append(
      button("reference-button primary", go, "", () => {
        shell.close();
        goToPlace(place);
      })
    );
    return foot;
  }

  function note(text) {
    const body = element("div", "reference-body");
    const line = element("p", "reference-note", text);
    line.setAttribute("role", "status");
    body.append(line);
    return body;
  }

  async function show(place, { box, room, resize }) {
    const fill = (page, body) =>
      box.replaceChildren(header(place, page), body, footer(place));
    fill(undefined, note("読み込んでいます…"));
    let found;
    try {
      found = await draw(place);
    } catch (error) {
      console.error("飛び先を表示できませんでした", error);
      fill(undefined, note("ここには表示できませんでした。"));
      return;
    }
    if (!box.isConnected) return;
    const { region, size } = found;
    // A figure over both columns needs more room than one in a column.
    const border = 2;
    const inner = resize(region.width / size > 330 ? 800 : 480) - border;
    const height = Math.min(
      document.documentElement.clientHeight * SCREEN,
      Math.max(200, room - AROUND_PICTURE)
    );
    const scale = scaleOf(found, inner, height);
    const width = Math.round(
      Math.min(inner, Math.max(320, region.width * scale))
    );
    resize(width + border);
    const view = element("div", "place-view");
    view.tabIndex = 0;
    view.setAttribute("aria-label", `${placeName(place)}とそのまわり`);
    view.style.height =
      Math.round(Math.min(height, region.height * scale)) + "px";
    fill(found.page, view);
    const canvas = await found.render(scale, window.devicePixelRatio || 1);
    if (!box.isConnected) return;
    view.append(canvas);
    // The rest of the page is there to scroll to.
    const spare = Math.max(0, width - region.width * scale);
    view.scrollTo(region.left * scale - spare / 2, region.top * scale);
  }

  return {
    // Returns the box at once; done tells when the picture is there.
    open(place, at) {
      const opened = shell.open({ ...at, label: placeName(place), width: 480 });
      return { box: opened.box, done: show(place, opened) };
    },
  };
}
