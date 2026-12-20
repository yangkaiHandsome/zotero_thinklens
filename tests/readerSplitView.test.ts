import { describe, expect, it } from "vitest";
import { config } from "../src/config";
import {
  computeScrollAnchor,
  computeTargetScrollTop,
  pickDominantPage,
  type PageRectMetrics,
} from "../src/ui/readerSplitView";

const equalPages: PageRectMetrics[] = [
  { pageNumber: 1, top: 10, height: 1000 },
  { pageNumber: 2, top: 1020, height: 1000 },
  { pageNumber: 3, top: 2030, height: 1000 },
];

describe("continuous split-view scroll mapping", () => {
  it("maps scroll positions across pages and gaps continuously in 1:1 layout mode", () => {
    // Top of document (before page 1)
    const atZero = computeScrollAnchor(0, equalPages);
    expect(atZero).toEqual({ kind: "before-first", pageNumber: 1, fraction: 0 });
    expect(computeTargetScrollTop(atZero!, equalPages, 2400)).toBe(0);

    // Bottom edge of page 1 peeking into page 2 (scrollTop = 910)
    const crossing = computeScrollAnchor(910, equalPages);
    expect(crossing).toEqual({ kind: "page", pageNumber: 1, fraction: 0.9 });
    expect(computeTargetScrollTop(crossing!, equalPages, 2400)).toBe(910);

    // Middle of gap between page 1 (bottom 1010) and page 2 (top 1020)
    const inGap = computeScrollAnchor(1015, equalPages);
    expect(inGap).toEqual({
      kind: "gap",
      pageNumber: 1,
      nextPageNumber: 2,
      fraction: 0.5,
    });
    expect(computeTargetScrollTop(inGap!, equalPages, 2400)).toBe(1015);

    // Inside page 2
    const inPage2 = computeScrollAnchor(1520, equalPages);
    expect(inPage2).toEqual({ kind: "page", pageNumber: 2, fraction: 0.5 });
    expect(computeTargetScrollTop(inPage2!, equalPages, 2400)).toBe(1520);
  });

  it("maps smoothly between pages with different heights (e.g. text mode)", () => {
    const rightTextPages: PageRectMetrics[] = [
      { pageNumber: 1, top: 12, height: 800 },
      { pageNumber: 2, top: 828, height: 1200 },
      { pageNumber: 3, top: 2044, height: 600 },
    ];

    // Halfway down page 1 on left -> halfway down page 1 on right
    const anchor1 = computeScrollAnchor(510, equalPages)!;
    expect(computeTargetScrollTop(anchor1, rightTextPages, 2000)).toBe(412);

    // Halfway across gap between page 1 and 2 on left -> halfway across right 16px gap
    const gapAnchor = computeScrollAnchor(1015, equalPages)!;
    expect(computeTargetScrollTop(gapAnchor, rightTextPages, 2000)).toBe(820);

    // Reverse: 25% into page 2 on right -> 25% into page 2 on left
    const reverseAnchor = computeScrollAnchor(828 + 300, rightTextPages)!;
    expect(computeTargetScrollTop(reverseAnchor, equalPages, 2400)).toBe(1270);
  });

  it("clamps to targetMaxScroll when source is at bottom", () => {
    const anchor = computeScrollAnchor(2300, equalPages)!;
    expect(computeTargetScrollTop(anchor, equalPages, 2150, true)).toBe(2150);
    expect(computeTargetScrollTop(anchor, equalPages, 0, true)).toBe(0);
  });

  it("handles empty page lists gracefully", () => {
    expect(computeScrollAnchor(100, [])).toBeNull();
    expect(
      computeTargetScrollTop({ kind: "page", pageNumber: 1, fraction: 0.5 }, [], 500),
    ).toBe(0);
    expect(pickDominantPage(0, 600, [])).toBeNull();
  });

  it("picks the dominant visible page when scrolling continuously across boundaries", () => {
    // Viewport [0..600]: mostly page 1
    expect(pickDominantPage(0, 600, equalPages)).toBe(1);
    // Viewport [600..1200]: page 1 has [600..1010] (410px), page 2 has [1020..1200] (180px)
    expect(pickDominantPage(600, 600, equalPages)).toBe(1);
    // Viewport [800..1400]: page 1 has [800..1010] (210px), page 2 has [1020..1400] (380px)
    expect(pickDominantPage(800, 600, equalPages)).toBe(2);
    // Viewport [1700..2300]: page 2 has [1700..2020] (320px), page 3 has [2030..2300] (270px)
    expect(pickDominantPage(1700, 600, equalPages)).toBe(2);
    // Viewport [1900..2500]: page 2 has [1900..2020] (120px), page 3 has [2030..2500] (470px)
    expect(pickDominantPage(1900, 600, equalPages)).toBe(3);
  });
});

describe("reader feedback URL builder", () => {
  it("targets /projects with non-sensitive reader context parameters", () => {
    const url = new URL(
      config.getFeedbackUrl({
        source: "zotero_reader_error",
        expectedUserId: "user-42",
        pluginVersion: "1.0.0",
        zoteroVersion: "10.0.11",
        page: 3,
        mode: "layout",
      }),
    );

    expect(url.origin).toBe("https://thinklens.cn");
    expect(url.pathname).toBe("/projects");
    expect(url.searchParams.get("zotero_user")).toBe("user-42");
    expect(url.searchParams.get("feedback")).toBe("1");
    expect(url.searchParams.get("source")).toBe("zotero_reader_error");
    expect(url.searchParams.get("plugin")).toBe("1.0.0");
    expect(url.searchParams.get("zotero")).toBe("10.0.11");
    expect(url.searchParams.get("page")).toBe("3");
    expect(url.searchParams.get("mode")).toBe("layout");
  });

  it("omits empty user id, unknown Zotero version, and invalid page numbers", () => {
    const url = new URL(
      config.getFeedbackUrl({
        source: "zotero_reader",
        zoteroVersion: "unknown",
        page: 0,
      }),
    );

    expect(url.pathname).toBe("/projects");
    expect(url.searchParams.has("zotero_user")).toBe(false);
    expect(url.searchParams.has("zotero")).toBe(false);
    expect(url.searchParams.has("page")).toBe(false);
    expect(url.searchParams.get("feedback")).toBe("1");
    expect(url.searchParams.get("source")).toBe("zotero_reader");
  });
});
