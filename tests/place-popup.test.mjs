import test from "node:test";
import assert from "node:assert/strict";
import { createHover } from "../src/viewer/hover.js";
import { createPopup } from "../src/viewer/popup.js";
import {
  createPlacePopup,
  fitPicture,
  placeName,
} from "../src/viewer/place-popup.js";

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
    listeners: {},
    addEventListener(type, run) {
      this.listeners[type] = run;
    },
    setPointerCapture() {},
    classList: { add() {}, remove() {} },
    replaceWith() {},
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
  const rect = { left: 300, right: 350, top: 200, bottom: 212 };
  const at = { rect, top: 60, from };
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
  const canvas = { isCanvas: true, style: {} };
  const scales = [];
  const f = fixture(async () => ({
    page: 4,
    size: 1,
    region: { left: 320, top: 100, width: 250, height: 200 },
    whole: { width: 600, height: 800 },
    render: async (scale) => {
      scales.push(scale);
      return canvas;
    },
  }));
  await f.popup.open(FIGURE, f.at).done;
  const box = f.box();
  const view = box.find(f.has("place-view"));
  assert.deepEqual(scales, [1.7]); // not larger than 1.7 times the paper
  assert.equal(view.style.height, "340px");
  assert.deepEqual(view.scrolled, [544, 170]);
  assert.ok(view.children.includes(canvas));
  assert.ok(box.find((el) => el.textContent === "5ページ"));
  box.find((el) => el.textContent === "この図へ移動").onclick();
  assert.deepEqual(f.moved, [FIGURE]);
  assert.equal(f.shell.isOpen, false);
});

test("all of a figure and its caption is in the window, wherever the text is", () => {
  const window = { top: 52, width: 1512, height: 707 }; // a 14-inch laptop
  const figures = [
    [300, 480], // in a column, with a long caption
    [620, 230], // over both columns
    [620, 760], // a whole page
    [300, 60], // an equation
  ];
  for (const [width, height] of figures)
    for (const y of [60, 400, 740])
      for (const x of [60, 700, 1400]) {
        const rect = { left: x, right: x + 50, top: y, bottom: y + 12 };
        const found = { region: { width, height }, size: 1.2 };
        const at = fitPicture(found, rect, window);
        const bottom = at.top + 47 + height * at.scale;
        const where = `${width}x${height} at ${x},${y}: ${JSON.stringify(at)}`;
        assert.ok(at.top >= 52 && bottom <= 759, where);
        assert.ok(at.left >= 0 && at.left + at.width <= 1512, where);
        assert.ok(at.width >= width * at.scale, where);
        // The text itself stays in sight.
        const beside = at.left >= rect.right || at.left + at.width <= rect.left;
        assert.ok(beside || at.top >= rect.bottom || bottom <= rect.top, where);
      }
});

