import test from "node:test";
import assert from "node:assert/strict";
import {
  abstractText,
  arxivAbstract,
  arxivWorks,
  createReferenceLookup,
  crossrefWorks,
  matchingWorks,
  paperFromWorks,
  referenceIds,
  referenceTitle,
} from "../src/citations/reference-lookup.js";
import { failureMessage } from "../src/viewer/reference-popup.js";

test("the title is found in the styles of the conferences", () => {
  for (const [entry, title] of [
    // CVPR, NeurIPS
    [
      "Qi Mao, Lan Chen, and Mike Z. Shou. Mag-edit: Localized image editing. In ACM MM, 2024.",
      "Mag-edit: Localized image editing",
    ],
    [
      "A. Abdelreheem, H.-Y. Lee, and P. Achlioptas. Scanents3d: Exploiting correspondences. In WACV, 2024.",
      "Scanents3d: Exploiting correspondences",
    ],
    [
      "Omer Bar-Tal, Amit Raj, et al. Lumiere: A space-time model. In SIGGRAPH, 2024.",
      "Lumiere: A space-time model",
    ],
    // ICML, ICLR
    [
      "Alain, G. and Bengio, Y. Understanding intermediate layers. In ICLR, 2017.",
      "Understanding intermediate layers",
    ],
    // ECCV
    [
      "Arora, R., Lee, Y.J.: Singan-gif: Learning from a single gif. In: CVPR (2021)",
      "Singan-gif: Learning from a single gif",
    ],
    // ACM
    [
      "Max Bain and Andrew Zisserman. 2021. Frozen in Time: A Joint Encoder. In ICCV.",
      "Frozen in Time: A Joint Encoder",
    ],
    // IEEE, SPIE
    [
      "Goodfellow, I. J. and Bengio, Y., “Generative adversarial nets,” in [NeurIPS], 27 (2014).",
      "Generative adversarial nets",
    ],
    // a question, a quotation and an initial in the wrong places
    [
      "Joao Carreira and Andrew Zisserman. Quo vadis, action recognition? a new model. In CVPR, 2017.",
      "Quo vadis, action recognition? a new model",
    ],
    [
      "H. Idrees and M. Shah. The thumos challenge for videos “in the wild”. CVIU, 2017.",
      "The thumos challenge for videos “in the wild”",
    ],
    [
      "Danny Driess, F. Xia, and Pete Florence. Palm-e: An embodied model. In ICML, 2023.",
      "Palm-e: An embodied model",
    ],
    ["Jinyu Yang and Feng Zheng. Track anything, 2023.", "Track anything"],
    ["Pexels. https://www.pexels.com/, 2024.", ""],
  ])
    assert.equal(referenceTitle(entry), title);
});

test("identifiers are read from an entry", () => {
  assert.deepEqual(referenceIds("arXiv preprint arXiv:2311.13384, 2023."), {
    arxiv: "2311.13384",
    doi: undefined,
  });
  assert.equal(
    referenceIds("ArXiv, abs/2301.11325, 2023.").arxiv,
    "2301.11325"
  );
  assert.equal(
    referenceIds("doi: 10.1145/3581783.3612503.").doi,
    "10.1145/3581783.3612503"
  );
});

const ENTRY =
  "Wenhao Chai and Jianfeng Gao. Stable video editing at scale. In ICCV, 2023.";
const work = (changes) => ({
  id: "https://openalex.org/W1",
  display_name: "Stable Video Editing at Scale",
  type: "article",
  publication_year: 2023,
  cited_by_count: 10,
  authorships: [{ author: { display_name: "Wenhao Chai" } }],
  ...changes,
});

const byAuthor = (display_name) => ({
  authorships: [{ author: { display_name } }],
});

test("only the paper of the entry is accepted", () => {
  const match = (changes, text = ENTRY) => {
    const { works, exact } = matchingWorks(
      [work(changes)],
      referenceTitle(text),
      text
    );
    return works.length ? (exact ? "exact" : "near") : "none";
  };
  assert.equal(match({}), "exact");
  assert.equal(match({ display_name: "Stable video editing" }), "none");
  assert.equal(match({ type: "peer-review" }), "none");
  // The first author must agree, not just any author of the entry.
  assert.equal(match(byAuthor("Ann Other")), "none");
  assert.equal(match(byAuthor("Jianfeng Gao")), "none");
  assert.equal(match({ authorships: [] }), "none");
  assert.equal(match(byAuthor("C. Wenhao")), "exact"); // a name turned around
  // A missing subtitle is a near match, and the popup says so.
  const subtitle = {
    display_name: "Stable Video Editing at Scale: Methods and Data",
  };
  assert.equal(match(subtitle), "near");
  // With the ID of the entry, a changed title is the same paper …
  const withId = ENTRY.replace("In ICCV", "arXiv:2308.09592");
  const renamed = {
    display_name: "StableEdit",
    doi: "https://doi.org/10.48550/arxiv.2308.09592",
  };
  assert.equal(match(renamed, withId), "near");
  assert.equal(match(renamed), "none");
  // … but not when the ID leads to the paper of somebody else.
  assert.equal(match({ ...renamed, ...byAuthor("Ann Other") }, withId), "none");
});

