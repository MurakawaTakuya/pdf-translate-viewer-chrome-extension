import test from "node:test";
import assert from "node:assert/strict";
import { createReturnButton } from "../src/viewer/return-button.js";

// Three pages of 1000 with gaps of 12 in a window 600 high.
function fixture() {
  const body = [];
  let zoom = 1;
  const window = {
    scrollX: 0,
    scrollY: 0,
    scrollTo(x, y) {
      window.scrollX = x;
      window.scrollY = y;
    },
  };
  const document = {
    documentElement: { clientHeight: 600 },
    body: { append: (el) => body.push(el) },
    createElement: () => ({
      children: [],
      append(...children) {
        this.children.push(...children);
      },
      setAttribute() {},
      remove() {
        body.splice(body.indexOf(this), 1);
      },
    }),
  };
  const rows = [1, 2, 3].map((index) => ({
    index,
    box: {
      getBoundingClientRect() {
        const top = (index - 1) * 1012 * zoom - window.scrollY;
        return { top, bottom: top + 1000 * zoom, height: 1000 * zoom };
      },
    },
  }));
  const button = createReturnButton({
    document,
    window,
    rows: () => rows,
    boxOf: (row) => row.box,
  });
  return {
    window,
    button,
    body,
    zoom: (value) => (zoom = value),
    jump(y) {
      button.remember();
      window.scrollY = y;
      button.show();
    },
  };
}

test("the button leads back to the same place and disappears", () => {
  const f = fixture();
  f.window.scrollTo(40, 250);
  f.jump(2100);
  assert.equal(f.body.length, 1);
  const [back] = f.body[0].children;
  assert.match(back.textContent, /引用の位置に戻る（1ページ）/);
  f.window.scrollTo(0, 2300); // reading on in the bibliography
  f.button.scrolled();
  assert.equal(f.body.length, 1);
  back.onclick();
  assert.deepEqual([f.window.scrollX, f.window.scrollY], [40, 250]);
  assert.equal(f.body.length, 0);
});

test("the place stays right when the zoom changes in between", () => {
  const f = fixture();
  f.window.scrollTo(0, 250); // 550 of page 1 is in the middle
  f.jump(2100);
  f.zoom(2);
  f.body[0].children[0].onclick();
  assert.equal(f.window.scrollY, 2 * 550 - 300);
});

test("no button stays when the reader is back or never left", () => {
  const f = fixture();
  f.window.scrollTo(0, 2000);
  f.jump(2100); // the entry was on the screen already
  assert.equal(f.body.length, 0);
  f.window.scrollTo(0, 250);
  f.jump(2100);
  f.window.scrollTo(0, 400);
  f.button.scrolled();
  assert.equal(f.body.length, 0);
  f.button.scrolled(); // without a button there is nothing to do
  f.jump(2100);
  f.body[0].children[1].onclick(); // ×
  assert.equal(f.body.length, 0);
  assert.equal(f.window.scrollY, 2100);
});

test("a second jump replaces the button", () => {
  const f = fixture();
  f.window.scrollTo(0, 250);
  f.jump(2100);
  f.window.scrollTo(0, 1100);
  f.jump(2100);
  assert.equal(f.body.length, 1);
  assert.match(f.body[0].children[0].textContent, /2ページ/);
});
