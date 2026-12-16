# Mermaid renderer evaluation for the desktop app

This standalone Cargo workspace evaluates pure-Rust Mermaid-to-SVG renderers for
a desktop-only `nshm` module. The server stays on Bun/TypeScript and no server
dependency or check is touched.

The desktop plan is Native Shell with `TextView.renderCodeBlock` calling a Rust
module that returns an SVG string for `Image`. Native Shell's docs
(`docs/images-and-assets.md`, section "SVG images") say iOS, macOS, Android,
Windows, Linux and GPUI all draw SVG images with one renderer, **resvg**:
shapes, paths, fills, strokes, gradients, patterns, clips, masks, opacity,
filters and transforms draw; `<text>` and inline raster `data:` images draw with
system fonts/decoder; **CSS/SMIL animation and HTML `<foreignObject>` draw only
in a browser**, and external `<image>` references are dropped. Native bounds are
16 MiB per document, 64 Ki text characters, 8192 px per side, 4096 x 4096 px in
all (64 MiB) and 256 MiB of layers. The docs recommend outlining text for the
same result everywhere.

## Diagrams and reference

18 diagrams are in `diagrams/` (1 small `.mmd` file each):

- `01`-`05` are the real snippets from `~/Code/operad` and
  `~/Code/operad-desktop` docs/tests, including the HTML-label flowcharts from
  `Markdown.test.tsx`.
- `06`-`18` cover Chinese flowcharts and sequence diagrams, nested subgraphs,
  long Chinese/English labels, activation/`create` sequence syntax, class,
  state, gantt, ER, pie, mindmap and git graph. Class, state, gantt and the
  other types are present so library coverage is measured, not guessed.

Reference SVGs were produced with the official `@mermaid-js/mermaid-cli`
12.2.0 (bundled Mermaid 12.4.1) through `npx`, using the local Chrome binary
via `.cache/puppeteer-config.json`. It worked on this machine; `npx` did fetch
the package from npm into the ignored `.cache/`, so the reference was not
produced offline. Reference output is browser-oriented: 12/18 diagrams use
`<foreignObject>` HTML labels, 14/18 embed `@font-face` WOFF2 data, and all 18
contain CSS `@keyframes`/animation rules.

Each SVG was converted to PNG with the standalone `tools/svg2png` helper
(resvg 0.51.0 with system fonts, 1:1 scale, white background) and compared by
eye against the reference rendered in Chrome. The retained PNGs of the chosen
library are in `png/`.

## Results at a glance

All three crates are pure Rust; no extra C toolchain or system library was
needed (`Cargo.lock` has no `cc`, `bindgen`, `cmake` or `pkg-config`). Binary
sizes below are stripped release Mach-O executables minus a 0.36 MiB
no-dependency baseline CLI built with the same harness. Timings are warm
median render times in milliseconds (2 warm-up renders then 10 timed renders
in one process).

| Library (pinned) | SVG entry point | Parses | Renders correctly for nsh/resvg | Median time / diagram | Added binary size | Licence | Runtime deps | nsh SVG features |
|---|---|---|---|---|---|---|---|---|
| **merman 0.12.5** (`all-diagrams`, `svg`, `layout-dagre`, `layout-cytoscape`, `layout-elk`) | `Renderer::builder().with_svg_pipeline(SvgPipeline::resvg_safe()).build().render_svg()` | **18/18** | **16/18 correct with `resvg_safe`** (12 class text overflow/alignment, 17 clipped mindmap Latin labels; 14 omits today marker) | **0.03-6.00 ms** (mean 2.26) | **27.0 MB** (24.6 MB without ELK) | MIT OR Apache-2.0; transitive MPL-2.0 (`cssparser`, `cssparser-macros`, `dtoa-short`) and EPL-2.0 (`merman-elk-layered`, via `layout-elk`) | 134 crates | `resvg_safe`: no `foreignObject`, no animation/keyframes, no web fonts/external images; uses `<text>`, `<style>` CSS, internal filters/markers; renders in resvg 0.51 | 
| **mermaid-rs-renderer 0.3.1** (`mmdr`) | `render()` | **16/18** | 16/18 parse; **4 visibly wrong** (04, 05, 12, 14), rest readable but different layout/style | 0.04-52.14 ms (mean 6.81 over 16; simple diagrams usually <0.6, CJK/subgraph/long labels 23-52) | **4.2 MB** | MIT; transitive permissive only (no EPL/MPL/GPL) | 31 crates | Pure presentation-attribute/text SVG: no `<style>`, `foreignObject`, animations, web fonts or external images; naturally resvg-safe |
| **oxmaid 0.6.2** | `render()` | **18/18** | **6/18** under resvg by default: 12/18 emit `foreignObject`; 04/05 even fail resvg XML parsing (`<br>` inside XHTML); browser output otherwise aims at Mermaid parity | **0.04-1.09 ms** (mean 0.39) | **10.6 MB** | Apache-2.0 | **0** (dependency-free) | 12/18 `foreignObject`, all 18 CSS `@keyframes`/animation; no web fonts/external images; no resvg-safe pipeline |
| mermaid-cli 12.2.0 / Mermaid 12.4.1 | reference only | 18/18 | browser reference | n/a (seconds with Chromium) | n/a | MIT | Node + Chromium | browser-only features (HTML labels, web fonts, animations) |

