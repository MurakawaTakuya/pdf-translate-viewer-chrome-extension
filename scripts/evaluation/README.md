# Translation format comparison

This standalone experiment compares the frozen sequential-ID/flat response at commit `51e7ec1` with opaque IDs and page-grouped responses. It does not change extension behavior.

The translators of the rejected formats (node, flat node, compact node, atom tag and protected spans) live in `scripts/evaluation/formats/`. The extension does not load them, so they are kept out of `src/` and out of the release zip. They still import the shared code from `src/`.

Use the production PDF extraction functions to prepare a JSON array of pages. Each page has `page` and `blocks`; each block needs its original `id`, `text` and `translate` flag. Keep extracted source and generated responses outside Git.

Preparation makes no remote calls:

```sh
node scripts/evaluation/compare-formats.mjs --input /path/to/pages.json --output /path/to/new-results
```

Explicit execution uses an existing project API key retrieved through the authenticated Google Cloud CLI. The key remains in process memory, never in command-line arguments, output files or logs. No key is created, API enabled, billing changed, model substituted or inference retried.

```sh
node scripts/evaluation/compare-formats.mjs --input /path/to/pages.json --output /path/to/new-results --run --project PROJECT_ID --key-resource projects/NUMBER/locations/global/keys/KEY_ID
```

The plan is written before inference. Up to four sequential requests run in fixed `A1, B1, B2, A2` order, with identical full source, model, generation configuration and translation-quality instructions. Only the identifier/output protocol changes. HTTP errors, incomplete generations and transport failures stop the run without resending. An existing result directory cannot be reused after inference starts.

Results contain API completion status, token usage, first-text/first-complete-item/total latency, missing-ID positions and per-page coverage, duplicates and wrong-page assignments. ID coverage does **not** prove semantic alignment: inspect corresponding source and translated blocks on a fixed panel separately. Two runs per format on one paper provide a preliminary comparison, not a general reliability guarantee.


## Logical paragraphs and separated input

`extract-pages.mjs` reads a local PDF using the same layout module as the viewer. It uses no browser and sends no remote requests. Keep its output outside Git.

```sh
node scripts/evaluation/extract-pages.mjs /path/to/paper.pdf /path/to/revised-pages.json
```

`compare-inputs.mjs` compares the frozen legacy request on the original extraction (A) with the experimental separated-target request on the revised extraction (C). It retains full reference text and lists exact source targets separately; this intentionally duplicates target source in the input, increasing input tokens. The output schema is unchanged. Preparation is offline by default; an exclusive new output directory is required each time.

```sh
node scripts/evaluation/compare-inputs.mjs --baseline-input /path/to/original-pages.json --input /path/to/revised-pages.json --output /path/to/new-plan
```

Only `--run --project PROJECT_ID --key-resource RESOURCE` enables up to four generation calls, in fixed A1/C1/C2/A2 order, without retries. The fixed panel from the first comparison is mapped to revised targets before inference, allowing a former fragment to belong to a larger logical paragraph. Inspect the whole revised target's source scope, not just its old fragment. Extraction, order and input protocol change together, so this experiment does not isolate the contribution of each. No output format or prompt tuning is done after observing the results.

The separated-target protocol is explicitly selected only by the evaluator (`inputFormat: 'separate-targets'`). This historical experiment still exhibited severe content/ID mismatches. The current viewer instead uses the keyed task-bound codec described below. Layout reconstruction remains enabled; the fixed four-call comparison did not include a separate layout-only generation arm.

## Reproduce the current viewer unchanged

`reproduce-current.mjs` captures the request directly from the current production translator. Its default is the viewer's keyed task-bound codec. Add `--legacy` only to reproduce the previous sequential-ID protocol explicitly. It exercises the current extraction and does not reuse a frozen historical baseline. The fixed diagnostic panel is specific to arXiv:2301.08243 and must be present in the extraction before inference.

```sh
node scripts/evaluation/reproduce-current.mjs --input /path/to/revised-pages.json --output /path/to/new-plan
```

Add `--run --project PROJECT_ID --key-resource RESOURCE` only for explicitly authorized live execution. This writes a plan before making at most three identical generation requests, in R1/R2/R3 order, with no retries, prompt changes, repair requests or judge calls. HTTP/transport errors or absent API completion stop the run. A new output directory is required, including for offline preparation.

Raw responses are also replayed offline through the actual production parser. This verifies coverage handling without another model call. Numeric citation differences on pages 1–8 are diagnostic flags, not proof of wrong scope or a translation-quality score. Compare source and raw response content for the fixed source IDs before attributing a visual problem to rendering. Keep full source, request and response files outside Git; publish only sanitized measurements, hashes and observed mappings.

## Required keyed properties with exact-source tasks

