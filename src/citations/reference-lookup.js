// Finds the paper that an entry of a bibliography means. OpenAlex has the most
// about it, but allows a network only some 100 searches a day; asking it for an
// identifier is free. So arXiv is searched for the title first, and OpenAlex
// asked for what was found. Only the title or the DOI / arXiv ID of the entry
// is sent, never the text of the PDF.
import { firstAuthor } from "../pdf/citation-marks.js";
import { decodeHtml, venueIdentifier, venueLabel } from "./local-citations.js";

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

const letters = (text) => normalized(text).replace(/[^\p{L}\p{N}]+/gu, "");
const names = (text) => normalized(text).match(/\p{L}{2,}/gu) || [];
const locationsOf = (work) =>
  [
    work.best_oa_location,
    work.primary_location,
    ...(work.locations || []),
  ].filter(Boolean);
// https://arxiv.org/abs/2308.09592 or https://doi.org/10.48550/arxiv.2308.09592
const ARXIV_URL = /arxiv(?:\.org\/(?:abs|pdf)\/|\.)(\d{4}\.\d{4,5})/i;
const arxivOf = (work) =>
  [work.doi, ...locationsOf(work).map((l) => l.landing_page_url)]
    .map((url) => ARXIV_URL.exec(url)?.[1])
    .find(Boolean);

