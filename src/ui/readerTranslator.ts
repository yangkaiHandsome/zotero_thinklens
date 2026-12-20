import { ADDON_ID } from "../config";
import { translateSelectionStateless } from "../sync/translateService";
import { logger } from "../utils/logger";
import { readerSplitView } from "./readerSplitView";

const TOOLBAR_BTN_CLASS = "thinklens-reader-toolbar-btn";

function copyText(text: string): boolean {
  try {
    const classes = Components.classes as Record<string, any>;
    const interfaces = Components.interfaces as Record<string, any>;
    const helper = classes["@mozilla.org/widget/clipboardhelper;1"].getService(
      interfaces.nsIClipboardHelper,
    );
    helper.copyString(text);
    return true;
  } catch {
    return false;
  }
}

export class ReaderTranslatorController {
  private registered = false;
  private onOpenPanel?: (reader: any) => void;

  setCallbacks(callbacks: { onOpenPanel?: (reader: any) => void }): void {
    this.onOpenPanel = callbacks.onOpenPanel;
  }

  register(): void {
    if (this.registered) return;
    const readerAPI = (Zotero as any).Reader;
    if (!readerAPI || typeof readerAPI.registerEventListener !== "function") {
      logger.warn("Zotero.Reader.registerEventListener unavailable");
      return;
    }

    try {
      // 1. Reader Toolbar shortcut button: toggles 1:1 split-view bilingual panel (fallback: right ItemPane)
      readerAPI.registerEventListener(
        "renderToolbar",
        (event: any) => {
          const { reader, doc, append } = event;
          if (!doc || typeof append !== "function") return;

          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = `toolbar-button ${TOOLBAR_BTN_CLASS}`;
          btn.title = "ThinkLens 1:1 双语分屏对照翻译（不上传整篇）";
          btn.textContent = "译";
          btn.style.cssText =
            "font-weight:700;font-size:12px;color:#0a85a3;padding:0 6px;border-radius:4px;cursor:pointer;";
          btn.addEventListener("click", (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            const toggled = readerSplitView.toggle(reader);
            if (!toggled) {
              this.openContextPane(reader);
              this.onOpenPanel?.(reader);
            }
          });
          append(btn);
        },
        ADDON_ID,
      );

      // 2. Text Selection Popup: instant stateless translate / explain with expand & copy controls
      readerAPI.registerEventListener(
        "renderTextSelectionPopup",
        (event: any) => {
          const { reader, doc, params, append } = event;
          const selectedText = String(params?.annotation?.text || "").trim();
          if (!selectedText || !doc || typeof append !== "function") return;

          const wrapper = doc.createElement("div");
          wrapper.style.cssText =
            "display:flex;flex-direction:column;gap:6px;padding-top:6px;margin-top:4px;border-top:1px solid rgba(128,128,128,0.2);min-width:260px;max-width:420px;box-sizing:border-box;";

          const btnRow = doc.createElement("div");
          btnRow.style.cssText =
            "display:flex;gap:6px;align-items:center;justify-content:space-between;flex-wrap:wrap;";

          const actionGroup = doc.createElement("div");
          actionGroup.style.cssText = "display:flex;gap:6px;align-items:center;";

          const utilGroup = doc.createElement("div");
          utilGroup.style.cssText = "display:none;gap:4px;align-items:center;";

          let expanded = false;
          let lastOutput = "";

          const resultBox = doc.createElement("div");
          resultBox.style.cssText =
            "display:none;font-size:12.5px;line-height:1.65;padding:8px 10px;border-radius:6px;background:rgba(10,133,163,0.08);max-height:220px;overflow-y:auto;white-space:pre-wrap;word-break:break-word;box-sizing:border-box;";

          const makeUtilBtn = (label: string, onClick: (btn: HTMLButtonElement) => void) => {
            const b = doc.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.style.cssText =
              "padding:2px 6px;border-radius:4px;border:1px solid rgba(128,128,128,0.32);background:transparent;color:inherit;font-size:11px;cursor:pointer;";
            b.addEventListener("click", (e: Event) => {
              e.preventDefault();
              e.stopPropagation();
              onClick(b);
            });
            return b;
          };

          const expandBtn = makeUtilBtn("展开", (b) => {
            expanded = !expanded;
            b.textContent = expanded ? "收起" : "展开";
            wrapper.style.maxWidth = expanded ? "520px" : "420px";
            resultBox.style.maxHeight = expanded ? "60vh" : "220px";
          });

          const copyBtn = makeUtilBtn("复制", (b) => {
            if (!lastOutput) return;
            if (copyText(lastOutput)) {
              b.textContent = "已复制";
              setTimeout(() => {
                b.textContent = "复制";
              }, 1400);
            }
          });

          utilGroup.append(expandBtn, copyBtn);

          const runAction = async (action: "translate" | "explain", btnEl: HTMLButtonElement) => {
            const origLabel = btnEl.textContent || "";
            btnEl.disabled = true;
            btnEl.textContent = action === "translate" ? "翻译中…" : "解释中…";
            resultBox.style.display = "block";
            utilGroup.style.display = "none";
            resultBox.textContent = "正在调用 ThinkLens 无状态翻译…";
            try {
              const attachment = reader?.itemID && Zotero.Items.get(reader.itemID);
              if (!attachment?.isAttachment()) {
                throw new Error("无法识别当前文献，请重新打开 PDF 后再试。");
              }
              const output = await translateSelectionStateless({
                attachment,
                text: selectedText,
                action,
              });
              lastOutput = output;
              resultBox.textContent = output;
              utilGroup.style.display = "flex";
            } catch (err: any) {
              lastOutput = "";
              resultBox.textContent = err?.message || "翻译失败，请检查账号连接与网络。";
            } finally {
              btnEl.disabled = false;
              btnEl.textContent = origLabel;
            }
          };

          const makePopupBtn = (label: string, action: "translate" | "explain") => {
            const b = doc.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.style.cssText =
              "padding:3px 8px;border-radius:5px;border:1px solid rgba(10,133,163,0.4);background:transparent;color:#0a85a3;font-size:11.5px;font-weight:500;cursor:pointer;";
            b.addEventListener("click", (e: Event) => {
              e.preventDefault();
              e.stopPropagation();
              void runAction(action, b);
            });
            return b;
          };

          actionGroup.appendChild(makePopupBtn("ThinkLens 翻译", "translate"));
          actionGroup.appendChild(makePopupBtn("ThinkLens 解释", "explain"));
          btnRow.appendChild(actionGroup);
          btnRow.appendChild(utilGroup);
          wrapper.appendChild(btnRow);
          wrapper.appendChild(resultBox);
          append(wrapper);
        },
        ADDON_ID,
      );

      this.registered = true;
    } catch (err) {
      logger.error("Failed to register Zotero.Reader event listeners", err);
    }
  }