`keyed-format.mjs` prepares one frozen candidate: opaque required properties (K), exact-source property descriptions (S, `--source-bound`), or explicit translation tasks beside each property's source (T, `--task-bound`). The current viewer uses T plus local citation/unchanged-heading guards. A property key or citation match does not establish semantic accuracy.

```sh
node scripts/evaluation/keyed-format.mjs --prepare --input /path/to/pages.json --baseline-plan /path/to/legacy-plan.json --directory /path/to/new-task-plan --task-bound
```

Preparation makes no API call. It fixes the source/request hashes and diagnostic panel before inference. Only explicit authorized execution makes a request:

```sh
node scripts/evaluation/keyed-format.mjs --run --directory /path/to/new-task-plan --label T1 --project PROJECT_ID --key-resource RESOURCE
```

Each label is executed once with an exclusive `.started` file and no retry. There are at most three labels per candidate. The next label requires the previous response to pass both structural checks and an independent manual review bound to its response hash. Failure stops that candidate. K1, S1 and T1 all failed the full quality gate; no second or third runs were made. The guarded T1 replay held two citation failures, and one explicit repair still left one failure. See [the sanitized evaluation report](../../reports/keyed-translation-evaluation.md). No successful full-paper completion is claimed.

The historical first-complete-item latency scanner does not measure keyed properties; its missing `firstItemMs` must not be read as zero or used to claim a speed improvement. Keep raw source, full requests, generated responses and credentials outside Git. The checked-in report contains only measurements, hashes and bounded failure examples.

## Citation inventory and marker comparison

`citation-formats.mjs` freezes three candidates before live execution: B is the byte-identical current viewer, P adds a per-property reference inventory without changing source text, and M substitutes unique per-occurrence reference markers in all context and target text. M requires the exact ordered marker inventory in each output block before local restoration; it never guesses or appends a missing reference. Restored outputs still face the current all-page citation/heading guard and a fixed 40-block source/translation inspection. In the recorded run, independent assistant agents performed this reading; no human scorer or additional Gemini judge request was used.

```sh
node scripts/evaluation/citation-formats.mjs --prepare --input /path/to/pages.json --baseline-plan /path/to/prior-plan.json --directory /path/to/new-citation-plan
node scripts/evaluation/citation-formats.mjs --run --directory /path/to/new-citation-plan --label B1 --project PROJECT_ID --key-resource RESOURCE
```

Explicit initial labels run in B1/P1/M1 order. A transport or incomplete-response failure stops the run; quality failures reject that candidate without tuning or repeating it. A P or M candidate qualifies for two identical confirmation runs only after passing both guards and manual review, with latency at most 1.25 times B1. The selection is recorded in `selection.json`, each preceding review is bound to its response and request hashes, and `.started` files enforce a total budget of five remote calls. No automatic retries or repairs are made. This evaluator does not change the viewer's production request.
# Original-glyph protection candidate

`protected-format.mjs` captures and replays the actual experimental protected translator. It is not the default viewer translator. Offline preparation requires the revised extraction, the earlier extraction and its fixed-panel plan:

```sh
node scripts/evaluation/protected-format.mjs --prepare --input revised-pages.json --old-input old-pages.json --old-plan reports/citation-experiment-plan.json --directory /tmp/new-protected-run
```

Preparation freezes the request, implementation (including evaluator and display/export code), source coverage, 72-target review panel, three-call cap and latency ceiling. Live execution requires explicit `--run --label G1 --project PROJECT --key-resource RESOURCE --directory DIRECTORY`; it reads an existing key through gcloud inside the process. Never print or persist key values. Each subsequent label requires a passing previous guard and hash-bound independent review. Raw responses stay local. No retries, repairs or model-judge calls are permitted in a frozen run.

The recorded G1 failed, so G2/G3 were not run. See [the result](../../reports/protected-translation.md). Do not reinterpret relaxed post-hoc decoding as success or resume that failed run.

## Ranked original-node candidate

`node-format.mjs` captures the actual node codec and keeps the previous source panel's physical coverage after layout joins. Preparation is offline:

```sh
node scripts/evaluation/node-format.mjs --prepare --input revised-node-pages.json --old-input protected-pages.json --old-plan reports/protected-experiment-plan.json --directory /tmp/new-node-run
```

The recorded N1 returned HTTP 400 without model output; N2/N3 were not run. Its exact service reason was lost by the former JSON-only error reader. The subsequent JSON/array/SSE error reader and details/key redaction were validated offline, without retrying N1. New preparations hash that diagnostic dependency too. See [the experiment and its limits](../../reports/node-translation.md); the committed plan remains the pre-call snapshot, not an updated plan for the later diagnostic code.

`roundtrip-nodes.mjs --input pages.json --translations accepted-map.json --output report.json` checks expressiveness using existing strings without any model calls. It does not turn historical failed/missing translations into passes.

## Whole-block original atom tags

