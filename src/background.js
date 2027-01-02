const VIEWER = chrome.runtime.getURL("viewer.html");
const toViewer = (url) => `${VIEWER}?file=${encodeURIComponent(url)}`;
const mimeHandler = chrome.mimeHandler?.getStreamInfo
  ? chrome.mimeHandler
  : null;
// Safariは拡張ページへのリダイレクト規則（declarativeNetRequest）が動かないため、
// 移動の開始時にタブの行き先を差し替える（file:// と同じ方式）。
const SAFARI = VIEWER.startsWith("safari-web-extension:");

// Web上のPDF（http/https）は、読み込みの段階で行き先をビューアに差し替える。
// ページを開いてから移動し直す方式だと、PDFのページが履歴に残って「戻る」でループしてしまうため。
const PDF_URL_PATTERNS = [
  String.raw`^https?://[^?#]*\.pdf(\?.*)?$`, // 末尾が .pdf
  String.raw`^https?://([^/?#]+\.)?arxiv\.org/pdf/.*$`,
  String.raw`^https?://([^/?#]+\.)?openreview\.net/pdf.*$`,
];
const PDF_URL = new RegExp(PDF_URL_PATTERNS.join("|"), "i");
// ネットワークの規則と同じく、#以降（#page=3 など）は判定に含めない
const isWebPdf = (url) => PDF_URL.test(url.split("#")[0]);
const BYPASS_RULE_ID = 1000; // 「通常のビューアで開く」ときに、そのPDFだけ差し替えを止める規則

// ---------- 自動切り替えの ON / OFF ----------
const isAutoOpen = async () =>
  (await chrome.storage.local.get({ autoOpen: true })).autoOpen;

// 連続で呼ばれても重ならないよう、1回ずつ順番に実行する（同時に走ると「同じIDの規則がある」で失敗する）
let applying = Promise.resolve();
function applyAutoOpen() {
  applying = applying.then(applyAutoOpenNow, applyAutoOpenNow);
  return applying;
}

async function applyAutoOpenNow() {
  const auto = await isAutoOpen();
  if (!SAFARI) await applyRedirectRules(auto);
  // OFF のときはアイコンに「OFF」と出す
  await chrome.action.setBadgeText({ text: auto ? "" : "OFF" });
  await chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
  await chrome.action.setTitle({
    title: `PDF翻訳ビューア（自動で開く: ${auto ? "ON" : "OFF"}）`,
  });
}

async function applyRedirectRules(auto) {
  const rules =
    !auto || mimeHandler
      ? []
      : PDF_URL_PATTERNS.map((regexFilter, i) => ({
          id: i + 1,
          priority: 1,
          // \0 = 一致したURL全体。ビューアは file= 以降をそのままPDFのURLとして読む
          action: {
            type: "redirect",
            redirect: { regexSubstitution: `${VIEWER}?file=\\0` },
          },
          condition: {
            regexFilter,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ["main_frame"],
          },
        }));
  // 規則はディスクに保存する（Chromeを再起動しても消えない）。保存に失敗する環境では、
  // ブラウザを閉じると消える「セッションの規則」で代わりにする。自分が使うIDは毎回消してから入れ直す
  const ids = PDF_URL_PATTERNS.map((_, i) => i + 1);
  // Service Workerは起きるたびにここを通る。規則がすでに望みどおりなら、書き直さない
  if (await rulesInPlace(ids, rules)) {
    if (mimeHandler)
      await mimeHandler.setMimeHandlerOptions("application/pdf", {
        enabled: auto,
      });
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: ids,
      addRules: rules,
    });
  } catch (e) {
    console.warn(
      "規則を保存できなかったので、セッションの規則で代わりにします",
      e
    );
    await chrome.declarativeNetRequest
      .updateDynamicRules({ removeRuleIds: ids })
      .catch(() => {});
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: rules });
  }
  // Remove persisted redirects before enabling Chrome's original-URL handler.
  if (mimeHandler)
    await mimeHandler.setMimeHandlerOptions("application/pdf", {
      enabled: auto,
    });
}
// 保存済みの規則が rules と同じで、セッションの規則が残っていなければ true
async function rulesInPlace(ids, rules) {
  const key = (r) =>
    JSON.stringify([
      r.id,
      r.priority,
      r.action?.redirect?.regexSubstitution,
      r.condition?.regexFilter,
      r.condition?.resourceTypes,
    ]);
  const dnr = chrome.declarativeNetRequest;
  const [dynamic, session] = await Promise.all([
    dnr.getDynamicRules({ ruleIds: ids }),
    dnr.getSessionRules({ ruleIds: ids }),
  ]);
  return (
    session.length === 0 &&
    dynamic.map(key).sort().join() === rules.map(key).sort().join()
  );
}
const setUp = () =>
  applyAutoOpen().catch((e) =>
    console.error("PDFの自動切り替えを設定できませんでした", e)
  );
