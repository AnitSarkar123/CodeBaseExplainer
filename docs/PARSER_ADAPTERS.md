# Multilingual parser adapters

The parser is an adapter registry with one common output contract.

## Language adapter interface

Add a `LanguageAdapter` entry through `registerLanguageAdapter` for file
detection:

- `id`: stable language identifier
- `displayName`: human-readable name
- `extensions`: repository file suffixes
- `engine`: `ts-morph`, `tree-sitter-wasm`, or `line-static`
- `detect(filePath)`: path-to-language detection

Language-specific work stays outside [index.ts](../lib/parser/index.ts):

1. Discover files and hash them in the walker.
2. Extract imports and exports.
3. Resolve internal, external, ambiguous and unresolved relationships.
4. Extract symbols with source locations.
5. Detect framework-specific routes and entry points.
6. Return only the common schema types.

The Tree-sitter language implementations live under
`lib/parser/static-languages/`; `index.ts` combines their common results with
the ts-morph and Python parser outputs. Every adapter has its own focused
fixture tests. A new Tree-sitter adapter must also be wired into
`lib/parser/static-languages/index.ts`; registering a file extension alone
does not enable parsing.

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

Go, Rust, Java, C, and C++ each have a separate Tree-sitter WASM adapter. They
read language manifests and project configuration as data, report relationships
with source locations, and keep unresolved and ambiguous references explicit.
Their per-language parsed/skipped/import totals are in
`coverage.byLanguage`. No compiler or build system is invoked.

These adapters are syntax-based, not compiler frontends. Go build tags, Rust
conditional compilation and macro expansion, dynamic Gradle configuration,
and C/C++ preprocessing are not evaluated. Rust `mod`, literal `#[path]`,
`use`, and Cargo path dependencies are resolved only against analyzed files;
macro invocations are reported as possible references. Include and module
resolution only uses source files and static paths that can be matched
unambiguously; a successful syntax parse does not imply compiler-level
resolution.
The C++ adapter reads `compile_commands.json` and directory-level CMake
`include_directories`; it does not apply target-scoped include directories
without a statically matched source list.
The ambiguous `.h` suffix is classified as C; C++ headers use `.hh`, `.hpp`,
or `.hxx` so a file is not assigned to both adapters by guesswork.

Tree-sitter grammars and runtime are WASM assets and do not require native
parser binaries. The Python, TOML, Go, Rust, Java, C, C++, and runtime WASM
assets are included in Next.js server output tracing.