  private openContextPane(reader: any): void {
    try {
      const win = Zotero.getMainWindow() as any;
      if (win?.Zotero_Tabs && reader?.tabID) {
        // Ensure right-hand context pane is visible inside the PDF reader tab
        const splitter = win.document?.getElementById("zotero-context-splitter");
        if (splitter && splitter.getAttribute("state") === "collapsed") {
          splitter.setAttribute("state", "open");
        }
        const sections = win.document.querySelectorAll(
          'item-pane-custom-section[data-pane$="thinklens-item-pane-section"]',
        );
        const attachment = Zotero.Items.get(reader.itemID);
        if (!attachment) return;
        for (const section of sections) {
          if (
            section.tabType !== "reader" ||
            (section.item?.id !== reader.itemID && section.item?.id !== attachment.parentItemID)
          )
            continue;
          const pane = section.querySelector("collapsible-section");
          if (pane) pane.open = true;
          section.scrollIntoView({ block: "nearest" });
        }
      }
    } catch {
      // Ignore
    }
  }

  unregister(): void {
    readerSplitView.destroyAll();
    if (!this.registered) return;
    try {
      const readerAPI = (Zotero as any).Reader;
      if (readerAPI && typeof readerAPI._unregisterEventListenerByPluginID === "function") {
        readerAPI._unregisterEventListenerByPluginID(ADDON_ID);
      }
    } catch (err) {
      logger.warn("Failed to unregister Reader event listeners", err);
    } finally {
      this.registered = false;
    }
  }
}

export const readerTranslator = new ReaderTranslatorController();