setUp();
// Chromeの起動時・拡張の更新時にも、拡張を起こして登録し直す
chrome.runtime.onStartup.addListener(setUp);
chrome.runtime.onInstalled.addListener(setUp);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "autoOpen" in changes) applyAutoOpen();
});

// 「通常のビューアで開く」で選んだPDFは、1回だけ差し替えずに通す
async function consumeBypass(url) {
  const { bypass } = await chrome.storage.session.get({ bypass: "" });
  if (!bypass || bypass.split("#")[0] !== url.split("#")[0]) return false;
  await chrome.storage.session.remove("bypass");
  return true;
}
async function redirectNavigation(details) {
  if (details.frameId !== 0 || !(await isAutoOpen())) return;
  if (await consumeBypass(details.url)) return;
  chrome.tabs.update(details.tabId, { url: toViewer(details.url) });
}

// PC内のPDF（file://）は上の仕組みが使えないので、開こうとした時点でビューアに切り替える
chrome.webNavigation.onBeforeNavigate.addListener(
  (details) => {
    if (mimeHandler) return; // Chrome supplies file:// streams as well.
    return redirectNavigation(details);
  },
  { url: [{ schemes: ["file"], pathSuffix: ".pdf" }] }
);
// Safariでは、Web上のPDFも同じ方式で切り替える
if (SAFARI)
  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (/^https?:/i.test(details.url) && isWebPdf(details.url))
      return redirectNavigation(details);
  });

// ---------- ポップアップ・ビューアからの依頼 ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === "openInViewer") {
    openInViewer(msg.tabId, msg.url).then(
      () => reply({ ok: true }),
      (e) => reply({ ok: false, error: e.message })
    );
    return true;
  }
  if (msg.type === "openOriginal") {
    let accepted = false;
    openOriginal(
      msg.tabId,
      msg.url,
      msg.reload === true,
      msg.handoff === true,
      (result) => {
        accepted = true;
        // Reply before tabs.update/reload can destroy the sender's MIME frame.
        // This acknowledges a prepared switch, not successful completion.
        reply({ ok: true, accepted: true, ...result });
      }
    ).then(
      (result) => {
        if (!accepted) reply({ ok: true, ...result });
      },
      (error) => {
        console.error("PDFビューアへの切り替えに失敗しました", error);
        if (!accepted) reply({ ok: false, error: error.message });
        else
          chrome.tabs
            .sendMessage?.(msg.tabId, {
              type: "viewerSwitchFailed",
              error: error.message,
            })
            .catch(() => {});
      }
    );
    return true;
  }
});

