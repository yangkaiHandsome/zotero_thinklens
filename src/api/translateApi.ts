import { withPageAccess } from "../auth/pageTrial";
import type {
  StatelessLayoutTranslateResponse,
  StatelessSelectionResponse,
  StatelessTextTranslateResponse,
  TranslationStyle,
} from "../types";
import { apiClient, type UploadProgressInfo } from "./client";

export const translateApi = {
  translatePageLayout(params: {
    pagePdfBytes: Uint8Array;
    fileSha256: string;
    pageNumber: number;
    targetLanguage: string;
    style: TranslationStyle;
    signal?: AbortSignal;
    onUploadProgress?: (info: UploadProgressInfo) => void;
  }): Promise<StatelessLayoutTranslateResponse> {
    return withPageAccess((overrideToken) => apiClient.request<StatelessLayoutTranslateResponse>({
      overrideToken,
      method: "POST",
      path: "/zotero/translate/page-layout",
      multipart: [
        {
          name: "page_pdf",
          value: {
            filename: `page_${params.pageNumber}.pdf`,
            contentType: "application/pdf",
            bytes: params.pagePdfBytes,
          },
        },
        { name: "file_sha256", value: params.fileSha256 },
        { name: "page_number", value: String(params.pageNumber) },
        { name: "target_language", value: params.targetLanguage },
        { name: "style", value: params.style },
      ],
      timeoutMs: 120_000,
      retryOn429: false,
      signal: params.signal,
      onUploadProgress: params.onUploadProgress,
    }));
  },

  translatePageText(params: {
    fileSha256: string;
    pageNumber: number;
    pageText: string;
    targetLanguage: string;
    style: TranslationStyle;
    signal?: AbortSignal;
    onUploadProgress?: (info: UploadProgressInfo) => void;
  }): Promise<StatelessTextTranslateResponse> {
    return withPageAccess((overrideToken) => apiClient.request<StatelessTextTranslateResponse>({
      overrideToken,
      method: "POST",
      path: "/zotero/translate/page-text",
      json: {
        file_sha256: params.fileSha256,
        page_number: params.pageNumber,
        page_text: params.pageText,
        target_language: params.targetLanguage,
        style: params.style,
      },
      timeoutMs: 120_000,
      retryOn429: false,
      signal: params.signal,
      onUploadProgress: params.onUploadProgress,
    }));
  },

  translateOrExplainSelection(params: {
    text: string;
    context?: string;
    action: "translate" | "explain";
    targetLanguage: string;
    fileSha256: string;
  }): Promise<StatelessSelectionResponse> {
    return apiClient.request<StatelessSelectionResponse>({
      method: "POST",
      path: "/zotero/translate/selection",
      json: {
        text: params.text,
        context: params.context ?? "",
        action: params.action,
        target_language: params.targetLanguage,
        file_sha256: params.fileSha256,
      },
      timeoutMs: 60_000,
      retryOn429: false,
    });
  },
};
