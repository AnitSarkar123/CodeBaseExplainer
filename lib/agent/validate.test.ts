import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  allowFields,
  ArgumentError,
  intArg,
  objectArgs,
  plainObject,
  repoPathArg,
  stringArg,
} from "./validate.ts";

describe("argument validation", () => {
  it("rejects non-object args", () => {
    assert.throws(() => objectArgs("hi"), ArgumentError);
    assert.throws(() => objectArgs([1]), ArgumentError);
    assert.throws(() => plainObject(null), ArgumentError);
  });

  it("rejects unknown fields", () => {
    assert.throws(() => allowFields({ path: "a.ts", evil: "x" }, ["path"]), /evil/);
  });

  it("clamps integers to their declared range", () => {
    assert.throws(() => intArg({ limit: 100_000 }, "limit", { min: 1, max: 200 }), /between 1 and 200/);
    assert.throws(() => intArg({ limit: 1.5 }, "limit", { min: 1, max: 200 }), /integer/);
    assert.equal(intArg({}, "limit", { min: 1, max: 200, optional: true, default: 50 }), 50);
  });

  it("caps string length", () => {
    assert.throws(() => stringArg({ q: "x".repeat(300) }, "q", { max: 256 }), /256 characters/);
    assert.throws(() => stringArg({ q: "" }, "q", { max: 10 }), /must not be empty/);
  });

  it("rejects path traversal in repository paths", () => {
    assert.throws(() => repoPathArg({ path: "../../etc/passwd" }, "path"), /traversal/);
    assert.throws(() => repoPathArg({ path: "a/../../b.ts" }, "path"), /traversal/);
    assert.throws(() => repoPathArg({ path: "/etc/passwd" }, "path"), /relative/);
    assert.throws(() => repoPathArg({ path: "C:\\Windows\\system32" }, "path"), /relative|repository path/);
    assert.throws(() => repoPathArg({ path: "a\\b.ts" }, "path"), /not a repository path/);
    assert.throws(() => repoPathArg({ path: "a\0.ts" }, "path"), /not a repository path/);
    assert.throws(() => repoPathArg({ path: "./" }, "path"), /inside the repository/);
  });

  it("normalises harmless path shapes to a plain relative path", () => {
    assert.equal(repoPathArg({ path: "./src/a.ts" }, "path"), "src/a.ts");
    assert.equal(repoPathArg({ path: "src//b.ts" }, "path"), "src/b.ts");
    assert.equal(repoPathArg({ path: "src/./c.ts" }, "path"), "src/c.ts");
  });

  it("allows optional paths to be absent", () => {
    assert.equal(repoPathArg({ other: 1 }, "path", { optional: true }), undefined);
  });
});
