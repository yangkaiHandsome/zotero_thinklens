import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authService } from "../src/auth/authService";
import { config } from "../src/config";
import { syncIndexStore } from "../src/storage/syncIndexStore";
import { ItemPaneSectionController } from "../src/ui/itemPaneSection";
import { AUTO_TRANSLATE_ON_FLIP_ENABLED } from "../src/ui/readerSplitView";
import { createAbortController } from "../src/utils/abort";

const rootDir = path.resolve(__dirname, "..");

describe("UI & packaging regressions", () => {
  it("defaults web send view to bilingual reader (/reader)", () => {
    expect(config.getDefaultOpenView()).toBe("reader");
    const prefsJs = fs.readFileSync(path.join(rootDir, "addon", "prefs.js"), "utf8");
    expect(prefsJs).toContain('pref("extensions.thinklens.defaultOpenView", "reader")');
  });

  it("ensures pairing banner [hidden] overrides display:flex in preferences.css", () => {
    const css = fs.readFileSync(path.join(rootDir, "addon", "content", "preferences.css"), "utf8");
    expect(css).toMatch(/\.thinklens-pairing-banner\[hidden\][\s\S]*display:\s*none\s*!important/);
  });

  it("uses .tooltiptext for sidenav FTL across zh-CN, zh-TW, and en-US", () => {
    for (const locale of ["zh-CN", "zh-TW", "en-US"]) {
      const ftl = fs.readFileSync(
        path.join(rootDir, "addon", "locale", locale, "thinklens.ftl"),
        "utf8",
      );
      expect(ftl).toMatch(/thinklens-pane-sidenav\s*=\s*\n\s*\.tooltiptext\s*=\s*ThinkLens/);
      expect(ftl).not.toMatch(/thinklens-pane-sidenav\s*=\s*ThinkLens/);
    }
  });

  it("provides exact 16x16 and 20x20 SVG icons for header and sidenav", () => {
    for (const size of [16, 20]) {
      for (const theme of ["light", "dark"]) {
        const svgPath = path.join(
          rootDir,
          "addon",
          "content",
          "icons",
          `icon-${size}-${theme}.svg`,
        );
        const svg = fs.readFileSync(svgPath, "utf8");
        expect(svg).toContain(`width="${size}"`);
        expect(svg).toContain(`height="${size}"`);
      }
    }
  });

  it("does not hardcode workspace in itemPaneSection sendItemsToThinkLens calls", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "itemPaneSection.ts"), "utf8");
    expect(src).not.toContain('sendItemsToThinkLens([item], "workspace"');
  });

  it("styles itemPaneSection with scoped CSS, brand color, SVG icons, and cleanup", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "itemPaneSection.ts"), "utf8");
    expect(src).toContain('PANE_STYLE_ID = "thinklens-item-pane-style"');
    expect(src).toContain("#0a85a3");
    expect(src).toContain('createElementNS(SVG_NS, tag)');
    expect(src).toContain("getElementById(PANE_STYLE_ID)?.remove()");
    expect(src).not.toContain("innerHTML");
  });

  it("awaits both _waitForReader and _initPromise before opening split view", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "itemPaneSection.ts"), "utf8");
    expect(src).toContain("await reader._waitForReader();");
    expect(src).toContain("await reader._initPromise;");
    expect(src).not.toContain("else if (reader._initPromise)");
  });

  it("uses primary-view DOM fallback and avoids collapsing reader body in split view", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "readerSplitView.ts"), "utf8");
    expect(src).toContain('uiDoc.querySelector("#primary-view, .primary-view")');
    expect(src).toContain("const isRootParent = parentEl === uiDoc.body || parentEl === uiDoc.documentElement;");
    expect(src).toContain("if (!isRootParent && (!parentStyle || parentStyle.position === \"static\"))");
  });

  it("mounts a shared top bar so left PDF and right translation start at the same Y origin", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "readerSplitView.ts"), "utf8");
    expect(src).toContain('TOPBAR_CLASS = "thinklens-split-topbar"');
    expect(src).toContain("splitContainer.prepend(topBar);");
    expect(src).toContain("topBarHost.style.paddingTop = `${h}px`;");
    expect(src).toContain("topBarResizeObserver?.disconnect();");
    expect(src).toContain("topBar.remove();");
  });

  it("gates auto-translate on flip behind a disabled feature flag", () => {
    expect(AUTO_TRANSLATE_ON_FLIP_ENABLED).toBe(false);
    const src = fs.readFileSync(path.join(rootDir, "src", "ui", "readerSplitView.ts"), "utf8");
    expect(src).toContain("if (AUTO_TRANSLATE_ON_FLIP_ENABLED)");
    expect(src).toContain("AUTO_TRANSLATE_ON_FLIP_ENABLED && autoTranslateOnFlip");
    expect(src).not.toContain("allowAutoTranslate && autoTranslateOnFlip");
    expect(src).not.toContain("autoLabel, sendWebBtn");
  });

  it("refreshes all active item pane sections on auth state changes in addon.ts", () => {
    const src = fs.readFileSync(path.join(rootDir, "src", "addon.ts"), "utf8");
    expect(src).toMatch(/authService\.subscribe\([\s\S]*itemPaneSection\.refreshActivePanels\(\)/);
  });

  it("injects AbortController and XMLHttpRequest in bootstrap.js and falls back safely without globals", () => {
    const bootstrap = fs.readFileSync(path.join(rootDir, "addon", "bootstrap.js"), "utf8");
    expect(bootstrap).toContain("sandbox.AbortController");
    expect(bootstrap).toContain("sandbox.XMLHttpRequest");

    const origAbort = globalThis.AbortController;
    const origZotero = (globalThis as any).Zotero;
    try {
      (globalThis as any).AbortController = undefined;
      (globalThis as any).Zotero = { getMainWindow: () => ({}) };
      const controller = createAbortController();
      let fired = 0;
      controller.signal.addEventListener("abort", () => {
        fired += 1;
      }, { once: true });
      controller.abort();
      controller.abort();
      expect(controller.signal.aborted).toBe(true);
      expect(fired).toBe(1);
    } finally {
      globalThis.AbortController = origAbort;
      (globalThis as any).Zotero = origZotero;
    }
  });
});

