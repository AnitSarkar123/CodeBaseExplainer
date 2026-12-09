# Multilingual parser adapters

The parser is an adapter registry with one common output contract.

## Language adapter interface

Add a `LanguageAdapter` entry through `registerLanguageAdapter`:

- `id`: stable language identifier
- `displayName`: human-readable name
- `extensions`: repository file suffixes
- `engine`: `ts-morph`, `tree-sitter-wasm`, or `line-static`
- `detect(filePath)`: path-to-language detection

Language-specific work stays outside [index.ts](/e:/Open-Source/cartograph/lib/parser/index.ts):

1. Discover files and hash them in the walker.
2. Extract imports and exports.
3. Resolve internal, external, ambiguous and unresolved relationships.
4. Extract symbols with source locations.
5. Detect framework-specific routes and entry points.
6. Return only the common schema types.

The registry does not execute repository code and does not infer relationships.

## Resolution statuses

Every relationship uses `resolved`, `possible`, `ambiguous`, `external`, or
`unresolved`. Internal edges require a real file match. External imports are
recorded as evidence, not as an invented dependency edge. Dynamic constructs
remain ambiguous or unresolved.

## Engines

JavaScript and TypeScript continue to use ts-morph. Python uses the
`web-tree-sitter` WASM runtime and the prebuilt Python grammar from
`tree-sitter-wasm`; the source is parsed as text and is never imported or
executed. Its imports, symbols, and source ranges come from syntax nodes.

The Python resolver handles repository modules, package initializers,
namespace-package directories, relative imports, and `src/` layouts. External
packages are recognized from known distribution/import-name mappings or static
project dependency declarations. Unknown imports remain unresolved rather
than being guessed as external. Dynamic imports without a literal module name
remain unresolved; static analysis does not claim runtime completeness.

Python project metadata is read statically from `pyproject.toml`, `setup.cfg`,
`setup.py`, and common requirements files. `setup.py` is parsed as Python and
never executed. FastAPI, Flask, and Django adapters recognize literal route
patterns; dynamic patterns are reported as omitted.

Both Tree-sitter packages provide WASM assets and do not require native parser
binaries. The Python and TOML grammar assets are included in Next.js server
output tracing and should be verified with the production build before
deployment.