test("a paper whose title only begins like the entry is another paper", () => {
  // Real pairs: the later paper also names the author of the earlier one.
  for (const [entry, title, author] of [
    [
      "Nicolai Wojke, Alex Bewley, and Dietrich Paulus. Simple online and realtime tracking with a deep association metric. In ICIP, 2017.",
      "Simple online and realtime tracking",
      "Alex Bewley",
    ],
    [
      "Mostafa Dehghani, Josip Djolonga, and Xiaohua Zhai. Scaling vision transformers to 22 billion parameters. In ICML, 2023.",
      "Scaling Vision Transformers",
      "Xiaohua Zhai",
    ],
  ])
    for (const name of [author, entry.split(",")[0]])
      assert.deepEqual(
        matchingWorks(
          [work({ display_name: title, ...byAuthor(name) })],
          referenceTitle(entry),
          entry
        ).works,
        []
      );
});

const ATOM = (title, name = "Wenhao Chai") => `<feed>
  <title>arXiv Query</title>
  <entry>
    <id>http://arxiv.org/abs/2308.09592v2</id>
    <published>2023-08-18T00:00:00Z</published>
    <title>${title}</title>
    <summary>  We edit
  A &amp; B. </summary>
    <author><name>${name}</name></author>
  </entry>
</feed>`;
// Answers per host; a number is an HTTP status. Counts the requests.
function services(answers, retryAfter = "15270") {
  const asked = [];
  const lookup = createReferenceLookup({
    fetcher: async (href) => {
      const url = new URL(href);
      asked.push(url);
      const host = url.host.split(".").at(-2);
      const answer =
        answers[url.pathname.includes("/doi:") ? "byId" : host] ?? 404;
      return typeof answer === "number"
        ? new Response("", {
            status: answer,
            headers: { "retry-after": retryAfter },
          })
        : new Response(
            typeof answer === "string" ? answer : JSON.stringify(answer)
          );
    },
  });
  return { lookup, asked, hosts: () => asked.map((url) => url.host) };
}

const NOTHING = {
  openalex: { results: [] },
  arxiv: "<feed></feed>",
  crossref: { message: { items: [] } },
};
const CROSSREF = {
  message: {
    items: [
      {
        DOI: "10.1109/x",
        type: "proceedings-article",
        title: ["Stable video editing at scale"],
        author: [{ given: "Wenhao", family: "Chai" }],
        "container-title": ["2023 ICCV"],
        issued: { "date-parts": [[2023, 10]] },
        "is-referenced-by-count": 7,
      },
    ],
  },
};

test("a record found by its identifier is checked as well", async () => {
  const entry = "Wenhao Chai. Stable video editing. arXiv:2308.09592, 2023.";
  const doi = "https://doi.org/10.48550/arxiv.2308.09592";
  const find = (record) =>
    services({ ...NOTHING, byId: work({ doi, ...record }) }).lookup.find(entry);
  assert.equal((await find({ display_name: "StableEdit" })).exact, false);
  // The bibliography has the ID of another paper by mistake.
  assert.equal(
    await find({ display_name: "Other", ...byAuthor("Ann Other") }),
    null
  );
});

test("an entry with an identifier needs no search at all", async () => {
  const { lookup, asked } = services({
    byId: work({ doi: "https://doi.org/10.48550/arxiv.2308.09592" }),
  });
  const paper = await lookup.find(ENTRY.replace("In ICCV", "arXiv:2308.09592"));
  assert.equal(paper.citedBy, 10);
  assert.equal(asked.length, 1);
  assert.match(
    asked[0].href,
    /openalex\.org\/works\/doi:10\.48550\/arxiv\.2308\.09592\?/
  );
});

