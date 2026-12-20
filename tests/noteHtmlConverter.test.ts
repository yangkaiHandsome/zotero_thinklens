import { describe, expect, it } from "vitest";
import {
  detectThinkLensNoteAnchor,
  normalizeNoteHtmlForDiff,
  renderAnnotationsNoteHtml,
  renderKnowledgeCardsNoteHtml,
  sanitizeHtmlForZoteroNote,
} from "../src/sync/noteHtmlConverter";
import type { SyncPayload } from "../src/types";

const samplePayload: SyncPayload = {
  unchanged: false,
  knowledge_unchanged: false,
  annotations_unchanged: false,
  sync_version: "sync-v1",
  knowledge_version: "kp-hash-001",
  annotations_version: "ann-hash-001",
  latest_updated_at: "2026-12-19T12:00:00Z",
  project: {
    id: "proj-1234",
    name: "Attention Is All You Need <script>alert(1)</script>",
    reading_status: "intensive",
    last_read_page: 8,
    page_count: 15,
    reader_url: "https://thinklens.cn/reader/proj-1234",
    workspace_url: "https://thinklens.cn/workspace/proj-1234",
    knowledge_page_count: 2,
    annotation_count: 2,
    updated_at: "2026-12-19T12:00:00Z",
  },
  pages: [
    {
      id: "kp-1",
      index: 1,
      title: "Self-Attention 核心机制",
      html: `
        <style>.evil { color: red; }</style>
        <script>alert("xss")</script>
        <section class="card" onclick="steal()">
          <h1>架构概览</h1>
          <p>公式：<code>Attention(Q, K, V) = softmax(QK^T / sqrt(d_k))V</code></p>
          <table><thead><tr><th colspan="2">对比</th></tr></thead><tbody><tr><td>RNN</td><td>O(n)</td></tr></tbody></table>
          <a href="javascript:alert(1)">恶意链接</a>
          <a href="https://arxiv.org/abs/1706.03762" onclick="evil()">arXiv 原文</a>
          <svg><circle cx="10" cy="10" r="5"/></svg>
        </section>
      `,
      updated_at: "2026-12-19T12:00:00Z",
    },
  ],
  annotations: [
    {
      id: "a2",
      page_number: 5,
      target: "translation",
      type: "underline",
      color: "#4CAF50",
      text: "多头注意力允许模型关注不同子空间的信息",
      note: "重要设计直觉",
      tags: ["架构", "核心"],
      updated_at: "2026-12-19T12:00:00Z",
    },
    {
      id: "a1",
      page_number: 2,
      target: "original",
      type: "highlight",
      color: "#FFEB3B",
      text: "Scaled Dot-Product Attention",
      note: "除以 sqrt(d_k) 防止梯度消失",
      tags: ["公式"],
      updated_at: "2026-12-19T11:00:00Z",
    },
  ],
};

describe("noteHtmlConverter", () => {
  it("strips scripts, styles, event handlers, and javascript: URIs while keeping safe semantics", () => {
    const clean = sanitizeHtmlForZoteroNote(samplePayload.pages[0].html);

    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain('class="card"');
    // h1 inside card is demoted to h3
    expect(clean).toContain("<h3>架构概览</h3>");
    // safe table & colspan kept
    expect(clean).toContain('<th colspan="2">对比</th>');
    // safe https link preserved
    expect(clean).toContain('<a href="https://arxiv.org/abs/1706.03762">arXiv 原文</a>');
    // unsafe link href stripped
    expect(clean).toContain("<a>恶意链接</a>");
    // inline SVG converted to clean placeholder
    expect(clean).toContain("[交互图表请在 ThinkLens 中查看]");
  });

  it("renders knowledge cards note with escaped title and dual anchors", () => {
    const html = renderKnowledgeCardsNoteHtml(samplePayload, "2026-12-19T12:30:00Z");

    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<h2>1. Self-Attention 核心机制</h2>");
    expect(html).toContain('href="https://thinklens.cn/workspace/proj-1234"');

    const anchor = detectThinkLensNoteAnchor(html);
    expect(anchor).toEqual({
      kind: "knowledge",
      projectId: "proj-1234",
      version: "kp-hash-001",
    });
  });

  it("still detects note anchor after ProseMirror strips data-* attributes", () => {
    const html = renderKnowledgeCardsNoteHtml(samplePayload, "2026-12-19T12:30:00Z");
    const prosemirrorStripped = html.replace(/\sdata-[a-z-]+="[^"]*"/g, "");

    const anchor = detectThinkLensNoteAnchor(prosemirrorStripped);
    expect(anchor).toEqual({
      kind: "knowledge",
      projectId: "proj-1234",
    });
  });

  it("renders annotations grouped in ascending page order with target labels and tags", () => {
    const html = renderAnnotationsNoteHtml(samplePayload, "2026-12-19T12:30:00Z");

    const p2Idx = html.indexOf("<h2>第 2 页</h2>");
    const p5Idx = html.indexOf("<h2>第 5 页</h2>");
    expect(p2Idx).toBeGreaterThan(-1);
    expect(p5Idx).toBeGreaterThan(p2Idx);
    expect(html).toContain("[原文] 高亮");
    expect(html).toContain("[译文] 下划线");
    expect(html).toContain("#公式");
    expect(html).toContain("#架构");

    expect(detectThinkLensNoteAnchor(html)).toEqual({
      kind: "annotations",
      projectId: "proj-1234",
      version: "ann-hash-001",
    });
  });

  it("normalizes benign whitespace differences for user-edit detection", () => {
    const a = normalizeNoteHtmlForDiff("<h1>Title</h1>\n  <p>Hello   world</p>");
    const b = normalizeNoteHtmlForDiff("<h1>Title</h1><p>Hello world</p>");
    expect(a).toBe(b);
  });
});