`atom-tags.mjs --prepare --input pages.json --panel-plan reports/compact-node-experiment-plan.json --directory /tmp/new-tag-run` freezes the actual tag factory request and the same 73-block panel. It is offline. `--run --project PROJECT --key-resource RESOURCE --directory DIRECTORY` permits one exploratory live request, guarded by source/request/implementation hashes and an exclusive start marker. A 150-second deadline applies. No retries or repairs occur. Its `gate` is mechanical only; independent semantic review remains mandatory before any promotion. Failed/incomplete outputs must not be patched into passes.

Evaluation transport now records content type, byte count/hash and event counts without thought payloads or signatures, accepts SSE `event:` names, and explicitly reports a missing terminal completion. This does not recover the lost historical C1 transport.

## Actual batched document factory

`batched-document.mjs --prepare --input pages.json --source PDF_URL --project PROJECT --directory /tmp/new-batched-run` captures every request from the production factory, preserving the source-to-key mapping independently in each batch. Preparation is offline. `--run --project PROJECT --key-resource RESOURCE --directory DIRECTORY` sends each exact frozen request once, in order; extra or changed requests, including retries or schema fallback, are refused before network access. Completed checkpoints are retained even on abort. HTTP acceptance, decoded coverage and semantic correctness remain separate.

The older `reproduce-current.mjs` single-request capture now rejects documents requiring multiple calls rather than saving the final request and incorrectly assigning its keys to the whole paper. Use the batched evaluator for those documents.

The recorded 35-page run used three successful requests, held one unchanged caption, and then used a separately frozen one-request manual repair. Replaying the actual responses through document ready/repair matched all four request bodies and completed all 280 targets. See [results and limits](../../reports/translation-batches.md).

## Citation accuracy

`bibliography-accuracy.mjs` checks the citation panel's BibTeX against hand-written ground truth in `bibliography-golden.json` (title, first author, year, venue, DOI and the expected source such as "CVF公式"). It runs the extension's own detection and citation service on each real PDF, so it exercises the official proceedings BibTeX, DOI, title lookup and OpenAlex paths. It also fails a case when the panel would show the "PDF title differs" warning.

Listing the cases makes no requests. `--run` downloads each PDF and queries the same public services as the extension, one case per second, with no API key. `--only TEXT` runs the cases whose name contains TEXT.

```sh
node scripts/evaluation/bibliography-accuracy.mjs --run
```

A case marked `optional` (OpenReview, which blocks scripted downloads with a bot check) is reported as SKIP when the site refuses the script. CVF has answered scripts with 403 since January 2027; while it does, the cases that need it are SKIP too (the arXiv case is still checked for everything but its source), and one CVF paper is checked by hand in an ordinary Chrome, as described in `AGENTS.md`. Add a case to the JSON when a new site or a reported wrong citation needs a regression check; take the expected values from the publisher's page, not from this tool's output.

### Random-sample accuracy

`bibliography-sample.mjs` draws a random sample of papers from the proceedings indexes (NeurIPS, PMLR, CVF, ACL Anthology, JMLR) and PLOS Computational Biology with a fixed seed, and stores each paper's official BibTeX as the ground truth (Crossref's record for PLOS). `bibliography-eval.mjs` opens every paper three ways (the venue's PDF URL, the arXiv PDF URL, and a local PDF with no URL), runs the extension's own detection and citation service, and scores title, authors, year, venue, entry type, pages, volume and DOI against the truth.

```sh
node scripts/evaluation/bibliography-sample.mjs --output sample.json --seed 20261204
node scripts/evaluation/bibliography-eval.mjs --sample scripts/evaluation/bibliography-sample.json --output out/sample --run
```

Freeze (commit) a new sample before running anything on it, and keep fixes out of a sample that is used to check them. Results are appended to `OUT/results.jsonl`; a rerun retries only the runs that failed (network errors), and `OUT/report.md` is rewritten after every paper. While CVF refuses scripts, its papers are left out and the report says how many. The two committed samples and their results are summarized in [reports/bibliography-accuracy.md](../../reports/bibliography-accuracy.md).

## Translation engine comparison

`translation-bench/` translates the same paragraphs with the built-in Translator API, Gemini and PLaMo 0.8B / 2B through the extension's own modules, and records timings and outputs. The plan and the results are in [reports/translation-comparison.md](../../reports/translation-comparison.md).

Put the PDFs in `DATA/pdf/<arXiv id>.pdf` and the plan in `DATA/plan.json`, then serve the page (cross-origin isolated, so wllama can use threads):

```sh
node scripts/evaluation/translation-bench/serve.mjs --data DATA --out OUT
```

Open `http://127.0.0.1:8766/`. The Gemini API key is typed into the page and kept only in its memory. The page keeps its own copy of the PLaMo models (its origin cannot read the extension's). Results are written to `OUT` as one JSON file per engine and paper, plus `timeline.json` for aligning `powermetrics` samples. Keep PDFs and outputs outside Git.
