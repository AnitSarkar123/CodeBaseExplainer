// Argument validation for the agent tools. Model output is untrusted data:
// anything crossing into a tool goes through here, the same way parser output
// goes through the contract. Unknown fields are rejected rather than ignored —
// an agent sending extra fields is either confused or probing.

export class ArgumentError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = "ArgumentError";
    this.field = field;
  }
}

export type Args = Record<string, unknown>;

export function objectArgs(value: unknown): Args {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ArgumentError("args", "expected an object");
  }
  return Object.fromEntries(Object.entries(value as Record<string, unknown>));
}

export function allowFields(args: Args, fields: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!fields.includes(key)) throw new ArgumentError(key, "unknown argument");
  }
}

export function stringArg(args: Args, field: string, options: { max: number; optional?: boolean; pattern?: RegExp; empty?: boolean }): string | undefined {
  const value = args[field];
  if (value === undefined || value === null) {
    if (options.optional) return undefined;
    throw new ArgumentError(field, "is required");
  }
  if (typeof value !== "string") throw new ArgumentError(field, "expected a string");
  if (!options.empty && value === "") throw new ArgumentError(field, "must not be empty");
  if (value.length > options.max) throw new ArgumentError(field, `exceeds ${options.max} characters`);
  if (options.pattern && !options.pattern.test(value)) throw new ArgumentError(field, "does not match the expected form");
  return value;
}

export function intArg(args: Args, field: string, options: { min: number; max: number; optional?: boolean; default?: number }): number {
  const value = args[field];
  if (value === undefined || value === null) {
    if (options.optional && options.default !== undefined) return options.default;
    throw new ArgumentError(field, "is required");
  }
  if (typeof value !== "number" || !Number.isInteger(value)) throw new ArgumentError(field, "expected an integer");
  if (value < options.min || value > options.max) throw new ArgumentError(field, `must be between ${options.min} and ${options.max}`);
  return value;
}

export function plainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ArgumentError("args", "expected an object");
  }
  return Object.fromEntries(Object.entries(value as Record<string, unknown>));
}

export function boolArg(args: Args, field: string, options: { optional?: boolean; default?: boolean }): boolean {
  const value = args[field];
  if (value === undefined || value === null) {
    if (options.optional && options.default !== undefined) return options.default;
    throw new ArgumentError(field, "is required");
  }
  if (typeof value !== "boolean") throw new ArgumentError(field, "expected a boolean");
  return value;
}

export function enumArg<T extends string>(args: Args, field: string, allowed: readonly T[], options: { optional?: boolean; default?: T }): T {
  const value = args[field];
  if (value === undefined || value === null) {
    if (options.optional && options.default !== undefined) return options.default;
    throw new ArgumentError(field, "is required");
  }
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) throw new ArgumentError(field, `expected one of ${allowed.join(", ")}`);
  return match;
}

// Repository paths are the one place an agent could reach outside the analysed
// tree, so they get their own gate: relative, forward slashes, no traversal,
// no drive letters, no backslashes, nothing that normalises away from itself.
export function repoPathArg(args: Args, field: string, options: { optional?: boolean } = {}): string | undefined {
  const value = stringArg(args, field, { max: 512, optional: options.optional, empty: false });
  if (value === undefined) return undefined;
  if (value.includes("\\") || value.includes("\0")) throw new ArgumentError(field, "not a repository path");
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) throw new ArgumentError(field, "must be relative to the repository root");
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") throw new ArgumentError(field, "path traversal is not allowed");
    segments.push(segment);
  }
  if (segments.length === 0) throw new ArgumentError(field, "must name a path inside the repository");
  return segments.join("/");
}