test("a paper at arXiv gets its citations from OpenAlex without a search there", async () => {
  const { lookup, asked } = services({
    arxiv: ATOM("Stable Video Editing\n  at Scale"),
    byId: work({
      doi: "https://doi.org/10.1109/x",
      primary_location: { source: { display_name: "ICCV" } },
    }),
  });
  assert.deepEqual(await lookup.find(ENTRY), {
    title: "Stable Video Editing at Scale",
    authors: ["Wenhao Chai"],
    venue: "ICCV",
    year: 2023,
    abstract: "We edit A & B.",
    citedBy: 10,
    pages: [
      { name: "arXiv", url: "https://arxiv.org/abs/2308.09592" },
      { name: "論文のページ", url: "https://doi.org/10.1109/x" },
    ],
    pdf: "https://arxiv.org/pdf/2308.09592",
    exact: true,
  });
  assert.equal(
    asked[0].searchParams.get("search_query"),
    'ti:"Stable video editing at scale"'
  );
  // The search is what OpenAlex limits; an identifier is free.
  assert.ok(asked.every((url) => !url.searchParams.has("search")));
});

test("what arXiv has is shown even when OpenAlex does not answer", async () => {
  const { lookup } = services({
    arxiv: ATOM("Stable Video Editing at Scale"),
    byId: 503,
  });
  const paper = await lookup.find(ENTRY);
  assert.equal(paper.venue, "arXiv");
  assert.equal(paper.citedBy, null);
});

test("when OpenAlex has no searches left, Crossref answers and OpenAlex rests", async () => {
  const { lookup, asked, hosts } = services({
    ...NOTHING,
    openalex: 429,
    crossref: CROSSREF,
  });
  const paper = await lookup.find(ENTRY);
  assert.deepEqual(paper.pages, [
    { name: "論文のページ", url: "https://doi.org/10.1109/x" },
  ]);
  assert.equal(paper.venue, "2023 ICCV");
  assert.equal(paper.citedBy, 7);
  assert.equal(paper.pdf, null);
  await lookup.find(ENTRY.replace("2023", "2024"));
  assert.deepEqual(hosts(), [
    "export.arxiv.org",
    "api.openalex.org", // the search, refused
    "api.crossref.org",
    "api.openalex.org", // by identifier
    "export.arxiv.org",
    "api.crossref.org",
    "api.openalex.org",
  ]);
  // Nothing but the title was sent to any of them.
  for (const url of asked)
    assert.doesNotMatch(decodeURIComponent(url.href), /Chai|ICCV/);
});

test("a failed service is not reported as a paper that does not exist", async () => {
  const find = (answers) =>
    services({ ...NOTHING, ...answers }).lookup.find(ENTRY);
  await assert.rejects(find({ arxiv: 503 }), /HTTP 503/);
  assert.equal(await find({}), null);
  assert.deepEqual(arxivWorks("<feed></feed>"), []);
  assert.equal(
    crossrefWorks([{ DOI: "10.1/a", title: ["A"], subtitle: ["B"] }])[0]
      .display_name,
    "A: B"
  );
});

test("a used-up budget is named with the time it returns", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2027, 0, 1, 16, 30) });
  const spent = services({ ...NOTHING, openalex: 429 });
  const error = await spent.lookup.find(ENTRY).catch((e) => e);
  const message = failureMessage(error);
  assert.match(message, /OpenAlex）の1日の無料枠を使い切った/);
  assert.match(message, /枠は20:44ごろに戻ります/); // 15270 seconds later
  assert.match(message, /Google Scholarで検索/);
  // After midnight it is tomorrow.
  const late = new Date(2027, 0, 1, 23, 0).getTime();
  assert.match(
    failureMessage({ spentUntil: late + 3 * 3600_000 }, late),
    /明日の02:00ごろ/
  );
  // OpenAlex is asked again once the time has come.
  const searches = () =>
    spent.asked.filter((url) => url.searchParams.has("search")).length;
  await spent.lookup.find(ENTRY).catch(() => {});
  assert.equal(searches(), 1);
  t.mock.timers.setTime(error.spentUntil + 1);
  await spent.lookup.find(ENTRY).catch(() => {});
  assert.equal(searches(), 2);
});

test("other failures do not blame the budget", async () => {
  const fail = (answers, retryAfter) =>
    services({ ...NOTHING, ...answers }, retryAfter)
      .lookup.find(ENTRY)
      .catch((error) => failureMessage(error));
  assert.match(await fail({ openalex: 429 }, "1"), /短い時間に続けて/);
  assert.match(await fail({ arxiv: 429 }), /短い時間に続けて/);
  assert.match(await fail({ crossref: 503 }), /接続できず/);
});

