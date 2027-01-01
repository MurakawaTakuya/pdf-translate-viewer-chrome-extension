// The popup of a citation in the text: the papers it cites, one at a time.
import { entryName } from "../pdf/citation-marks.js";
import { referenceTitle } from "../citations/reference-lookup.js";

const MARGIN = 8;
const SHOWN_AUTHORS = 5;

// The authors, or as the PDF prints them where the record has only one of them.
function authorsOf(entry, paper) {
  const { authors } = paper;
  const end = entry.text.indexOf(referenceTitle(entry.text));
  const printed = entry.text
    .slice(0, Math.max(0, end))
    .replace(/[\s.,:“"]+$/, "");
  if (authors.length < 2 && /,| and /.test(printed)) return printed;
  const names = authors.slice(0, SHOWN_AUTHORS).join(", ");
  const others = authors.length - SHOWN_AUTHORS;
  return others > 0 ? `${names} ほか${others}人` : names;
}

// Why there is nothing about the paper, and what the reader can do.
export function failureMessage(error, now = Date.now()) {
  const wait = (error.spentUntil || 0) - now;
  if (wait > 60_000) {
    const at = new Date(error.spentUntil);
    const time = at.toLocaleTimeString("ja-JP", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const day = at.getDate() === new Date(now).getDate() ? "" : "明日の";
    return (
      "論文検索サービス（OpenAlex）の1日の無料枠を使い切ったため、この文献は調べられませんでした。" +
      `枠は${day}${time}ごろに戻ります。それまでは「Google Scholarで検索」を使ってください。`
    );
  }
  if (error.spentUntil || error.status === 429)
    return "短い時間に続けて問い合わせたため、論文検索サービスに断られました。少し待ってから再試行してください。";
  return "論文検索サービスに接続できず、論文の情報を取得できませんでした。";
}

const labelOf = (entry) => {
  if (entry.label) return entry.label;
  const { name, year } = entryName(entry);
  return `${name} ${year}`.trim() || "?";
};

export function createReferencePopup({ document, window, lookup, goToEntry }) {
  const element = (tag, className = "", text = "") => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  const button = (className, text, label, run) => {
    const el = element("button", className, text);
    el.type = "button";
    if (label) {
      el.title = label;
      el.setAttribute("aria-label", label);
    }
    el.onclick = run;
    return el;
  };
  const link = (className, text, url) => {
    const el = element("a", className, text);
    el.href = url;
    el.target = "_blank";
    el.rel = "noopener noreferrer";
    return el;
  };

  let popup = null,
    opener = null,
    group = null,
    index = 0;

  function close({ focus = false } = {}) {
    if (!popup) return;
    popup.remove();
    popup = group = null;
    if (focus) opener?.focus?.({ preventScroll: true });
    opener = null;
  }

  // Below the citation, or above it where there is more room. Above, its lower
  // edge is fixed, so that it does not cover the citation when it grows.
  function place(rect, top) {
    const { clientWidth, clientHeight } = document.documentElement;
    const width = Math.min(570, clientWidth - 2 * MARGIN);
    popup.style.width = width + "px";
    popup.style.left =
      window.scrollX +
      Math.max(MARGIN, Math.min(rect.left - 24, clientWidth - width - MARGIN)) +
      "px";
    const below = clientHeight - rect.bottom,
      above = rect.top - top;
    if (below >= 320 || below >= above)
      popup.style.top = window.scrollY + rect.bottom + 6 + "px";
    else
      popup.style.bottom =
        clientHeight - (window.scrollY + rect.top) + 6 + "px";
  }

  function header() {
    const head = element("header");
    const numbers = element("div", "reference-numbers");
    group.entries.forEach((entry, i) => {
      const chip = button("reference-number", labelOf(entry), "", () =>
        show(i)
      );
      chip.setAttribute("aria-pressed", String(i === index));
      numbers.append(chip);
    });
    head.append(numbers);
    const controls = element("div", "reference-controls");
    if (group.entries.length > 1) {
      const count = group.entries.length;
      const previous = button("", "‹", "前の論文", () => show(index - 1));
      const next = button("", "›", "次の論文", () => show(index + 1));
      previous.disabled = index === 0;
      next.disabled = index === count - 1;
      controls.append(
        element("span", "reference-count", `${index + 1} / ${count}`),
        previous,
        next
      );
    }
    controls.append(button("", "×", "閉じる", () => close({ focus: true })));
    head.append(controls);
    return head;
  }

  function footer(entry, paper) {
    const foot = element("footer");
    const [page] = paper?.pages || [];
    if (page)
      foot.append(link("reference-button primary", page.name, page.url));
    if (paper?.pdf) {
      const host = new URL(paper.pdf).hostname.replace(/^www\./, "");
      const pdf = link(
        "reference-button reference-pdf",
        `[PDF] ${host}`,
        paper.pdf
      );
      pdf.title = paper.pdf;
      foot.append(pdf);
    }
    foot.append(
      button("reference-button", "参考文献を見る", "", () => {
        close();
        goToEntry(entry);
      })
    );
    const title = paper?.title || referenceTitle(entry.text);
    if (title) {
      const scholar = new URL("https://scholar.google.com/scholar");
      scholar.searchParams.set("q", title);
      foot.append(
        link("reference-button", "Google Scholarで検索", scholar.href)
      );
    }
    return foot;
  }

  function abstractOf(text) {
    const box = element("div", "reference-abstract");
    const paragraph = element("p", "", text);
    const more = button("reference-more", "さらに表示", "", () => {
      const open = box.classList.toggle("open");
      more.textContent = open ? "閉じる" : "さらに表示";
    });
    box.append(paragraph, more);
    // The button is only for an abstract that does not fit.
    const fits = () =>
      (more.hidden = paragraph.scrollHeight <= paragraph.clientHeight + 1);
    return { box, fits };
  }

  function paperBody(entry, paper) {
    const body = element("div", "reference-body");
    const [page, published] = paper.pages;
    body.append(
      page
        ? link("reference-title", paper.title, page.url)
        : element("div", "reference-title", paper.title)
    );
    const venue = [paper.venue, paper.year].filter(Boolean).join(", ");
    const meta = element("p", "reference-meta");
    for (const part of [
      authorsOf(entry, paper),
      // The published version, when the title leads to the one at arXiv.
      venue && published ? link("", venue, published.url) : venue,
      paper.citedBy !== null
        ? `被引用数 ${paper.citedBy.toLocaleString("ja-JP")}`
        : "",
    ].filter(Boolean))
      meta.append(...(meta.childNodes.length ? [" ・ ", part] : [part]));
    body.append(meta);
    // The reader can tell whether a title that differs is the same paper.
    if (!paper.exact)
      body.append(
        element(
          "p",
          "reference-note",
          `PDFの文献とは題名が少し違います。PDFの記載: ${entry.text}`
        )
      );
    return body;
  }

  function textBody(entry, message, retry) {
    const body = element("div", "reference-body");
    // The entry as the PDF prints it, until or instead of what is found.
    body.append(element("p", "reference-text", entry.text));
    const note = element("p", "reference-note", message);
    note.setAttribute("role", "status");
    if (retry) note.append(button("reference-retry", "再試行", "", retry));
    body.append(note);
    return body;
  }

  async function show(next) {
    if (!popup || next < 0 || next >= group.entries.length) return;
    index = next;
    const shown = popup,
      entry = group.entries[index];
    const current = () => popup === shown && group?.entries[index] === entry;
    const hadFocus = popup.contains(document.activeElement);
    const fill = (body, paper) => {
      popup.replaceChildren(header(), body, footer(entry, paper));
      if (hadFocus) popup.focus({ preventScroll: true });
    };
    fill(textBody(entry, "論文を探しています…"));
    let paper;
    try {
      paper = await lookup.find(entry.text);
    } catch (error) {
      // Chrome lists console.error among the errors of the extension. A refusal
      // by a service is explained in the popup and is no error of this code.
      const refused = error.spentUntil || error.status;
      console[refused ? "info" : "error"](
        "論文の情報を取得できませんでした",
        error
      );
      // Trying again is useless until the budget is back.
      const spent = error.spentUntil - Date.now() > 60_000;
      if (current())
        fill(
          textBody(
            entry,
            failureMessage(error),
            spent ? null : () => show(index)
          )
        );
      return;
    }
    if (!current()) return;
    if (!paper) {
      fill(textBody(entry, "この文献の情報は見つかりませんでした。"));
      return;
    }
    const body = paperBody(entry, paper);
    fill(body, paper);
    const abstract = paper.abstract || (await lookup.abstract(paper));
    if (!abstract || !current()) return;
    const { box, fits } = abstractOf(abstract);
    body.append(box);
    fits();
  }

  return {
    get isOpen() {
      return !!popup;
    },
    contains: (node) => !!popup?.contains(node),
    close,
    // rect: where the citation is on the screen; top: the lower edge of the toolbar.
    open(nextGroup, nextIndex, { rect, top = 0, from = null }) {
      close();
      group = nextGroup;
      opener = from;
      popup = element("section", "reference-popup");
      popup.tabIndex = -1;
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", "引用文献");
      popup.onkeydown = (event) => {
        if (event.key === "Escape") close({ focus: true });
        else if (event.key === "ArrowLeft") show(index - 1);
        else if (event.key === "ArrowRight") show(index + 1);
        else return;
        event.preventDefault();
        event.stopPropagation();
      };
      document.body.append(popup);
      place(rect, top);
      popup.focus({ preventScroll: true });
      return show(nextIndex);
    },
  };
}