Note: oxmaid is no longer sequence-only in 0.6.2 (it renders all 18 diagram
types). merman's default parity mode also emits `foreignObject` on 12/18 and
CSS animation on 18/18; the figures above for merman are for `resvg_safe`,
which is the relevant pipeline for nsh. Diagram 12 originally used invalid
`class Chat important` syntax, which both the reference and merman rendered as
an extra `Chatimportant` box; it is now `class Chat:::important { ... }` so the
`classDef` style is actually exercised (the regenerated chosen PNG is in
`png/12-class-diagram.png`). Disabling `layout-elk` changes merman's
default layout away from the Mermaid 12 reference (e.g. 01 loses the `4 4 168
146` viewBox and straight edge), so ELK is part of the parity result here.

## Per-diagram results

Times are median milliseconds; `fail` means parsing/rendering failed. merman
columns are default parity and `resvg_safe` respectively.

| Diagram | merman parity | merman resvg-safe | oxmaid | mmdr | Visual notes |
|---|---:|---:|---:|---:|---|
| 01-tui-flowchart | 0.215 | 1.045 | 0.400 | 0.190 | merman resvg-safe matches reference; oxmaid/merman parity need resvg-safe; mmdr correct, different style |
| 02-plugin-flowchart | 0.116 | 1.076 | 0.351 | 0.062 | same as 01 |
| 03-desktop-lr | 0.087 | 0.934 | 0.331 | 0.060 | same as 01 |
| 04-desktop-subgraph-html | 0.123 | 1.220 | 0.375 | 1.538 | merman resvg-safe matches reference (bold `<b>` preserved); oxmaid fails resvg parse; mmdr prints literal `<b>Start</b>` |
| 05-desktop-drawing-real | 0.124 | 1.319 | 0.357 | 1.505 | same as 04 |
| 06-chinese-flowchart | 0.929 | 5.194 | 1.085 | 23.356 | merman resvg-safe matches reference; oxmaid loses labels under resvg; mmdr readable but layout differs; CJK font work makes mmdr slow |
| 07-chinese-sequence | 0.120 | 1.250 | 0.194 | 0.491 | merman and oxmaid match reference; mmdr readable, flat uncolored participant boxes/no actor icon |
| 08-subgraphs-nested | 0.640 | 4.292 | 1.008 | 52.136 | merman resvg-safe matches reference; oxmaid loses labels; mmdr readable but re-laid-out and very slow |
| 09-long-labels | 0.229 | 2.409 | 0.432 | 23.972 | merman resvg-safe matches reference wrapping; oxmaid loses labels; mmdr wraps/readable but different layout and long edge label unwrapped |
| 10-sequence-lifecycle | 0.117 | 1.097 | 0.212 | fail | mmdr rejects activation shorthand `->>+A` (`unknown participant '+A'`) |
| 11-sequence-complex | 0.128 | 1.086 | 0.200 | fail | mmdr rejects `create participant T` / `T` (`unknown participant 'T'`) |
| 12-class-diagram | 0.407 | 5.240 | 0.527 | 0.722 | reference and merman resvg-safe apply `important` (`#f96`) to Chat with no extra box after the source fix; merman member text is unevenly left-aligned (`+addMessage(Message) : void` and `+List<Message> messages` start at or past the left border) and the note text fills its box edge to edge; oxmaid loses labels; mmdr ignores `classDef` and loses namespace/style |
| 13-state-diagram | 0.518 | 4.447 | 0.590 | 1.846 | merman resvg-safe matches reference; oxmaid loses labels even with `htmlLabels: false`; mmdr readable but cluttered edge labels |
| 14-gantt | 0.096 | 0.561 | 0.103 | 0.127 | merman resvg-safe matches reference except the red "today" line; mmdr ignores weekend excludes and ends at 12-17 instead of 12-23 |
| 15-er-diagram | 0.208 | 5.997 | 0.473 | 2.793 | merman resvg-safe matches reference; oxmaid loses labels; mmdr readable but reordered/different style |
| 16-pie | 0.027 | 0.214 | 0.039 | 0.047 | all correct; mmdr uses a different palette |
| 17-mindmap | 0.207 | 2.887 | 0.323 | 0.104 | reference labels intact; **merman resvg-safe clips/offsets Latin labels** (`Bun` shows as `Bur`, root `operad` as `operac` with both ends clipped); oxmaid loses labels; mmdr readable, different layout |
| 18-gitgraph | 0.042 | 0.398 | 0.060 | 0.041 | all close to reference |
| **Mean** | **0.241** | **2.259** | **0.392** | **6.812** | mmdr mean over 16 rendered; 18 rows for others |

