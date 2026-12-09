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

JavaScript and TypeScript continue to use ts-morph. Python currently uses a
bounded dependency-free static adapter. Tree-sitter WASM is the preferred engine
for future languages because it avoids native binaries and stays suitable for
Vercel-compatible Node workloads. Its native build is not a parser fallback.