test("a popup goes beside the text only where there is too little height", () => {
  const window = { top: 52, width: 1512, height: 707 };
  const middle = { left: 200, right: 250, top: 400, bottom: 412 };
  const side = (width, height) =>
    fitPicture({ region: { width, height }, size: 1.2 }, middle, window).side;
  assert.equal(side(620, 200), "below");
  assert.equal(side(300, 480), "right");
  const right = { left: 1300, right: 1350, top: 400, bottom: 412 };
  const tall = { region: { width: 300, height: 480 }, size: 1.2 };
  assert.equal(fitPicture(tall, right, window).side, "left");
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
  for (const link of links) link.isConnected = true;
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
  assert.equal(f.hover.isPassing, true);
  f.hover.press("図2", b); // keeps what is open, without opening it again
  assert.equal(f.opened.length, 2);
  assert.equal(f.hover.isPassing, false);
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

test("the title bar moves the popup, and it stays on the screen there", () => {
  const { document, window } = fakeWindow();
  const shell = createPopup({ document, window });
  const rect = { left: 300, right: 350, top: 200, bottom: 212 };
  const { box } = shell.open({ rect, top: 60, label: "図3" });
  box.offsetWidth = 400;
  box.getBoundingClientRect = () => ({ left: 276, top: 218 });
  const on = (...names) => ({
    closest: (selector) => names.some((name) => selector.includes(name)),
  });
  const send = (type, clientX, clientY, target) =>
    box.listeners[type]({ clientX, clientY, target, button: 0, pointerId: 1 });
  const drag = (target, x, y) => {
    send("pointerdown", 300, 230, target);
    send("pointermove", x, y);
    send("pointerup", x, y);
  };
  const at = () => [box.style.position, box.style.left, box.style.top];
  const before = at();
  drag(on("header", "button"), 700, 500); // a press on a button of the bar
  drag(on("div"), 700, 500); // the picture
  drag(on("header"), 301, 231); // a click that slipped a little
  assert.deepEqual(at(), before);
  drag(on("header"), 700, 500);
  assert.deepEqual(at(), ["fixed", "676px", "488px"]);
  send("pointermove", 10, 10); // let go
  assert.deepEqual(at(), ["fixed", "676px", "488px"]);
  // The bar cannot get lost under the toolbar or outside the window.
  drag(on("header"), -900, -900);
  assert.deepEqual(at(), ["fixed", "-280px", "60px"]);
  drag(on("header"), 5000, 5000);
  assert.deepEqual(at(), ["fixed", "1380px", "960px"]);
});

test("a popup can stay at its place on the screen, and Cmd keys are left to the page", () => {
  const { document, window } = fakeWindow();
  const shell = createPopup({ document, window });
  const rect = { left: 300, right: 350, top: 200, bottom: 212 };
  let pressed = 0;
  const keys = { "+": () => pressed++ };
  shell.stay(); // nothing is open
  const { box } = shell.open({ rect, top: 60, label: "図3", keys });
  box.getBoundingClientRect = () => ({ left: 276, top: 218 });
  shell.stay();
  const { position, left, top } = box.style;
  assert.deepEqual([position, left, top], ["fixed", "276px", "218px"]);
  const key = { key: "+", preventDefault() {}, stopPropagation() {} };
  box.onkeydown({ ...key, metaKey: true });
  assert.equal(pressed, 0);
  box.onkeydown(key);
  assert.equal(pressed, 1);
});

test("a link that a new translation replaces leaves no popup behind", () => {
  const f = hovering();
  const [a] = f.links;
  a.isConnected = false; // while the mouse was resting on it
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  assert.equal(f.shell.isOpen, false);
  a.isConnected = true;
  f.hover.enter("図1", a, f.mouse);
  f.wait();
  f.hover.moved(a);
  f.wait();
  assert.equal(f.shell.isOpen, true);
  a.isConnected = false; // it cannot tell any more that the mouse left
  f.hover.moved(f.box());
  f.wait();
  assert.equal(f.shell.isOpen, true);
  f.hover.moved(f.document.body);
  f.wait();
  assert.equal(f.shell.isOpen, false);
});

test("a popup that became fixed while it was loading is placed inside the window", () => {
  const { document, window } = fakeWindow();
  window.scrollY = 5000;
  const shell = createPopup({ document, window });
  const rect = { left: 300, right: 350, top: 800, bottom: 812 };
  const size = { left: 276, top: 300, width: 400, height: 500 };
  const first = shell.open({ rect, top: 60, label: "図3" });
  first.moveTo(size);
  assert.equal(first.box.style.top, "5300px"); // on the page
  const { box, moveTo } = shell.open({ rect, top: 60, label: "図3" });
  box.getBoundingClientRect = () => ({ left: 276, top: 818 });
  shell.stay();
  moveTo(size);
  const { position, left, top } = box.style;
  assert.deepEqual([position, left, top], ["fixed", "276px", "492px"]);
});

test("a popup keeps its focus while it loads, and gives its picture back when closed", async () => {
  const canvas = { style: {}, width: 900, height: 900 };
  let ready;
  const f = fixture(() => new Promise((resolve) => (ready = resolve)));
  const { box, done } = f.popup.open(FIGURE, f.at);
  assert.equal(box.style.visibility, undefined);
  assert.equal(box.style.opacity, "0");
  assert.equal(box.focused, true);
  ready({
    page: 4,
    size: 1,
    region: { left: 320, top: 100, width: 250, height: 200 },
    whole: { width: 600, height: 800 },
    render: async () => canvas,
  });
  await done;
  assert.equal(box.style.opacity, "");
  f.shell.close();
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});
