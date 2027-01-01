// Finds the paper that an entry of a bibliography means, at OpenAlex. Only its
// title or its DOI / arXiv ID is sent, never the text of the PDF.
import { titlesAgree } from "./citations.js";
import { decodeHtml } from "./local-citations.js";

const INITIALS = "\\p{Lu}\\p{Ll}?\\.(?:[ -]*\\p{Lu}\\p{Ll}?\\.)*";
const SURNAME = "[\\p{L}'’.-]+(?: [\\p{L}'’-]+){0,3}";
// Ravi, N., Hu, Y.-T., and Feichtenhofer, C. Title / Arora, R., Lee, Y.J.: Title
const INVERTED_AUTHORS = new RegExp(
  `^${SURNAME}, ${INITIALS}(?:(?:,? (?:and|&) |, )${SURNAME}, ${INITIALS})*(?:,? (?:and )?(?:et al\\.?|others\\.?))?`,
  "u"
);
const VENUE_START =
  "(?:In\\b|in:|ArXiv|arXiv|Advances|Proceedings|Proc\\b|Journal|Transactions|IEEE|ACM|CoRR|Springer|URL|https?:|(?:19|20)\\d{2}\\b)";

// Sentences of an entry. The period of an initial does not end one.
function sentences(text) {
  const ends = new RegExp(
    `(?<!(?:^|[\\s.-])\\p{Lu})\\.(?=\\s+[\\p{L}\\p{N}"“(\\[])|[?!](?=\\s+${VENUE_START})`,
    "gu"
  );
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(ends)) {
    const end = match.index + (match[0] === "." ? 0 : 1);
    parts.push(text.slice(last, end).trim());
    last = match.index + 1;
  }
  parts.push(text.slice(last).trim());
  return parts.filter(Boolean);
}

const YEAR = /^\(?(?:19|20)\d{2}[a-z]?\)?[.,:]?\s*/;
const tidy = (title) =>
  title
    .replace(/,\s*(?:19|20)\d{2}[a-z]?\.?$/, "")
    .replace(/[\s.,;:]+$/, "")
    .trim();