// tabs.update resolves when the request is accepted, before a fragment-only
// navigation necessarily commits. Reloading at that point can use the old URL.
// Register before updating so even a fast fragment commit cannot be missed.
function waitForPdfAddress(tabId, url) {
  let finish;
  const listeners = [];
  const promise = new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(
      () =>
        finish({
          error: new Error(
            "PDFのURL変更を確認できませんでした。もう一度お試しください"
          ),
        }),
      10000
    );
    finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const [event, listener] of listeners) event.removeListener(listener);
      resolve(result);
    };
    const add = (event, listener) => {
      if (!event) return;
      event.addListener(listener);
      listeners.push([event, listener]);
    };
    const committed = (newDocument) => (details) => {
      if (details.tabId !== tabId || details.frameId !== 0) return;
      finish(
        details.url === url
          ? { newDocument }
          : { error: new Error("切り替え中にPDFのURLが変わりました") }
      );
    };
    add(chrome.webNavigation.onReferenceFragmentUpdated, committed(false));
    add(chrome.webNavigation.onCommitted, committed(true));
    add(chrome.webNavigation.onErrorOccurred, (details) => {
      if (details.tabId === tabId && details.frameId === 0)
        finish({ error: new Error("PDFのURL変更に失敗しました") });
    });
    add(chrome.tabs.onRemoved, (removedTabId) => {
      if (removedTabId === tabId)
        finish({ error: new Error("切り替え中にタブが閉じられました") });
    });
  });
  return { promise, cancel: () => finish({ cancelled: true }) };
}

// 「このPDFを翻訳ビューアで開く」。自動切り替えがONなら、元のURLのまま読み込み直す。
// ほかのPDF拡張が優先されているときと、OFFのときは、viewer.html?file=… で開く
async function openInViewer(tabId, url) {
  await chrome.storage.session.remove(`nativePdf:${tabId}`);
  const openByAddress = () => chrome.tabs.update(tabId, { url: toViewer(url) });
  if (!mimeHandler || !(await isAutoOpen())) return openByAddress();
  // gsr in the fragment asks for Scholar or Chrome's viewer (see pdf-source.js).
  const target = new URL(url);
  const hash = new URLSearchParams(target.hash.slice(1));
  if (hash.has("gsr")) {
    hash.delete("gsr");
    target.hash = hash.toString();
  }
  const watch = watchPdfHandler(tabId, target.href, openByAddress);
  let address;
  try {
    if (target.href !== url) {
      address = waitForPdfAddress(tabId, target.href);
      await chrome.tabs.update(tabId, { url: target.href });
      const result = await address.promise;
      if (result.error) throw result.error;
      if (result.newDocument) return;
    }
    await chrome.tabs.reload(tabId);
  } catch {
    watch.cancel();
    return openByAddress();
  } finally {
    address?.cancel();
  }
}

// Chrome shows a PDF in a frame of the extension that handles it. Calls
// openByAddress when that is not this viewer: another extension has priority,
// or the address no longer answers with a PDF.
function watchPdfHandler(tabId, url, openByAddress) {
  const { onCommitted, onCompleted, onErrorOccurred } = chrome.webNavigation;
  let timer;
  const cancel = () => {
    clearTimeout(timer);
    onCommitted.removeListener(committed);
    onCompleted.removeListener(completed);
    onErrorOccurred.removeListener(failed);
  };
  const giveUp = () => {
    cancel();
    // The tab may be gone by now.
    Promise.resolve(openByAddress()).catch(() => {});
  };
  const committed = (details) => {
    if (details.tabId !== tabId) return;
    if (details.frameId === 0) {
      if (details.url.split("#")[0] !== url.split("#")[0]) cancel();
    } else if (details.url.startsWith(VIEWER)) cancel();
    else if (details.url.startsWith("chrome-extension:")) giveUp();
  };
  // The frame of the handler comes right after the page around it.
  const completed = (details) => {
    if (details.tabId !== tabId || details.frameId !== 0) return;
    clearTimeout(timer);
    timer = setTimeout(giveUp, 3000);
  };
  const failed = (details) => {
    if (details.tabId === tabId && details.frameId === 0) cancel();
  };
  onCommitted.addListener(committed);
  onCompleted.addListener(completed);
  onErrorOccurred.addListener(failed);
  return { cancel };
}

