import assert from "node:assert/strict";
import test from "node:test";

const load = (n) => import(`../scripts/evaluation/cvf-access.mjs?case=${n}`);

test("only a 403 counts as CVF refusing scripts, and it is asked once", async (t) => {
  const answers = [
    [async () => new Response("", { status: 403 }), "HTTP 403"],
    [async () => new Response("ok"), ""],
    [async () => new Response("", { status: 503 }), ""],
    [async () => Promise.reject(new TypeError("fetch failed")), ""],
  ];
  for (const [n, [answer, expected]] of answers.entries()) {
    const mock = t.mock.method(globalThis, "fetch", answer);
    const { cvfRefusal, onCvf } = await load(n);
    assert.equal(await cvfRefusal(), expected);
    assert.equal(await cvfRefusal(), expected);
    assert.equal(mock.mock.callCount(), 1);
    assert.ok(onCvf("https://openaccess.thecvf.com/content/x.pdf"));
    assert.ok(!onCvf("https://arxiv.org/pdf/2301.08243"));
    mock.mock.restore();
  }
});