test("the versions of a paper fill each other's gaps", () => {
  const paper = paperFromWorks([
    work({
      cited_by_count: 3,
      abstract_inverted_index: { We: [0], edit: [1], videos: [2] },
      primary_location: {
        landing_page_url: "https://arxiv.org/abs/2308.09592",
        source: { display_name: "arXiv (Cornell University)" },
      },
      authorships: ["Wenhao Chai", "Jianfeng Gao"].map((display_name) => ({
        author: { display_name },
      })),
    }),
    work({
      cited_by_count: 200,
      doi: "https://doi.org/10.1109/x",
      primary_location: {
        source: { display_name: "CVPR/Proceedings - CVPR/Proceedings" },
      },
    }),
  ]);
  assert.deepEqual(paper, {
    title: "Stable Video Editing at Scale",
    authors: ["Wenhao Chai", "Jianfeng Gao"],
    venue: "CVPR",
    year: 2023,
    abstract: "We edit videos",
    citedBy: 200,
    pages: [
      { name: "arXiv", url: "https://arxiv.org/abs/2308.09592" },
      { name: "論文のページ", url: "https://doi.org/10.1109/x" },
    ],
    pdf: "https://arxiv.org/pdf/2308.09592",
  });
  assert.equal(paperFromWorks([]), null);
  const unsafe = work({
    best_oa_location: { is_oa: true, pdf_url: "javascript:alert(1)" },
  });
  assert.equal(paperFromWorks([unsafe]).pdf, null);
});

test("authors are named in one order", () => {
  const { authors } = paperFromWorks([
    work({
      authorships: ["Peng Wang", "Xia, Xin", "Meta, Inc., Labs"].map(
        (display_name) => ({ author: { display_name } })
      ),
    }),
  ]);
  assert.deepEqual(authors, ["Peng Wang", "Xin Xia", "Meta, Inc., Labs"]);
});

test("the page with the abstract comes before the publisher", () => {
  const pages = (...locations) =>
    paperFromWorks([work({ doi: "https://doi.org/10.1109/x", locations })])
      .pages;
  const cvf = {
    is_oa: true,
    pdf_url:
      "https://openaccess.thecvf.com/content/CVPR2024/papers/Hu_Animate_Anyone_CVPR_2024_paper.pdf",
  };
  const arxiv = { landing_page_url: "https://arxiv.org/abs/2311.17117" };
  const publisher = { name: "論文のページ", url: "https://doi.org/10.1109/x" };
  const proceedings = {
    name: "CVF",
    url: "https://openaccess.thecvf.com/content/CVPR2024/html/Hu_Animate_Anyone_CVPR_2024_paper.html",
  };
  assert.deepEqual(pages(cvf, arxiv), [
    { name: "arXiv", url: "https://arxiv.org/abs/2311.17117" },
    proceedings,
    publisher,
  ]);
  assert.deepEqual(pages(cvf), [proceedings, publisher]);
  assert.deepEqual(pages(), [publisher]);
  // Only an arXiv version: its DOI is the same page, not another one.
  assert.deepEqual(
    paperFromWorks([work({ doi: "https://doi.org/10.48550/arxiv.2311.17117" })])
      .pages,
    [{ name: "arXiv", url: "https://arxiv.org/abs/2311.17117" }]
  );
});

test("a wrong arXiv ID in the entry does not end up in the links", async () => {
  const { lookup } = services({
    ...NOTHING,
    byId: work({
      doi: "https://doi.org/10.48550/arxiv.2301.99999",
      display_name: "Other",
      ...byAuthor("Ann Other"),
    }),
    openalex: { results: [work({ doi: "https://doi.org/10.1109/x" })] },
  });
  const paper = await lookup.find(ENTRY.replace("In ICCV", "arXiv:2301.99999"));
  assert.equal(paper.title, "Stable Video Editing at Scale");
  assert.equal(paper.pdf, null);
  assert.deepEqual(
    paper.pages.map((page) => page.url),
    ["https://doi.org/10.1109/x"]
  );
});

test("abstracts are read from OpenAlex and arXiv", () => {
  assert.equal(abstractText({ Abstract: [0], a: [1, 3], b: [2] }), "a b a");
  assert.equal(abstractText(null), "");
  assert.equal(
    arxivAbstract(
      '<meta name="citation_abstract" content="We show A &amp; B." />'
    ),
    "We show A & B."
  );
  assert.equal(arxivAbstract("<html></html>"), "");
});

test("a paper is looked up once, and again only after a failure", async () => {
  const answers = { ...NOTHING, openalex: 500 };
  const { lookup, asked } = services(answers);
  await assert.rejects(lookup.find(ENTRY), /HTTP 500/);
  answers.openalex = { results: [work({})] };
  const paper = await lookup.find(ENTRY);
  assert.equal(paper.title, "Stable Video Editing at Scale");
  const count = asked.length;
  assert.equal(await lookup.find(ENTRY), paper);
  assert.equal(asked.length, count);
});
