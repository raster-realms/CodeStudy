import { describe, expect, it } from "vitest";
import { citedPath } from "../src/ai/citationPath.js";
import { renderMarkdown } from "../src/ai/panel/markdown.js";

describe("file references in answers", () => {
  it("clean up the path as the AI wrote it", () => {
    const root = "C:\\Users\\me\\game";
    expect(citedPath("engine/algo/sorting.h", root)).toBe("engine/algo/sorting.h");
    expect(citedPath("engine\\algo\\sorting.h", root)).toBe("engine/algo/sorting.h");
    expect(citedPath("./sorting.h", root)).toBe("sorting.h");
    expect(citedPath("…/14_build.inl", root)).toBe("14_build.inl");
    expect(citedPath(".../14_build.inl", root)).toBe("14_build.inl");
    expect(citedPath("C:\\Users\\me\\game\\world\\routes.h", root)).toBe("world/routes.h");
    expect(citedPath("c:/users/me/game/world/routes.h", root)).toBe("world/routes.h");
    expect(citedPath("/elsewhere/routes.h", "/home/me/game")).toBe("/elsewhere/routes.h");
  });

  it("become links, short and shortened ones too", () => {
    const html = renderMarkdown("See `sorting.h:16`, `engine/algo/sorting.h:84-87` and `…/14_build.inl:47`, not `x + y`.");
    expect(html).toContain('data-open="sorting.h:16"');
    expect(html).toContain('data-open="engine/algo/sorting.h:84"');
    expect(html).toContain('data-open="…/14_build.inl:47"');
    expect(html.match(/class="cite"/g)).toHaveLength(3);
  });
});
