/**
 * Drops the comments inside stylesheets that live in template literals.
 *
 * The HUD and the screens keep their CSS in TypeScript, and a minifier treats a
 * template literal as data: every comment in it reaches the player. They came to
 * 20 kB gzip, a twelfth of the first-party bundle. Run by `vite.config.ts` on
 * production builds only, so the comments stay where they are useful.
 */

interface Quasi {
  start: number;
  end: number;
}

const COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * `code` without them, or `null` when there was nothing to drop. `parse` is
 * Rollup's: going through the syntax tree is what keeps this off ordinary
 * strings and code, where `/*` can be a glob or a comment the build relies on.
 */
export function stripStylesheetComments(code: string, parse: (code: string) => unknown): string | null {
  if (!code.includes("/*")) return null;
  let out = "";
  let at = 0;
  for (const { start, end } of quasisOf(parse(code))) {
    const text = code.slice(start, end);
    // Only text with rules in it: a template can also spell a path pattern.
    // Either brace will do, since an interpolation can fall inside a rule.
    if (!/[{}]/.test(text)) continue;
    // Line breaks survive, so a source map stays right to the line.
    out += code.slice(at, start) + text.replace(COMMENT, (comment) => comment.replace(/[^\n]+/g, ""));
    at = end;
  }
  out += code.slice(at);
  return out === code ? null : out;
}

/** The literal parts of every template in the tree, in source order. */
function quasisOf(root: unknown): Quasi[] {
  const found: Quasi[] = [];
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    if ((node as { type?: unknown }).type === "TemplateElement") found.push(node as Quasi);
    else for (const child of Object.values(node)) visit(child);
  };
  visit(root);
  return found.sort((a, b) => a.start - b.start);
}