interface FakeElement {
  tagName: string;
  id: string;
  className: string;
  type: string;
  disabled: boolean;
  title: string;
  src?: string;
  alt?: string;
  isConnected: boolean;
  style: Record<string, string>;
  children: FakeElement[];
  listeners: Record<string, Array<(e: any) => void>>;
  _text: string;
  textContent: string;
  setAttribute(k: string, v: string): void;
  appendChild(child: FakeElement): FakeElement;
  append(...children: FakeElement[]): void;
  addEventListener(type: string, fn: (e: any) => void): void;
  click(): void;
  remove(): void;
}

function makeFakeElement(tag: string): FakeElement {
  const el: FakeElement = {
    tagName: tag,
    id: "",
    className: "",
    type: "",
    disabled: false,
    title: "",
    isConnected: true,
    style: {},
    children: [],
    listeners: {},
    _text: "",
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    },
    set textContent(val: string) {
      this._text = val;
      if (val === "") this.children = [];
    },
    setAttribute() {},
    appendChild(child: FakeElement) {
      this.children.push(child);
      return child;
    },
    append(...children: FakeElement[]) {
      this.children.push(...children);
    },
    addEventListener(type: string, fn: (e: any) => void) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
    },
    click() {
      for (const fn of this.listeners.click || []) {
        fn({ preventDefault() {}, stopPropagation() {} });
      }
    },
    remove() {
      this.isConnected = false;
    },
  };
  return el;
}

