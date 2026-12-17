# nsh-mermaid

A Native Shell module (nshm) that draws Mermaid diagrams as SVG. It exports
`Mermaid.render(source)`; TSX imports it from `nsh-mermaid`.

```sh
nsh add github:hisea/nsh-mermaid
# or, in an app while developing:
nsh add --path ../nsh-mermaid
```

```tsx
import { Image, signal } from "nsh";
import { Mermaid } from "nsh-mermaid";

const picture = signal("");
void Mermaid.render("flowchart TD\n  A[开始] --> B[完成]\n").then(
  (svg) => picture.set(`data:image/svg+xml,${encodeURIComponent(svg)}`),
  () => picture.set(""),
);
```

It uses `merman` in its resvg-safe mode: no `<foreignObject>`, no animation
and no web fonts, so Native Shell's `Image` draws the SVG. The source is at
most 64 KiB, a drawing at most 5 seconds and the SVG at most 16 MiB. At most
four drawings run at once; a drawing that timed out keeps its place until its
thread ends, and a new drawing past the cap is refused with the too-slow text.

Past a bound, on bad source and on a panic, `Mermaid.render` rejects with one
of these fixed texts:

- `the diagram is too long to draw`
- `the diagram could not be drawn`
- `the diagram took too long to draw`
- `the diagram is too large to draw`

## Checks

```sh
cargo test                 # the Rust side; 18 sample diagrams draw and each bound has a test
cd check && nsh test       # a small TSX use of the module, headless
```

`cargo test --locked` also works with the committed `Cargo.lock`.

## Dependencies

| Crate | Licence |
|---|---|
| `nsh-core` 0.10 | Apache-2.0 |
| `merman` 0.12.5 (`all-diagrams`, `svg`, `layout-dagre`, `layout-cytoscape`, `layout-elk`) | MIT OR Apache-2.0; brings in `merman-elk-layered` (EPL-2.0) and `cssparser`, `cssparser-macros`, `dtoa-short` (MPL-2.0) |

## Licence

MIT; see `LICENSE`.
