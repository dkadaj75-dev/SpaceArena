import { afterEach, describe, expect, it, vi } from "vitest";
import { buildId } from "./diagStrip.js";
import { loadContentJson } from "./contentLoader.js";

afterEach(() => void vi.unstubAllGlobals());

describe("loadContentJson", () => {
  it("asks for the file by build, so that no other build's copy can answer", async () => {
    const fetched = vi.fn(async (_url: string) => new Response('{"id":"x"}'));
    vi.stubGlobal("fetch", fetched);
    expect(await loadContentJson("tutorials/solo.json")).toEqual({ id: "x" });
    expect(fetched.mock.calls).toEqual([[`/content/tutorials/solo.json?v=${buildId()}`]]);
  });

  it("says which file is missing", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    await expect(loadContentJson("a.json")).rejects.toThrow("HTTP 404 for a.json");
  });
});
