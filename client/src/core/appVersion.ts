declare const __APP_VERSION__: string;

/** This build, as the loading screen and the main menu show it. Made by `src/build/version.ts`. */
export function appVersion(): string {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
}
