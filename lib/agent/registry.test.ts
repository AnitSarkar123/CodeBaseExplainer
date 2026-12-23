import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { UNTRUSTED_NOTICE, failure, runTool, success } from "./result.ts";
import { TOOLS, callTool } from "./registry.ts";
import { ArgumentError } from "./validate.ts";

describe("tool registry", () => {
  it("has unique names and a description for every tool", () => {
    const names = TOOLS.map((tool) => tool.name);
    assert.equal(new Set(names).size, names.length);
    for (const tool of TOOLS) {
      assert.ok(tool.description.length > 10, `${tool.name} needs a real description`);
    }
  });

  it("exposes exactly the tools the phase specifies", () => {
    assert.deepEqual(
      TOOLS.map((tool) => tool.name).sort(),
      [
        "find_callees", "find_callers", "find_references", "find_tests",
        "get_blast_radius", "get_dependencies", "get_dependents",
        "get_directory_tree", "get_git_history", "get_module_graph",
        "get_repository_architecture", "get_repository_metadata",
        "get_symbol_definition", "list_files", "list_routes", "list_symbols",
        "read_file", "read_source_range", "search_code", "search_symbols",
        "search_wiki", "trace_possible_call_path",
      ],
    );
    // search_wiki exists because the wiki storage does (phase 16);
    // the visual-lesson tool stays absent while Visual Learn has no storage,
    // and a stub that always errors is not a tool.
    assert.equal(TOOLS.some((tool) => tool.name === "search_wiki"), true);
    assert.equal(TOOLS.some((tool) => tool.name.includes("lesson")), false);
  });

  it("marks every tool read-only", () => {
    for (const tool of TOOLS) {
      assert.equal(tool.readonly, true, `${tool.name} must stay read-only`);
    }
  });

  it("reports an unknown tool as a failure, not a throw", async () => {
    const result = await callTool("drop_table", {} as never, {});
    assert.equal(result.ok, false);
    assert.ok(result.ok === false && result.error.message.includes("no tool named"));
  });

  it("wraps argument errors in the envelope", async () => {
    const result = await callTool("read_file", {} as never, { path: "../secrets.env" });
    assert.ok(result.ok === false);
    if (result.ok === false) {
      assert.equal(result.error.code, "invalid-args");
      assert.equal(result.error.field, "path");
      assert.equal(result.notice, UNTRUSTED_NOTICE);
    }
  });

  it("marks failures with the untrusted notice too", () => {
    const bad = failure("t", { code: "not-found", message: "x" });
    assert.equal(bad.notice, UNTRUSTED_NOTICE);
    void success;
  });

  it("applies the deadline and reports a timeout as a failure", async () => {
    const result = await runTool("t", async (signal) => {
      await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("cancelled")));
        setTimeout(resolve, 5_000);
      });
      return true;
    }, { timeoutMs: 1_000 });
    assert.ok(result.ok === false);
    if (result.ok === false) assert.equal(result.error.code, "timeout");
  });

  it("clamps timeoutMs to the declared range", async () => {
    const result = await runTool("t", async () => true, { timeoutMs: 999_999 });
    assert.ok(result.ok === false && result.error.code === "invalid-args");
  });

  it("maps argument errors thrown inside a tool", async () => {
    const result = await runTool("t", async () => {
      throw new ArgumentError("x", "bad");
    });
    assert.ok(result.ok === false && result.error.code === "invalid-args");
  });
});
