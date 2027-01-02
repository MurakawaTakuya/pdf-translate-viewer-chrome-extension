// CVF's site (the official BibTeX of CVPR, ICCV and WACV) has answered scripts
// with 403 since January 2027, while browsers still open it. What depends on
// it then cannot be checked here, which is not a fault of the extension.
const SITE = "https://openaccess.thecvf.com/";

export const onCvf = (url) => String(url).startsWith(SITE);

// "HTTP 403" when CVF refuses this script, otherwise "". Other failures are
// left to the cases themselves, so that they stay visible.
let refusal;
export function cvfRefusal() {
  return (refusal ??= fetch(`${SITE}menu`, {
    signal: AbortSignal.timeout(20000),
  }).then(
    (response) => {
      response.body?.cancel();
      return response.status === 403 ? "HTTP 403" : "";
    },
    () => ""
  ));
}

export const CVF_ADVICE =
  "CVF refuses scripts. Check one of its papers in an ordinary Chrome (see AGENTS.md).";