// The title inside an entry, or "" when it has none that can be told.
export function referenceTitle(text) {
  // A title in quotes starts with a capital; “in the wild” is a part of one.
  const quoted = /[“"„]([\p{Lu}\p{N}][^”"]{7,}?)[,.]?[”"]/u.exec(text)?.[1];
  if (quoted) return tidy(quoted);
  const inverted = INVERTED_AUTHORS.exec(text)?.[0];
  let rest = inverted && text.slice(inverted.length).replace(/^[\s:.,]+/, "");
  // "Danny Driess, F. Xia, Mehdi …" is not "Surname, Initial."
  if (/^[^,]+, [^,]+$/.test(inverted || "") && /^\p{Lu}[\p{L}'-]*,/u.test(rest))
    rest = null;
  const parts = sentences(rest ? rest.replace(YEAR, "") : text);
  if (rest) return tidy(parts[0] || "");
  const title = YEAR.test(parts[1] || "")
    ? parts[1].replace(YEAR, "") || parts[2]
    : parts[1];
  return title && !/^https?:/.test(title) ? tidy(title) : "";
}

export function referenceIds(text) {
  const arxiv = /(?:arxiv[:.\s]*|abs\/|pdf\/)(\d{4}\.\d{4,5})/i.exec(text)?.[1];
  const doi = /\b10\.\d{4,9}\/[^\s"<>]+/
    .exec(text)?.[0]
    .replace(/[.,;)]+$/, "");
  return { arxiv, doi: doi && !/^10\.48550\//i.test(doi) ? doi : undefined };
}

const normalized = (text) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const plain = (text) =>
  decodeHtml(String(text || "").replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();

// OpenAlex gives an abstract as the positions of every word.
export function abstractText(index) {
  const words = [];
  for (const [word, positions] of Object.entries(index || {}))
    for (const position of positions) words[position] = word;
  return plain(words.join(" ")).replace(/^abstract[:.]?\s+/i, "");
}

const webUrl = (value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

const NOT_PAPERS = ["peer-review", "paratext", "erratum", "retraction"];

// Works that are the paper of the entry: the same title, and a first author
// that the entry names. Preprint and published versions are separate works.
export function matchingWorks(works, title, text) {
  const entry = ` ${normalized(text).replace(/[^\p{L}]+/gu, " ")} `;
  return works.filter((work) => {
    if (NOT_PAPERS.includes(work.type)) return false;
    if (!titlesAgree(plain(work.display_name), [title])) return false;
    const author = work.authorships?.[0]?.author?.display_name;
    const family =
      author &&
      normalized(author)
        .match(/\p{L}+/gu)
        ?.at(-1);
    return !family || entry.includes(` ${family} `);
  });
}

// What the popup shows, from the versions of one paper: the most cited one,
// with the abstract and the PDF of another where it has none.
export function paperFromWorks(works, arxiv) {
  const sorted = [...works].sort(
    (a, b) => (b.cited_by_count || 0) - (a.cited_by_count || 0)
  );
  const [main] = sorted;
  if (!main) return null;
  const locations = sorted.flatMap((work) => [
    work.best_oa_location,
    work.primary_location,
    ...(work.locations || []),
  ]);
  const arxivId =
    arxiv ||
    locations
      .map(
        (l) =>
          /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i.exec(
            l?.landing_page_url
          )?.[1]
      )
      .find(Boolean);
  const pdf = arxivId
    ? `https://arxiv.org/pdf/${arxivId}`
    : locations.map((l) => l?.is_oa && webUrl(l.pdf_url)).find(Boolean);
  const source = main.primary_location?.source?.display_name;
  // Some records have only one of the authors.
  const authors = sorted
    .map((work) =>
      (work.authorships || [])
        .map((a) => plain(a.author?.display_name))
        .filter(Boolean)
    )
    .reduce((most, names) => (names.length > most.length ? names : most));
  return {
    title: plain(main.display_name),
    authors,
    venue: plain(source)
      .replace(/^arXiv \(.*\)$/, "arXiv")
      // "CVPR/Proceedings - CVPR/Proceedings"
      .replace(/\/Proceedings\b.*$/, ""),
    year: main.publication_year || null,
    abstract:
      sorted
        .map((work) => abstractText(work.abstract_inverted_index))
        .find(Boolean) || "",
    citedBy: main.cited_by_count ?? null,
    url:
      webUrl(main.doi) ||
      webUrl(main.primary_location?.landing_page_url) ||
      (arxivId ? `https://arxiv.org/abs/${arxivId}` : webUrl(main.id)),
    pdf: pdf || null,
  };
}

// The abstract on the page of arXiv, for papers whose publisher keeps it back.
export function arxivAbstract(html) {
  const meta = /<meta\s+name="citation_abstract"\s+content="([^"]*)"/i.exec(
    html
  );
  return plain(meta?.[1]);
}

const FIELDS =
  "id,doi,display_name,publication_year,type,authorships,primary_location,best_oa_location,locations,cited_by_count,abstract_inverted_index";

export function createReferenceLookup({
  fetcher = (...args) => fetch(...args),
} = {}) {
  const found = new Map();
  async function get(url, accept) {
    const response = await fetcher(url, {
      headers: { Accept: accept },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }
  async function request(path, parameters = {}) {
    const url = new URL("https://api.openalex.org/works" + path);
    url.searchParams.set("select", FIELDS);
    for (const [key, value] of Object.entries(parameters))
      url.searchParams.set(key, value);
    return (await get(url.href, "application/json"))?.json();
  }
  async function look(text) {
    const title = referenceTitle(text);
    const { arxiv, doi } = referenceIds(text);
    if (title) {
      const result = await request("", { search: title, "per-page": "10" });
      const works = matchingWorks(result?.results || [], title, text);
      if (works.length) return paperFromWorks(works, arxiv);
    }
    const id = doi || (arxiv && `10.48550/arxiv.${arxiv}`);
    const work = id && (await request("/doi:" + encodeURI(id)));
    return work ? paperFromWorks([work], arxiv) : null;
  }
  return {
    // The paper, or null when OpenAlex has none that surely is this entry.
    find(text) {
      if (!found.has(text))
        found.set(
          text,
          look(text).catch((error) => {
            found.delete(text); // the next press tries again
            throw error;
          })
        );
      return found.get(text);
    },
    // An abstract for a paper that OpenAlex gave none for, or "".
    async abstract(paper) {
      const id = /^https:\/\/arxiv\.org\/pdf\/(.+)$/.exec(paper.pdf || "")?.[1];
      if (!id) return "";
      const url = "https://arxiv.org/abs/" + id;
      if (!found.has(url))
        found.set(
          url,
          get(url, "text/html")
            .then(async (r) => (r ? arxivAbstract(await r.text()) : ""))
            .catch(() => {
              found.delete(url);
              return ""; // the rest of the popup is already useful
            })
        );
      return found.get(url);
    },
  };
}