// How far a record is the paper of an entry: "same", "subtitle" when one of
// the titles only lacks the subtitle of the other, or null. A longer title
// alone is another paper: "Simple online and realtime tracking" and "… with a
// deep association metric" even share an author.
export function sameness(work, title, text) {
  const ids = referenceIds(text);
  const sameId =
    (ids.arxiv && ids.arxiv === arxivOf(work)) ||
    (ids.doi && work.doi?.toLowerCase().endsWith("/" + ids.doi.toLowerCase()));
  // Databases turn some names around, so any part of the name may agree.
  const printed = names(firstAuthor(text));
  const sameAuthor = names(
    plain(work.authorships?.[0]?.author?.display_name)
  ).some((name) => printed.includes(name));
  if (!sameId && !sameAuthor) return null;
  const found = plain(work.display_name);
  if (title && letters(found) === letters(title)) return "same";
  // arXiv papers change their titles; with the ID and the author it is the same.
  if (sameId && sameAuthor) return "subtitle";
  const [short, long] =
    found.length < title.length ? [found, title] : [title, found];
  const main = long.split(/\s*[:–—(]|\s-\s|\.\s/)[0];
  return letters(short).length >= 15 && letters(main) === letters(short)
    ? "subtitle"
    : null;
}

// The works that are the paper of the entry. Its preprint and its published
// version are separate works. Near matches count only when there is no other.
export function matchingWorks(works, title, text) {
  const papers = works.filter((work) => !NOT_PAPERS.includes(work.type));
  for (const wanted of ["same", "subtitle"]) {
    const found = papers.filter((w) => sameness(w, title, text) === wanted);
    if (found.length) return { works: found, exact: wanted === "same" };
  }
  return { works: [], exact: false };
}

// The pages with the abstract, as [{ name, url }], the best one first: arXiv,
// which also has the versions and the code, the proceedings, which are open to
// everyone, and the publisher, where only the abstract may be.
function paperPages(works, locations, arxivId) {
  const pages = [];
  if (arxivId)
    pages.push({ name: "arXiv", url: `https://arxiv.org/abs/${arxivId}` });
  const venue = locations
    .flatMap((l) => [l.landing_page_url, l.pdf_url])
    .map((url) => url && venueIdentifier(url))
    .find((found) => found?.page);
  if (venue)
    pages.push({
      name: venueLabel(venue.site).replace(/公式$/, ""),
      url: venue.page,
    });
  const publisher =
    works
      .map((work) => webUrl(work.doi))
      .find((url) => url && !/\/10\.48550\/arxiv/i.test(url)) ||
    (!pages.length &&
      (webUrl(works[0].primary_location?.landing_page_url) ||
        webUrl(works[0].id)));
  if (publisher) pages.push({ name: "論文のページ", url: publisher });
  return pages;
}

// What the popup shows, from the versions of one paper: the most cited one,
// with the abstract and the PDF of another where it has none.
export function paperFromWorks(works, arxiv) {
  const sorted = [...works].sort(
    (a, b) => (b.cited_by_count || 0) - (a.cited_by_count || 0)
  );
  const [main] = sorted;
  if (!main) return null;
  const locations = sorted.flatMap(locationsOf);
  const arxivId = arxiv || sorted.map(arxivOf).find(Boolean);
  const pdf = arxivId
    ? `https://arxiv.org/pdf/${arxivId}`
    : locations.map((l) => l.is_oa && webUrl(l.pdf_url)).find(Boolean);
  const source = main.primary_location?.source?.display_name;
  // Some records have only one of the authors.
  const authors = sorted
    .map((work) =>
      (work.authorships || [])
        // A few records have "Xia, Xin" for Xin Xia.
        .map((a) =>
          plain(a.author?.display_name).replace(/^([^,]+), ([^,]+)$/, "$2 $1")
        )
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
        .map(
          (work) => work.abstract || abstractText(work.abstract_inverted_index)
        )
        .find(Boolean) || "",
    citedBy: main.cited_by_count ?? null,
    pages: paperPages(sorted, locations, arxivId),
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

// The answers of arXiv and Crossref in the form of OpenAlex's works, so that
// one check and one view serve all three.
export function arxivWorks(atom) {
  return [...atom.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(
    ([, entry]) => {
      const text = (tag) =>
        plain(
          new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(entry)?.[1]
        );
      const id = /arxiv\.org\/abs\/(.+?)(?:v\d+)?$/.exec(text("id"))?.[1];
      if (!id) return [];
      return [
        {
          type: "preprint",
          display_name: text("title"),
          doi: `https://doi.org/10.48550/arxiv.${id}`,
          publication_year: Number(text("published").slice(0, 4)) || null,
          authorships: [...entry.matchAll(/<name>([^<]*)<\/name>/g)].map(
            ([, name]) => ({ author: { display_name: plain(name) } })
          ),
          primary_location: {
            landing_page_url: `https://arxiv.org/abs/${id}`,
            source: { display_name: "arXiv" },
          },
          abstract: text("summary"),
        },
      ];
    }
  );
}

export function crossrefWorks(items) {
  return items.map((item) => ({
    type: item.type,
    display_name: [item.title?.[0], item.subtitle?.[0]]
      .filter(Boolean)
      .join(": "),
    doi: `https://doi.org/${item.DOI}`,
    publication_year: item.issued?.["date-parts"]?.[0]?.[0] || null,
    authorships: (item.author || []).map(({ given, family, name }) => ({
      author: {
        display_name: [given, family].filter(Boolean).join(" ") || name,
      },
    })),
    primary_location: {
      source: { display_name: plain(item["container-title"]?.[0]) },
    },
    cited_by_count: item["is-referenced-by-count"],
    abstract: plain(item.abstract).replace(/^abstract[:.]?\s+/i, ""),
  }));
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
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.retryAfter = Number(response.headers.get("retry-after")) || 0;
      throw error;
    }
    return response;
  }
  const address = (base, parameters) => {
    const url = new URL(base);
    for (const [key, value] of Object.entries(parameters))
      url.searchParams.set(key, value);
    return url.href;
  };
  async function openAlex(path, parameters = {}) {
    const url = address("https://api.openalex.org/works" + path, {
      select: FIELDS,
      ...parameters,
    });
    return (await get(url, "application/json"))?.json();
  }
  const openAlexById = async (doi) => {
    const work = await openAlex("/doi:" + encodeURI(doi));
    return work ? [work] : [];
  };
  async function arxivSearch(title) {
    const words = title.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const url = address("https://export.arxiv.org/api/query", {
      search_query: `ti:"${words}"`,
      max_results: "5",
    });
    const response = await get(url, "application/atom+xml");
    return response ? arxivWorks(await response.text()) : [];
  }
  async function crossrefSearch(title) {
    const url = address("https://api.crossref.org/works", {
      "query.bibliographic": title,
      rows: "5",
      select:
        "DOI,title,subtitle,type,author,container-title,issued,is-referenced-by-count,abstract",
    });
    const response = await get(url, "application/json");
    return response ? crossrefWorks((await response.json()).message.items) : [];
  }
  // OpenAlex says when searches are possible again: within seconds after too
  // many at once, within hours when the budget of the day is used up.
  let spentUntil = 0;
  async function openAlexSearch(title) {
    if (Date.now() < spentUntil) return [];
    try {
      const parameters = { search: title, "per-page": "10" };
      return (await openAlex("", parameters))?.results || [];
    } catch (error) {
      if (error.status !== 429) throw error;
      spentUntil = Date.now() + (error.retryAfter || 3600) * 1000;
      return []; // Crossref is asked instead
    }
  }

  async function look(text) {
    const title = referenceTitle(text);
    const { arxiv, doi } = referenceIds(text);
    let failure = null;
    // Every record goes through the same check, also one found by its
    // identifier: a bibliography can have a wrong one.
    const matches = async (search) => {
      try {
        return matchingWorks(await search(), title, text);
      } catch (error) {
        failure = error;
        return { works: [] };
      }
    };
    const id = doi || (arxiv && `10.48550/arxiv.${arxiv}`);
    if (id) {
      const { works, exact } = await matches(() => openAlexById(id));
      if (works.length) return { ...paperFromWorks(works, arxiv), exact };
    }
    for (const search of title
      ? [arxivSearch, openAlexSearch, crossrefSearch]
      : []) {
      const { works, exact } = await matches(() => search(title));
      if (!works.length) continue;
      // What the others leave out, such as the citations of a paper at arXiv.
      const more =
        search === openAlexSearch
          ? { works: [] }
          : await matches(() =>
              openAlexById(works[0].doi.replace("https://doi.org/", ""))
            );
      // The arXiv ID of the entry did not lead to this paper: leave it out.
      return { ...paperFromWorks([...more.works, ...works]), exact };
    }
    // A service that failed might have had it; that is not "not found".
    if (failure) throw failure;
    // Nor is a paper that OpenAlex could not be searched for.
    if (title && Date.now() < spentUntil) {
      const error = new Error("The searches of OpenAlex are used up");
      error.spentUntil = spentUntil;
      throw error;
    }
    return null;
  }
  return {
    // The paper, or null when no source has one that surely is this entry.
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
