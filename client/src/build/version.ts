/**
 * What the loading screen and the main menu say this build is: "v0.3.123 · 2026-12-26 17:40 UTC".
 * One text for every player, whatever their time zone, so a report that quotes it names one build.
 *
 * `version` is the root `package.json`'s. Its last number is replaced by `release`, the number of the
 * workflow run that made the build, which goes up by itself with every publish. Run by `vite.config.ts`.
 */
export function versionLabel(version: string, release: string | undefined, builtAt: Date): string {
  const number = release ? version.replace(/\d+$/, release) : version;
  return `v${number} · ${builtAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
