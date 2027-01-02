import test from "node:test";
import assert from "node:assert/strict";
import { createHover } from "../src/viewer/hover.js";
import { createPopup } from "../src/viewer/popup.js";
import { createPlacePopup, placeName } from "../src/viewer/place-popup.js";

// As much of the DOM as the popups use, in a window of 1500 x 1000.
function fakeWindow() {
  const element = (tag) => ({
    tag,
    style: {},
    children: [],
    isConnected: false,
    textContent: "",
    attributes: {},
    clientWidth: 0,
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    contains(node) {
      return node === this || this.children.some((c) => c.contains?.(node));
    },
    focus() {
      this.focused = true;
      document.activeElement = this;
    },
    remove() {
      this.isConnected = false;
    },
    scrollTo(left, top) {
      this.scrolled = [Math.round(left), Math.round(top)];
    },
    find(test) {
      if (test(this)) return this;
      for (const child of this.children) {
        const found = child.find?.(test);
        if (found) return found;
      }
      return null;
    },
  });
  const body = element("body");
  const append = body.append;
  body.append = (...children) => {
    for (const child of children) child.isConnected = true;
    append.apply(body, children);
  };
  const document = {
    body,
    documentElement: { clientWidth: 1500, clientHeight: 1000 },
    createElement: element,
  };
  document.activeElement = body;
  return { document, window: { scrollX: 0, scrollY: 0, devicePixelRatio: 2 } };
}

const FIGURE = { kind: "figure", label: "3", text: "Figure 3" };
function fixture(draw) {
  const { document, window } = fakeWindow();
  const shell = createPopup({ document, window });
  const moved = [];
  const popup = createPlacePopup({
    document,
    window,
    shell,
    draw,
    goToPlace: (place) => moved.push(place),
  });
  const from = document.createElement("a");
  const at = { rect: { left: 300, top: 200, bottom: 212 }, top: 60, from };
  const box = () => document.body.children.at(-1);
  const has = (name) => (el) => el.className?.split(" ").includes(name);
  return { popup, shell, at, from, moved, box, has };
}

test("places are named as in Japanese, or as the paper names them", () => {
  assert.equal(placeName(FIGURE), "図3");
  assert.equal(placeName({ kind: "table", label: "IV" }), "表IV");
  assert.equal(
    placeName({ kind: "theorem", label: "2.4", text: "Lemma 2.4" }),
    "Lemma 2.4"
  );
  assert.equal(placeName({ kind: null, label: "", text: "" }), "飛び先");
});

test("the popup shows the figure, with the rest of the page to scroll to", async () => {
  const canvas = { isCanvas: true };
  const scales = [];
  const f = fixture(async () => ({
    page: 4,
    size: 1,
    region: { left: 320, top: 100, width: 250, height: 200 },
    render: async (scale, ratio) => {
      scales.push([scale, ratio]);
      return canvas;
    },
  }));
  await f.popup.open(FIGURE, f.at).done;
  const box = f.box();
  const view = box.find(f.has("place-view"));
  assert.deepEqual(scales, [[1.7, 2]]); // not larger than 1.7 times the paper
  assert.equal(view.style.height, "340px");
  assert.deepEqual(view.scrolled, [544, 170]);
  assert.ok(view.children.includes(canvas));
  assert.ok(box.find((el) => el.textContent === "5ページ"));
  box.find((el) => el.textContent === "この図へ移動").onclick();
  assert.deepEqual(f.moved, [FIGURE]);
  assert.equal(f.shell.isOpen, false);
});

test("a wide figure gets a wider popup, and a tall one fits in the window", async () => {
  const shown = async (region) => {
    const f = fixture(async () => ({
      page: 0,
      size: 1,
      region: { left: 50, top: 100, ...region },
      render: async () => ({}),
    }));
    await f.popup.open(FIGURE, f.at).done;
    return [
      f.box().style.width,
      f.box().find(f.has("place-view")).style.height,
    ];
  };
  assert.deepEqual(await shown({ width: 500, height: 200 }), [
    "800px",
    "319px",
  ]);
  const [, height] = await shown({ width: 500, height: 640 });
  assert.equal(height, "620px");
});

