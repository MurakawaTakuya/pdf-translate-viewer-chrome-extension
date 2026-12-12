// Local server for the translation benchmark page.
// Serves the repository read-only, the papers from --data and saves results to --out.
// Cross-origin isolation (COOP/COEP) lets wllama use threads, as in the extension.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    data: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8766" },
    // 拡張機能はPDFのページの中の枠として動くので、分離されず、wllamaは1スレッドになる。
    // その状態で測るときに付ける
    "no-isolation": { type: "boolean", default: false },
  },
});
if (!values.data || !values.out)
  throw new Error(
    "Usage: node scripts/evaluation/translation-bench/serve.mjs --data DIR --out DIR [--port 8766]"
  );
const root = resolve(import.meta.dirname, "../../..");
const data = resolve(values.data);
const out = resolve(values.out);
await mkdir(out, { recursive: true });

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};
const isolation = values["no-isolation"]
  ? { "Cache-Control": "no-store" }
  : {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    };

function inside(base, path) {
  const full = normalize(join(base, path));
  return full === base || full.startsWith(base + sep) ? full : null;
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = decodeURIComponent(url.pathname);
  try {
    if (req.method === "POST" && path.startsWith("/results/")) {
      // ほかのサイトのページから結果を書き換えられないよう、このサーバーのページからだけ受け付ける
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${values.port}`)
        throw new Error("origin");
      const name = path.slice("/results/".length);
      if (!/^[\w.-]+\.json$/.test(name)) throw new Error("bad name");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString("utf8");
      JSON.parse(body);
      await writeFile(join(out, name), body);
      res.writeHead(204, isolation).end();
      return;
    }
    if (req.method !== "GET") throw new Error("method");
    if (path === "/") {
      res
        .writeHead(302, {
          ...isolation,
          Location: "/scripts/evaluation/translation-bench/index.html",
        })
        .end();
      return;
    }
    const file = path.startsWith("/data/")
      ? inside(data, path.slice("/data/".length))
      : inside(root, path.slice(1));
    if (!file) throw new Error("outside");
    const body = await readFile(file);
    res
      .writeHead(200, {
        ...isolation,
        "Content-Type": types[extname(file)] || "application/octet-stream",
      })
      .end(body);
  } catch (error) {
    res
      .writeHead(error.code === "ENOENT" ? 404 : 400, isolation)
      .end(String(error.message));
  }
}).listen(Number(values.port), "127.0.0.1", () =>
  console.log(`http://127.0.0.1:${values.port}/`)
);
