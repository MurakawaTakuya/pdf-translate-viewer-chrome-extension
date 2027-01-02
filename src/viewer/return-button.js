// After a jump inside the PDF: a button that leads back to the place the
// reader came from. A place is the point of a page in the middle of the window,
// so that it stays right when the zoom or the view changes in between.
export function createReturnButton({ document, window, rows, boxOf }) {
  let bar = null,
    place = null;

  const middle = () => document.documentElement.clientHeight / 2;
  // How far the place is from the middle of the window now.
  function distance() {
    const rect = boxOf(place.row).getBoundingClientRect();
    return rect.top + rect.height * place.part - middle();
  }

  function hide() {
    bar?.remove();
    bar = place = null;
  }

  function goBack() {
    const { scrollX } = place;
    window.scrollTo(scrollX, window.scrollY + distance());
    hide();
  }

  return {
    hide,
    // Call before the jump; show() after it.
    remember() {
      const y = middle();
      let best = null;
      for (const row of rows()) {
        const rect = boxOf(row).getBoundingClientRect();
        if (!rect.height) continue;
        const away = Math.max(rect.top - y, y - rect.bottom, 0);
        if (!best || away < best.away)
          best = { row, away, part: (y - rect.top) / rect.height };
      }
      const next = best && { ...best, scrollX: window.scrollX };
      hide();
      place = next;
    },
    show(name = "引用の位置") {
      if (!place || Math.abs(distance()) < middle()) return hide();
      bar = document.createElement("div");
      bar.className = "return-bar";
      const back = document.createElement("button");
      back.type = "button";
      back.className = "icon-back";
      back.textContent = `${name}に戻る（${place.row.index}ページ）`;
      back.onclick = goBack;
      const close = document.createElement("button");
      close.type = "button";
      close.className = "icon-close";
      close.title = "このボタンを閉じる";
      close.setAttribute("aria-label", close.title);
      close.onclick = hide;
      bar.append(back, close);
      document.body.append(bar);
    },
    // The reader scrolled back without the button: it has nothing left to do.
    scrolled() {
      if (bar && Math.abs(distance()) < middle()) hide();
    },
  };
}