test("a popup that was closed while the page was read stays closed", async () => {
  let ready;
  const f = fixture(() => new Promise((resolve) => (ready = resolve)));
  const opening = f.popup.open(FIGURE, f.at).done;
  f.shell.close({ focus: true });
  assert.equal(f.from.focused, true);
  ready({ region: {}, render: () => assert.fail("drawn for nobody") });
  await opening;
  assert.equal(f.shell.isOpen, false);
});

test("a place that cannot be drawn can still be jumped to", async (t) => {
  t.mock.method(console, "error", () => {});
  const f = fixture(async () => {
    throw new Error("broken page");
  });
  await f.popup.open(FIGURE, f.at).done;
  assert.ok(f.box().find((el) => /表示できませんでした/.test(el.textContent)));
  f.box()
    .find((el) => el.textContent === "この図へ移動")
    .onclick();
  assert.deepEqual(f.moved, [FIGURE]);
});

// A shell whose popups are opened by resting on links, with timers by hand.
function hovering() {
  const { document, window } = fakeWindow();
  const shell = createPopup({ document, window });
  const opened = [];
  let timer = null;
  const hover = createHover({
    shell,
    open(value, link, { hover }) {
      opened.push([value, hover]);
      const rect = { left: 0, top: 100, bottom: 112 };
      return shell.open({ rect, from: link, label: value, focus: !hover }).box;
    },
    setTimeout: (run, ms) => (timer = { run, ms }),
    clearTimeout: () => (timer = null),
  });
  const wait = () => {
    const { run } = timer ?? { run() {} };
    timer = null;
    run();
  };
  const mouse = { pointerType: "mouse", buttons: 0 };
  const links = [document.createElement("a"), document.createElement("a")];
  const box = () => document.body.children.at(-1);
  return { shell, hover, opened, wait, mouse, links, box, document };
}

test("resting on a link opens its popup without taking the focus, and leaving closes it", () => {
  const f = hovering();
  const [a] = f.links;
  f.hover.enter("図1", a, f.mouse);
  f.hover.leave(); // only passing over it
  f.wait();
  assert.deepEqual(f.opened, []);
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  assert.deepEqual(f.opened, [["図1", true]]);
  assert.equal(f.document.activeElement, f.document.body);
  f.hover.leave();
  f.box().onpointerenter(); // the mouse went on to the popup
  f.wait();
  assert.equal(f.shell.isOpen, true);
  f.box().onpointerleave();
  f.wait();
  assert.equal(f.shell.isOpen, false);
  // A click inside keeps it, as one on the link does.
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  f.box().onpointerdown();
  f.box().onpointerleave();
  f.wait();
  assert.equal(f.shell.isOpen, true);
});

test("another link takes over from a popup under the mouse, but not from a pressed one", () => {
  const f = hovering();
  const [a, b] = f.links;
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  f.hover.leave();
  f.hover.enter("図2", b, f.mouse);
  f.wait();
  assert.equal(f.shell.from, b);
  assert.equal(f.hover.owns(b), true);
  f.hover.press("図2", b); // keeps what is open, without opening it again
  assert.equal(f.opened.length, 2);
  assert.ok(f.shell.contains(f.document.activeElement));
  f.hover.leave();
  f.wait();
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  assert.equal(f.shell.from, b);
  f.shell.close({ focus: true });
  assert.equal(f.document.activeElement, b);
});

test("nothing opens under a finger, while selecting text, or over another popup", () => {
  const f = hovering();
  const [a] = f.links;
  f.hover.enter("図1", a, { pointerType: "touch", buttons: 0 });
  f.wait();
  f.hover.enter("図1", a, { pointerType: "mouse", buttons: 1 });
  f.wait();
  const rect = { left: 0, top: 100, bottom: 112 };
  f.shell.open({ rect, label: "引用文献" });
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  f.hover.leave();
  f.wait();
  assert.deepEqual(f.opened, []);
  assert.equal(f.shell.isOpen, true);
  f.shell.close();
  f.hover.press("図1", a);
  assert.deepEqual(f.opened, [["図1", false]]);
});