Bold text/highlight details: merman `resvg_safe` preserves bold weight (e.g.
`04`), line breaks and CJK wrapping, and matches reference on most diagrams.
Font-metric mismatches between merman's measurements and the fonts resvg draws
with are visible: uneven/overflowing class member text and edge-to-edge note
text in `12`, and clipped/offset Latin mindmap labels in `17`. The reference
also embeds web fonts that merman does not, and merman omits the Gantt today
marker in `14`.

## Library findings

### merman 0.12.5 (recommended)

- `SvgPipeline::resvg_safe()` is built for exactly nsh's case: it rewrites
  `<foreignObject>` HTML labels to pure SVG `<text>`/`<use>` fallbacks,
  switches to static generation and removes animations/keyframes. All 18
  diagrams parse and render through resvg 0.51 (used as a stand-in for nsh's
  resvg), but two have visible defects: class member text alignment/overflow
  in `12`, and clipped/offset Latin mindmap labels in `17` (the Gantt today
  marker is also omitted in `14`). Default parity output still has
  `foreignObject` on 12 diagrams and animations on all 18, so the nshm must use
  `resvg_safe`, not `Renderer::new()`.
- All 18 diagram types/features parse and render, including advanced sequence
  syntax, Chinese labels, nested subgraphs, class namespaces/notes/classDef,
  state composites, gantt excludes/milestones, ER, pie, mindmap and git graph,
  with the `12` and `17` defects above.
- No C build step was needed; build uses Rust 1.95+ (this machine has 1.99.1).
- Costs: 27 MB stripped binary with all diagrams and ELK, 134 transitive
  crates. Without `layout-elk` the binary is 24.6 MB but layout no longer
  matches Mermaid 12's default output; `layout-elk` brings the
  `merman-elk-layered` crate under **EPL-2.0**. Even without ELK, merman's
  dependency tree includes MPL-2.0 crates (`cssparser`, `cssparser-macros`,
  `dtoa-short`). This should get a licence check before shipping.
- Output still contains a `<style>` block with class selectors and internal
  `url(#...)` filters/markers, but no web fonts or external references; resvg
  handled all of it.

### mermaid-rs-renderer 0.3.1 (`mmdr`)

- Fast and tiny (4.2 MB added, MIT, permissive-only deps) and produces simple,
  statically styled `<text>` SVG that resvg draws directly. Good for basic
  flowcharts/sequences, pie, git graph and mindmap.
- Fails two real sequence features: activation shorthand (`->>+A` / `-->>-A`)
  and `create participant`. Output is not Mermaid parity: HTML labels are
  printed literally, `classDef` styling is ignored (`Chat` stays default white
  and the namespace is lost), and gantt ignored `excludes weekends` and shifted
  dates.
- CJK/subgraph/long-label renders spend 23-52 ms in font handling versus
  <1 ms for simple diagrams. Not a correctness or performance fit for our
  Chinese-heavy docs.

