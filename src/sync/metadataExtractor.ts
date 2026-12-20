import type { PaperMetadata } from "../types";

export interface RawBibliographicFields {
  title?: string;
  creators?: Array<{
    firstName?: string;
    lastName?: string;
    name?: string;
    creatorType?: string;
  }>;
  date?: string;
  publicationTitle?: string;
  proceedingsTitle?: string;
  bookTitle?: string;
  conferenceName?: string;
  university?: string;
  DOI?: string;
  url?: string;
  extra?: string;
  abstractNote?: string;
  tags?: Array<{ tag?: string } | string>;
}

const ARXIV_ID_RE =
  /(?:arxiv\.org\/(?:abs|pdf|html)\/|arxiv\s*:\s*)([a-z-]+(?:\.[a-z-]+)?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i;
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

export function normalizeDoi(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  cleaned = cleaned.replace(/^doi\s*:\s*/i, "");
  cleaned = cleaned.replace(/[.,;)\]]+$/, "");
  const m = cleaned.match(DOI_RE);
  return m ? m[1] : undefined;
}

export function extractArxivId(input?: string | null): string | undefined {
  if (!input) return undefined;
  const m = input.match(ARXIV_ID_RE);
  if (m) return m[1];
  // arXiv DOI format: 10.48550/arXiv.1706.03762
  const doiArxiv = input.match(/10\.48550\/arxiv\.(\d{4}\.\d{4,5})(?:v\d+)?/i);
  return doiArxiv ? doiArxiv[1] : undefined;
}

export function parsePublicationYear(dateStr?: string | null): number | undefined {
  if (!dateStr) return undefined;
  const m = dateStr.match(/\b(19\d{2}|20\d{2}|21\d{2})\b/);
  if (!m) return undefined;
  const year = Number(m[1]);
  return year >= 1900 && year <= 2100 ? year : undefined;
}

export function extractPaperMetadataFromFields(fields: RawBibliographicFields): PaperMetadata {
  const meta: PaperMetadata = {};

  const title = (fields.title || "").trim();
  if (title) meta.title = title;

  if (Array.isArray(fields.creators) && fields.creators.length > 0) {
    const authors: string[] = [];
    for (const c of fields.creators) {
      if (c.creatorType && !["author", "presenter", "inventor"].includes(c.creatorType)) {
        continue;
      }
      const fullName = c.name
        ? c.name.trim()
        : [c.firstName?.trim(), c.lastName?.trim()].filter(Boolean).join(" ").trim();
      if (fullName) authors.push(fullName);
    }
    if (authors.length > 0) meta.authors = authors;
  }

  const year = parsePublicationYear(fields.date);
  if (year !== undefined) meta.year = year;

  const venue = (
    fields.publicationTitle ||
    fields.proceedingsTitle ||
    fields.conferenceName ||
    fields.bookTitle ||
    fields.university ||
    ""
  ).trim();
  if (venue) meta.venue = venue;

  const extra = fields.extra || "";
  const url = fields.url || "";

  const doi = normalizeDoi(fields.DOI) || normalizeDoi(extra) || normalizeDoi(url);
  if (doi) meta.doi = doi;

  const arxivId = extractArxivId(url) || extractArxivId(extra) || extractArxivId(doi);
  if (arxivId) meta.arxiv_id = arxivId;

  if (Array.isArray(fields.tags) && fields.tags.length > 0) {
    const seen = new Set<string>();
    const keywords: string[] = [];
    for (const t of fields.tags) {
      const label = (typeof t === "string" ? t : t?.tag || "").trim();
      if (!label || label.startsWith("ThinkLens")) continue;
      const lower = label.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        keywords.push(label);
      }
    }
    if (keywords.length > 0) meta.keywords = keywords.slice(0, 20);
  }

  const abstractText = (fields.abstractNote || "").trim();
  if (abstractText) meta.abstract = abstractText.slice(0, 2000);

  return meta;
}

export function extractOaCandidateUrl(fields: RawBibliographicFields): string | null {
  const meta = extractPaperMetadataFromFields(fields);
  if (meta.arxiv_id) {
    return `https://arxiv.org/pdf/${meta.arxiv_id}.pdf`;
  }
  const url = (fields.url || "").trim();
  if (/^https?:\/\//i.test(url)) {
    const lower = url.toLowerCase();
    if (
      lower.endsWith(".pdf") ||
      lower.includes("arxiv.org/") ||
      lower.includes("openreview.net/") ||
      lower.includes("aclanthology.org/") ||
      lower.includes("proceedings.mlr.press/") ||
      lower.includes("proceedings.neurips.cc/") ||
      lower.includes("openaccess.thecvf.com/") ||
      lower.includes("biorxiv.org/") ||
      lower.includes("medrxiv.org/") ||
      lower.includes("pmc.ncbi.nlm.nih.gov/")
    ) {
      return url;
    }
  }
  if (meta.doi) {
    return meta.doi;
  }
  return null;
}

export function extractFieldsFromZoteroItem(item: Zotero.Item): RawBibliographicFields {
  const safeGet = (field: string): string => {
    try {
      return String(item.getField(field as any) || "");
    } catch {
      return "";
    }
  };
  let creators: RawBibliographicFields["creators"] = [];
  try {
    creators = (item.getCreators() || []).map((c: any) => ({
      firstName: c.firstName,
      lastName: c.lastName,
      name: c.name,
      creatorType:
        typeof c.creatorTypeID === "number"
          ? Zotero.CreatorTypes.getName(c.creatorTypeID) || undefined
          : c.creatorType,
    }));
  } catch {
    creators = [];
  }
  let tags: Array<{ tag: string }> = [];
  try {
    tags = (item.getTags() || []).map((t: any) => ({ tag: String(t.tag || "") }));
  } catch {
    tags = [];
  }

  return {
    title: safeGet("title"),
    creators,
    date: safeGet("date"),
    publicationTitle: safeGet("publicationTitle"),
    proceedingsTitle: safeGet("proceedingsTitle"),
    bookTitle: safeGet("bookTitle"),
    conferenceName: safeGet("conferenceName"),
    university: safeGet("university"),
    DOI: safeGet("DOI"),
    url: safeGet("url"),
    extra: safeGet("extra"),
    abstractNote: safeGet("abstractNote"),
    tags,
  };
}

export function extractMetadataFromZoteroItem(item: Zotero.Item): {
  metadata: PaperMetadata;
  oaUrl: string | null;
} {
  const fields = extractFieldsFromZoteroItem(item);
  return {
    metadata: extractPaperMetadataFromFields(fields),
    oaUrl: extractOaCandidateUrl(fields),
  };
}

export function getCollectionPath(collection: Zotero.Collection): string[] {
  const parts: string[] = [];
  let current: Zotero.Collection | null | undefined = collection;
  const visited = new Set<number>();

  while (current && !visited.has(current.id) && parts.length < 8) {
    visited.add(current.id);
    const name = String(current.name || "").trim();
    if (name) {
      parts.unshift(name.slice(0, 100));
    }
    if (current.parentID) {
      current = Zotero.Collections.get(current.parentID) || null;
    } else {
      current = null;
    }
  }
  return parts;
}

export function getItemCollectionPaths(item: Zotero.Item): Array<{ id: number; path: string[] }> {
  try {
    const colIds: number[] = item.getCollections() || [];
    const results: Array<{ id: number; path: string[] }> = [];
    for (const id of colIds) {
      const col = Zotero.Collections.get(id);
      if (!col) continue;
      const path = getCollectionPath(col);
      if (path.length > 0) {
        results.push({ id, path });
      }
    }
    return results;
  } catch {
    return [];
  }
}
