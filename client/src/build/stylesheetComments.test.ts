import { parseAst } from "vite";
import { describe, expect, it } from "vitest";
import { stripStylesheetComments } from "./stylesheetComments.js";

const strip = (code: string): string | null => stripStylesheetComments(code, parseAst);

describe("stripStylesheetComments", () => {
  it("drops comments from a stylesheet and keeps its rules and line count", () => {
    const code = "const css = `\n/* why\n   it is so */\n.a { color: red; /* note */ }\n`;\nconst after = 1;";
    const out = strip(code)!;
    expect(out).not.toMatch(/why|note|\/\*/);
    expect(out).toContain(".a { color: red;  }");
    expect(out.split("\n")).toHaveLength(code.split("\n").length);
  });

  it("works on both sides of an interpolation", () => {
    expect(strip("const css = `.a { /* x */ top: ${y /* kept */}px; /* z */ }`;")).toBe(
      "const css = `.a {  top: ${y /* kept */}px;  }`;",
    );
  });

  it("leaves code, plain strings and path patterns alone", () => {
    expect(strip('const a = /* @__PURE__ */ f("a/**/b { }"); const b = `src/**/x/*.ts`;')).toBeNull();
  });

  it("has nothing to say about a file with no comments", () => {
    expect(strip("const css = `.a { color: red; }`;")).toBeNull();
  });
});
