import { describe, expect, it } from "vitest";
import {
  extractArxivId,
  extractOaCandidateUrl,
  extractPaperMetadataFromFields,
  normalizeDoi,
  parsePublicationYear,
} from "../src/sync/metadataExtractor";

describe("metadataExtractor", () => {
  it("normalizes DOIs from raw values, URLs, and Extra strings", () => {
    expect(normalizeDoi("https://doi.org/10.48550/arXiv.1706.03762.")).toBe(
      "10.48550/arXiv.1706.03762",
    );
    expect(normalizeDoi("DOI: 10.1145/3292500.3330701)")).toBe("10.1145/3292500.3330701");
    expect(normalizeDoi("not a doi")).toBeUndefined();
  });

  it("extracts arXiv IDs from URLs, Extra fields, and arXiv DOIs", () => {
    expect(extractArxivId("https://arxiv.org/abs/2307.09288v2")).toBe("2307.09288");
    expect(extractArxivId("arXiv: 1706.03762v7")).toBe("1706.03762");
    expect(extractArxivId("10.48550/arXiv.2401.01234")).toBe("2401.01234");
    expect(extractArxivId("https://example.com/1234.5678")).toBeUndefined();
  });

  it("parses valid publication years", () => {
    expect(parsePublicationYear("2017-06-12")).toBe(2017);
    expect(parsePublicationYear("June 2024")).toBe(2024);
    expect(parsePublicationYear("no year")).toBeUndefined();
  });

  it("extracts rich PaperMetadata and excludes ThinkLens internal tags", () => {
    const meta = extractPaperMetadataFromFields({
      title: "Attention Is All You Need",
      creators: [
        { firstName: "Ashish", lastName: "Vaswani", creatorType: "author" },
        { name: "Noam Shazeer", creatorType: "author" },
        { firstName: "Editor", lastName: "Ignored", creatorType: "editor" },
      ],
      date: "2017-12-04",
      proceedingsTitle: "NeurIPS 2017",
      extra: "arXiv:1706.03762\nDOI: 10.48550/arXiv.1706.03762",
      tags: [{ tag: "Transformer" }, { tag: "transformer" }, { tag: "ThinkLens" }, { tag: "ThinkLens/已读" }, { tag: "NLP" }],
      abstractNote: "The dominant sequence transduction models...",
    });

    expect(meta.title).toBe("Attention Is All You Need");
    expect(meta.authors).toEqual(["Ashish Vaswani", "Noam Shazeer"]);
    expect(meta.year).toBe(2017);
    expect(meta.venue).toBe("NeurIPS 2017");
    expect(meta.doi).toBe("10.48550/arXiv.1706.03762");
    expect(meta.arxiv_id).toBe("1706.03762");
    expect(meta.keywords).toEqual(["Transformer", "NLP"]);
  });

  it("extracts OA candidate URLs with arXiv priority over DOI", () => {
    expect(
      extractOaCandidateUrl({
        url: "https://arxiv.org/abs/1706.03762",
        DOI: "10.48550/arXiv.1706.03762",
      }),
    ).toBe("https://arxiv.org/pdf/1706.03762.pdf");

    expect(
      extractOaCandidateUrl({
        url: "https://openreview.net/forum?id=abc123",
      }),
    ).toBe("https://openreview.net/forum?id=abc123");

    expect(
      extractOaCandidateUrl({
        DOI: "10.1038/s41586-021-03819-2",
      }),
    ).toBe("10.1038/s41586-021-03819-2");
  });
});
