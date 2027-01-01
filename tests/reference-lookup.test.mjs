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
function services(answers) {
  const asked = [];
  const lookup = createReferenceLookup({
    fetcher: async (href) => {
      const url = new URL(href);
      asked.push(url);
      const host = url.host.split(".").at(-2);
      const answer =
        answers[url.pathname.includes("/doi:") ? "byId" : host] ?? 404;
      return typeof answer === "number"
        ? new Response("", { status: answer })
        : new Response(
            typeof answer === "string" ? answer : JSON.stringify(answer)
          );
    },
  });
  return { lookup, asked, hosts: () => asked.map((url) => url.host) };
}

test("a record found by its identifier is checked as well", async () => {
  const entry = "Wenhao Chai. Stable video editing. arXiv:2308.09592, 2023.";
  const find = (record) =>
    services({ openalex: { results: [] }, byId: record }).lookup.find(entry);
  const doi = "https://doi.org/10.48550/arxiv.2308.09592";
  assert.equal(
    (await find(work({ doi, display_name: "StableEdit" }))).exact,
    false
  );
  // The bibliography has the ID of another paper by mistake.
  const other = { display_name: "Other", ...byAuthor("Ann Other") };
  const { lookup } = services({
    openalex: { results: [] },
    byId: work({ doi, ...other }),
    arxiv: ATOM("Other", "Ann Other"),
    crossref: { message: { items: [] } },
  });
  assert.equal(await lookup.find(entry), null);
});

test("when OpenAlex has no searches left, arXiv answers and OpenAlex rests", async () => {
  const { lookup, asked, hosts } = services({
    openalex: 429,
    arxiv: ATOM("Stable Video Editing\n  at Scale"),
  });
  assert.deepEqual(await lookup.find(ENTRY), {
    title: "Stable Video Editing at Scale",
    authors: ["Wenhao Chai"],
    venue: "arXiv",
    year: 2023,
    abstract: "We edit A & B.",
    citedBy: null,
    url: "https://doi.org/10.48550/arxiv.2308.09592",
    pdf: "https://arxiv.org/pdf/2308.09592",
    exact: true,
  });
  assert.equal(
    asked[1].searchParams.get("search_query"),
    'ti:"Stable video editing at scale"'
  );
  await lookup.find(ENTRY.replace("2023", "2024"));
  assert.deepEqual(hosts(), [
    "api.openalex.org",
    "export.arxiv.org",
    "export.arxiv.org",
  ]);
});

test("a paper that is not on arXiv is found at Crossref", async () => {
  const { lookup, asked } = services({
    openalex: 429,
    arxiv: "<feed></feed>",
    crossref: {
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
    },
  });
  const paper = await lookup.find(ENTRY);
  assert.equal(paper.url, "https://doi.org/10.1109/x");
  assert.equal(paper.venue, "2023 ICCV");
  assert.equal(paper.citedBy, 7);
  assert.equal(paper.pdf, null);
  // Nothing but the title was sent to any of them.
  for (const url of asked)
    assert.doesNotMatch(decodeURIComponent(url.href), /Chai|ICCV/);
});

test("a failed service is not reported as a paper that does not exist", async () => {
  const none = { message: { items: [] } };
  const find = (answers) => services(answers).lookup.find(ENTRY);
  await assert.rejects(
    find({ openalex: 429, arxiv: 503, crossref: none }),
    /HTTP 503/
  );
  assert.equal(
    await find({ openalex: 429, arxiv: "<feed></feed>", crossref: none }),
    null
  );
  assert.deepEqual(arxivWorks("<feed></feed>"), []);
  assert.equal(
    crossrefWorks([{ DOI: "10.1/a", title: ["A"], subtitle: ["B"] }])[0]
      .display_name,
    "A: B"
  );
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
    url: "https://doi.org/10.1109/x",
    pdf: "https://arxiv.org/pdf/2308.09592",
  });
  assert.equal(paperFromWorks([]), null);
  const unsafe = work({
    best_oa_location: { is_oa: true, pdf_url: "javascript:alert(1)" },
  });
  assert.equal(paperFromWorks([unsafe]).pdf, null);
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

test("a lookup sends only the title, once, and can be repeated after a failure", async () => {
  const urls = [];
  let status = 500;
  const lookup = createReferenceLookup({
    fetcher: async (url, options) => {
      assert.equal(options.credentials, "omit");
      urls.push(new URL(url));
      return new Response(JSON.stringify({ results: [work({})] }), { status });
    },
  });
  await assert.rejects(lookup.find(ENTRY), /HTTP 500/);
  urls.length = 0;
  status = 200;
  const paper = await lookup.find(ENTRY);
  assert.equal(paper.title, "Stable Video Editing at Scale");
  assert.equal(await lookup.find(ENTRY), paper);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].host, "api.openalex.org");
  assert.equal(
    urls[0].searchParams.get("search"),
    "Stable video editing at scale"
  );
  // Nothing else of the PDF: not the authors, not the venue.
  assert.doesNotMatch(decodeURIComponent(urls[0].href), /Chai|ICCV/);
});

test("an entry with an identifier is asked for by it, in every service", async () => {
  const { lookup, asked } = services({
    openalex: { results: [] },
    arxiv: "<feed></feed>",
    crossref: { message: { items: [] } },
  });
  const entry = "A. Nobody. An unknown paper about it. arXiv:2301.00001, 2023.";
  assert.equal(await lookup.find(entry), null);
  assert.match(asked[1].href, /\/works\/doi:10\.48550\/arxiv\.2301\.00001\?/);
  assert.equal(asked[2].searchParams.get("id_list"), "2301.00001");
  assert.equal(asked[3].host, "api.crossref.org");
});