### oxmaid 0.6.2

- Zero runtime dependencies, Apache-2.0, fastest mean time (0.39 ms), and
  18/18 parse. Its rendered browser SVG is close to Mermaid parity.
- No resvg-safe pipeline. Its default output uses `<foreignObject>` HTML labels
  on 12/18 diagrams; under resvg those labels vanish, and `04`/`05` fail XML
  parsing because they contain XHTML `<br>` rather than `<br/>`. Prepending
  `%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%`
  fixes flowcharts, ER and mindmap labels in resvg, but class still leaves 4
  `foreignObject`s and state ignores the setting (32 `foreignObject`s). Also
  emits CSS animation/keyframes on all outputs. Using it would need an
  upstream or local HTML-label-to-text postprocessor, which is the work merman
  already ships.

## Choice

**Use `merman` 0.12.5 with `SvgPipeline::resvg_safe()`.**

It is still the best fit: it parses all 18 diagrams and produces SVG that
nsh's resvg renderer draws without a browser, including Chinese labels,
HTML-formatted labels, state/gantt and the real desktop test diagrams, with an
explicit resvg-safe pipeline matching Native Shell's documented SVG surface.
It is not yet 18/18 visually correct: `12` has class text alignment/overflow
problems and `17` clips Latin mindmap labels, so those must be fixed (upstream,
patched, or worked around) before calling the integration done. Its performance
is already milliseconds per diagram. The EPL-2.0 ELK dependency and the 27 MB
binary need to be accepted or trimmed before integration; oxmaid is the
fallback only if we either give up class/state HTML labels in nsh or build a
resvg-safe fallback ourselves.

## Gaps to fill

1. **Merman rendering defects to fix or report upstream:** (a) mindmap `17`
   clips and offsets Latin labels in `resvg_safe` output (`Bun` renders as
   `Bur`, root `operad` as `operac` with both ends clipped), likely a mismatch
   between measured label width/position and what resvg draws; (b) class `12`
   member text is unevenly left-aligned and overflows the class box
   (`+addMessage(Message) : void` and `+List<Message> messages` start at or past
   the left border) and the note text touches both box edges. Capture both as
   reproducible fixtures and patch/postprocess or track an upstream fix before
   relying on 18/18.
2. **nshm wrapper and limits:** wrap `merman` in a desktop-only nshm exposing a
   small "mermaid source -> SVG" call for `renderCodeBlock`; add source size,
   diagram complexity and output-size bounds so untrusted docs cannot exceed
   nsh's 16 MiB document / 8192 px limits. Keep the server on Bun.
3. **Root SVG dimensions:** merman emits `width="100%"` with no `height` and a
   CSS `max-width`. Normalize the root `width`/`height` from `viewBox` (and
   drop the max-width style if needed) so nsh's `Image` gets an explicit size
   on every platform.
4. **Licence decision / size trim:** decide whether the EPL-2.0 transitive
   `merman-elk-layered` (required for current default-layout parity) and
   MPL-2.0 `cssparser`/`dtoa-short` are acceptable. If EPL is not acceptable,
   evaluate dropping `layout-elk` (changes layouts) or isolating it; also trim
   `all-diagrams` to only the diagram families we show and try
   LTO/opt-level=z to reduce the 27 MB.
5. **Font consistency:** `resvg_safe` uses system fonts and system CJK
   fallback; it does not embed the reference web fonts, and the font-metric
   mismatch already shows up as the class text alignment/overflow and mindmap
   clipping defects above. Check desktop platforms (especially if a platform
   lacks a CJK font) and consider shipping a font or using merman's
   `outlined-svg` feature so text is paths; nsh's docs recommend outlines for
   identical output everywhere.
6. **Test on real Native Shell:** our PNGs use resvg 0.51 with system fonts;
   nsh's bundled resvg version and `Image` sizing/loading behavior still need a
   smoke test in the nsh app. Check all 18 `diagrams/` plus the retained PNGs in
   `png/` as visual baselines.
7. **Minor parity gaps:** merman `resvg_safe` omits the Gantt "today" marker
   in `14` (pass a fixed clock/config if that is wanted); beyond the `12`/`17`
   defects, font metrics differ from Chromium's embedded `Recursive Variable`.
