import test from "node:test";
import assert from "node:assert/strict";
import { createZoomView } from "../src/viewer/zoom-view.js";

// A view of 400 x 300 on a page of 600 x 800, with a figure that fits at 1.
async function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = {
    clientWidth: 400,
    clientHeight: 300,
    scrollLeft: 0,
    scrollTop: 0,
    listeners: {},
    children: [],
    addEventListener(type, run) {
      this.listeners[type] = run;
    },
    append(el) {
      this.children = [el];
    },
    scrollBy(left, top) {
      this.scrollTo(this.scrollLeft + left, this.scrollTop + top);
    },
    scrollTo(left, top) {
      this.scrollLeft = left;
      this.scrollTop = top;
    },
    getBoundingClientRect: () => ({ left: 1000, top: 100 }),
  };
  const drawn = [];
  let open = true,
    held = false;
  const zoom = createZoomView({
    view,
    size: { width: 600, height: 800 },
    region: { left: 100, top: 200, width: 400, height: 300 },
    start: 1,
    largest: 4,
    draw: async (scale) => {
      drawn.push(scale);
      // In the middle of the view while it is smaller, as margin: auto does.
      const canvas = {
        style: {},
        replaceWith: (next) => view.append(next),
        get offsetLeft() {
          return Math.max(0, (400 - parseFloat(this.style.width)) / 2);
        },
        get offsetTop() {
          return Math.max(0, (300 - parseFloat(this.style.height)) / 2);
        },
      };
      return canvas;
    },
    isOpen: () => open,
    controlKey: { isHeld: () => held },
  });
  await zoom.show();
  const settle = async () => {
    t.mock.timers.tick(200);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const event = { prevented: 0, stopped: 0 };
  const wheel = (deltaY, ctrlKey = true) =>
    view.listeners.wheel({
      ctrlKey,
      deltaY,
      deltaMode: 0,
      clientX: 1100,
      clientY: 250,
      preventDefault: () => event.prevented++,
      stopPropagation: () => event.stopped++,
    });
  return {
    view,
    zoom,
    drawn,
    settle,
    wheel,
    event,
    at: () => [view.scrollLeft, view.scrollTop].map(Math.round),
    close: () => (open = false),
    hold: (value) => (held = value),
  };
}

test("a pinch zooms the picture around the mouse, and not the page behind it", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.at(), [100, 200]);
  // The point under the mouse is 200, 350 of the page.
  f.wheel(-Math.log(2) / 0.007);
  assert.equal(f.view.children[0].style.width, "1200px");
  assert.deepEqual(f.at(), [2 * 200 - 100, 2 * 350 - 150]);
  assert.deepEqual([f.event.prevented, f.event.stopped], [1, 1]);
  assert.deepEqual(f.drawn, [1]); // stretched until the fingers rest
  await f.settle();
  assert.deepEqual(f.drawn.map(Math.round), [1, 2]);
  assert.deepEqual(f.at(), [300, 550]);
});

test("zooming ends at the whole page and at the largest scale", async (t) => {
  const f = await fixture(t);
  f.wheel(-5000);
  assert.equal(f.view.children[0].style.width, "2400px");
  // A figure that is cut off can be seen with all that is around it.
  f.wheel(5000);
  assert.equal(f.view.children[0].style.height, "300px");
  assert.equal(f.view.children[0].style.width, "225px");
  f.zoom.keys[0]();
  assert.equal(f.view.children[0].style.width, "600px");
  assert.deepEqual(f.at(), [100, 200]); // as it was in the beginning
});

test("scrolling is left to the browser; keys and a double click zoom too", async (t) => {
  const f = await fixture(t);
  f.wheel(-100, false);
  assert.equal(f.event.prevented, 0);
  // With the Ctrl key the wheel scrolls, as it does for the page.
  f.hold(true);
  f.wheel(30);
  assert.equal(f.view.children[0].style.width, "600px");
  assert.deepEqual(f.at(), [100, 230]);
  assert.deepEqual([f.event.prevented, f.event.stopped], [1, 1]);
  f.hold(false);
  f.zoom.keys["+"]();
  assert.equal(f.view.children[0].style.width, "750px");
  f.zoom.keys[0]();
  const click = { clientX: 1100, clientY: 250, preventDefault() {} };
  f.view.listeners.dblclick(click);
  assert.equal(f.view.children[0].style.width, "1200px");
  f.view.listeners.dblclick(click);
  assert.equal(f.view.children[0].style.width, "600px");
});

test("nothing is drawn for a popup that was closed", async (t) => {
  const f = await fixture(t);
  f.wheel(-50);
  f.close();
  await f.settle();
  assert.deepEqual(f.drawn, [1]);
});