// 翻訳ビューアを通さずに、このPDFだけ通常のビューアで開く（自動切り替えが ON のままでも）
async function openOriginal(
  tabId,
  url,
  reload = false,
  handoff = false,
  onAccepted = () => {}
) {
  if (mimeHandler) {
    // Old viewer.html tabs can also hand just this navigation to the native viewer.
    // webNavigation already has permission to read file URLs; Tab.url can be
    // hidden when file-host access is off, even though MIME handling still works.
    const frame = chrome.webNavigation.getFrame
      ? await chrome.webNavigation
          .getFrame({ tabId, frameId: 0 })
          .catch(() => null)
      : null;
    const currentUrl =
      frame?.url ||
      (chrome.tabs.get ? (await chrome.tabs.get(tabId)).url : null);
    const samePdf = currentUrl?.split("#")[0] === url.split("#")[0];
    // A handler can give its existing buffered PDF to Chrome after receiving
    // this reply. Never hand a different document that buffer, or unload the
    // frame with reload before it has acknowledged the prepared destination.
    if (handoff && !samePdf)
      throw new Error("同じPDFの表示先を確認できませんでした");
    const key = `nativePdf:${tabId}`;
    if (await isAutoOpen()) await chrome.storage.session.set({ [key]: url });
    let address;
    try {
      if (!handoff) onAccepted({ handoff });
      let newDocument = false;
      if (currentUrl !== url) {
        if (samePdf || (!currentUrl && reload))
          address = waitForPdfAddress(tabId, url);
        await chrome.tabs.update(tabId, { url });
        if (address) {
          const result = await address.promise;
          if (result.error) throw result.error;
          newDocument = result.newDocument;
        } else newDocument = true;
      }
      if (handoff) onAccepted({ handoff });
      // Scholar reads its gsr opt-in/opt-out at DOMContentLoaded. A fragment change plus
      // buffered fallback cannot remove an overlay already in the parent PDF
      // document. A fresh top-level document must see the choice from the start.
      if (!handoff && !newDocument && (reload || samePdf))
        await chrome.tabs.reload(tabId);
    } catch (error) {
      await chrome.storage.session.remove(key);
      throw error;
    } finally {
      address?.cancel();
    }
    return { handoff };
  }
  if (SAFARI) {
    // 差し替えが起きるときだけ記録する。使われずに残ると、後で同じPDFを開いたときに効いてしまう。
    if ((await isAutoOpen()) && isWebPdf(url))
      await chrome.storage.session.set({ bypass: url });
    onAccepted({ handoff: false });
    await chrome.tabs.update(tabId, { url });
    return;
  }
  // Network rules see no fragment, even when the tab URL has #gsr=0.
  const escaped = url.split("#")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [BYPASS_RULE_ID],
    addRules: [
      {
        id: BYPASS_RULE_ID,
        priority: 2, // 差し替えの規則より優先
        action: { type: "allow" },
        condition: {
          regexFilter: `^${escaped}$`,
          tabIds: [tabId],
          resourceTypes: ["main_frame"],
        },
      },
    ],
  });
  await chrome.storage.session.set({
    bypassTab: tabId,
    ...(url.startsWith("file:") ? { bypass: url } : {}),
  });
  onAccepted({ handoff: false });
  await chrome.tabs.update(tabId, { url });
}

// 通常のビューアで開き終わったら、止めていた差し替えを元に戻す
chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  if (mimeHandler) {
    const key = `nativePdf:${details.tabId}`;
    const selected = (await chrome.storage.session.get({ [key]: null }))[key];
    if (selected && selected.split("#")[0] !== details.url.split("#")[0])
      await chrome.storage.session.remove(key);
    return;
  }
  if (SAFARI || details.url.startsWith(VIEWER)) return;
  const { bypassTab } = await chrome.storage.session.get({ bypassTab: null });
  if (bypassTab !== details.tabId) return;
  await chrome.storage.session.remove("bypassTab");
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [BYPASS_RULE_ID],
  });
});

chrome.tabs.onRemoved?.addListener((tabId) =>
  chrome.storage.session.remove(`nativePdf:${tabId}`)
);