function makeFakeDocument() {
  const head = makeFakeElement("head");
  return {
    head,
    documentElement: head,
    getElementById(id: string) {
      return head.children.find((c) => c.id === id) ?? null;
    },
    createElement(tag: string) {
      return makeFakeElement(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return makeFakeElement(tag);
    },
  } as unknown as Document;
}

function findByTag(root: FakeElement, tag: string): FakeElement[] {
  const found: FakeElement[] = [];
  if (root.tagName === tag) found.push(root);
  for (const child of root.children) {
    found.push(...findByTag(child, tag));
  }
  return found;
}

function findButtons(root: FakeElement): FakeElement[] {
  return findByTag(root, "button");
}

describe("ItemPaneSectionController auth refresh", () => {
  const originalZotero = (globalThis as any).Zotero;

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as any).Zotero = originalZotero;
  });

  it("re-renders library and reader panes across unconnected, pairing, and connected states", () => {
    let registeredOptions: any = null;
    (globalThis as any).Zotero = {
      Prefs: { get: () => undefined },
      ItemPaneManager: {
        registerSection(opts: any) {
          registeredOptions = opts;
          return "thinklens-item-pane-section";
        },
        unregisterSection() {},
      },
      Items: {
        get() {
          return null;
        },
      },
      getMainWindow() {
        return {};
      },
      getMainWindows() {
        return [];
      },
    };

    const snap = {
      connected: false,
      user: null as any,
      serverOrigin: "https://thinklens.cn",
      pairing: { active: false } as { active: boolean; userCode?: string; expiresAt?: number },
    };
    vi.spyOn(authService, "getSnapshot").mockImplementation(() => ({ ...snap }));
    const cancelSpy = vi.spyOn(authService, "cancelPairing").mockImplementation(() => {});
    const refreshStaleSpy = vi.spyOn(authService, "refreshUserStatusIfStale").mockResolvedValue(null);
    const refreshManualSpy = vi.spyOn(authService, "refreshUserStatus").mockResolvedValue(null);
    const launchURLSpy = vi.fn();
    (globalThis as any).Zotero.launchURL = launchURLSpy;
    vi.spyOn(syncIndexStore, "getForItem").mockReturnValue(null);

    const controller = new ItemPaneSectionController();
    controller.register();
    expect(registeredOptions).not.toBeNull();

    const doc = makeFakeDocument();
    const libBody = makeFakeElement("div");
    const readerBody = makeFakeElement("div");
    const item = {
      id: 1,
      libraryID: 1,
      key: "ITEM1",
      parentID: null,
      isRegularItem: () => true,
      isAttachment: () => false,
    } as unknown as Zotero.Item;

    registeredOptions.onRender({ doc, body: libBody, item, tabType: "library" });
    registeredOptions.onRender({ doc, body: readerBody, item, tabType: "reader" });
    expect(libBody.textContent).toContain("连接 ThinkLens");
    expect(readerBody.textContent).toContain("免登录试译还剩 3 页");

    // Pairing state shows waiting UI and cancel button
    snap.pairing = { active: true, userCode: "ABCD-1234", expiresAt: Date.now() + 60_000 };
    controller.refreshActivePanels();
    expect(libBody.textContent).toContain("ABCD-1234");
    expect(readerBody.textContent).toContain("ABCD-1234");

    const libButtonsPairing = findButtons(libBody);
    const waitBtn = libButtonsPairing.find((b) => b.textContent === "等待浏览器授权…");
    const cancelBtn = libButtonsPairing.find((b) => b.textContent === "取消等待");
    expect(waitBtn?.disabled).toBe(true);
    expect(cancelBtn).toBeDefined();
    cancelBtn?.click();
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // Connected state automatically refreshes library pane out of "连接 ThinkLens"
    snap.pairing = { active: false };
    snap.connected = true;
    snap.user = {
      id: "u1",
      display_name: "阿凯",
      username: "sampleuser",
      avatar_url: "/static/avatars/akai.png",
      subscription_tier: "free",
      credits_used: 0,
      credits_limit: 10000,
      credits_remaining: 10000,
    };
    controller.refreshActivePanels();
    expect(libBody.textContent).not.toContain("连接 ThinkLens");
    expect(libBody.textContent).not.toContain("本地 1:1 对照翻译");
    expect(libBody.textContent).toContain("开始对照翻译");
    expect(libBody.textContent).toContain("发送到 ThinkLens 网页端");
    expect(libBody.textContent).toContain("尚未上传 · 解锁批注、记笔记、导出与 AI 对话");
    expect(libBody.textContent).toContain("阿凯");
    expect(libBody.textContent).toContain("@sampleuser");
    expect(libBody.textContent).toContain("Free");
    expect(libBody.textContent).toContain("剩余 100%");
    expect(libBody.textContent).toContain("升级订阅 →");
    expect(readerBody.textContent).not.toContain("连接 ThinkLens");
    expect(readerBody.textContent).toContain("正在等待 PDF 阅读器加载当前页…");
    expect(refreshStaleSpy).toHaveBeenCalled();

    const unlinkedAvatars = findByTag(libBody, "img");
    expect(unlinkedAvatars).toHaveLength(1);
    expect(unlinkedAvatars[0].src).toBe("https://thinklens.cn/static/avatars/akai.png");
    expect(unlinkedAvatars[0].style.display).toBe("none");
    for (const fn of unlinkedAvatars[0].listeners.load || []) fn({});
    expect(unlinkedAvatars[0].style.display).toBe("block");
    for (const fn of unlinkedAvatars[0].listeners.error || []) fn({});
    expect(unlinkedAvatars[0].isConnected).toBe(false);

    // Free user upgrade link opens /projects with zotero_user safety param; manual refresh calls refreshUserStatus
    const unlinkedButtons = findButtons(libBody);
    const upgradeBtn = unlinkedButtons.find((b) => b.textContent === "升级订阅 →");
    const refreshBtn = unlinkedButtons.find((b) => b.title === "刷新会员与额度");
    expect(upgradeBtn).toBeDefined();
    expect(refreshBtn).toBeDefined();
    upgradeBtn?.click();
    expect(launchURLSpy).toHaveBeenCalledWith("https://thinklens.cn/projects?zotero_user=u1");
    refreshBtn?.click();
    expect(refreshManualSpy).toHaveBeenCalledTimes(1);

    // Linked library item pane keeps reader/pull/unlink actions and omits Knowledge Workspace button
    snap.user = {
      ...snap.user,
      subscription_tier: "free",
      credits_used: 2500,
      credits_limit: 10000,
      credits_remaining: 7500,
    };
    vi.spyOn(syncIndexStore, "getForItem").mockReturnValue({
      serverOrigin: "https://thinklens.cn",
      userId: "u1",
      libraryID: 1,
      libraryKey: "lib-1",
      itemKey: "ITEM1",
      attachmentKey: "ATT1",
      projectId: "proj-1",
      readingStatus: "reading",
      lastReadPage: 11,
      pageCount: 11,
      knowledgePageCount: 0,
      annotationCount: 0,
      updatedAt: "2026-12-20T00:00:00.000Z",
    } as any);
    controller.refreshActivePanels();
    const linkedButtons = findButtons(libBody);
    const webReaderBtn = linkedButtons.find((b) => b.textContent === "网页阅读器");
    expect(libBody.textContent).toContain("开始对照翻译");
    expect(libBody.textContent).not.toContain("本地 1:1 对照翻译");
    expect(libBody.textContent).toContain("网页阅读器");
    expect(libBody.textContent).toContain("拉取知识卡片与批注");
    expect(libBody.textContent).toContain("解除云端关联");
    expect(libBody.textContent).toContain("Free");
    expect(libBody.textContent).toContain("剩余 75%");
    expect(libBody.textContent).toContain("升级订阅 →");
    expect(libBody.textContent).not.toContain("知识工作台");
    expect(webReaderBtn?.className).toContain("tl-ip-btn--block");

    // Unsafe avatar URLs are ignored in favor of monogram initial fallback
    snap.user = {
      ...snap.user,
      avatar_url: "javascript:alert(1)",
    };
    controller.refreshActivePanels();
    expect(findByTag(libBody, "img")).toHaveLength(0);
    expect(libBody.textContent).toContain("阿凯");

    // Plus hides upgrade entry and displays concise tier + percentage
    snap.user = {
      ...snap.user,
      subscription_tier: "plus",
      credits_used: 6000,
      credits_limit: 10000,
      credits_remaining: 4000,
    };
    controller.refreshActivePanels();
    expect(libBody.textContent).toContain("Plus");
    expect(libBody.textContent).toContain("剩余 40%");
    expect(libBody.textContent).not.toContain("升级订阅 →");

    // Pro with null limit displays unlimited without inventing a fallback cap
    snap.user = {
      ...snap.user,
      subscription_tier: "pro",
      credits_used: 1200,
      credits_limit: null,
      credits_remaining: null,
    };
    controller.refreshActivePanels();
    expect(libBody.textContent).toContain("Pro");
    expect(libBody.textContent).toContain("不限量");
    expect(libBody.textContent).not.toContain("升级订阅 →");

    // Destroyed body is no longer updated
    registeredOptions.onDestroy({ body: libBody });
    snap.connected = false;
    snap.user = null;
    controller.refreshActivePanels();
    expect(libBody.textContent).toContain("开始对照翻译");
    expect(readerBody.textContent).toContain("免登录试译还剩 3 页");
  });
});
