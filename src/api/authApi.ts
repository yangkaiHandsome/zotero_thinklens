import type {
  AuthExchangeResponse,
  DevicePollResponse,
  DeviceStartResponse,
  UserInfo,
} from "../types";
import { apiClient } from "./client";

export const authApi = {
  deviceStart(params: {
    code_challenge: string;
    device_name: string;
    state?: string;
  }): Promise<DeviceStartResponse> {
    return apiClient.request<DeviceStartResponse>({
      method: "POST",
      path: "/zotero/auth/device-start",
      auth: false,
      retryOn429: false,
      json: {
        code_challenge: params.code_challenge,
        code_challenge_method: "S256",
        device_name: params.device_name,
        state: params.state ?? "",
      },
    });
  },

  devicePoll(params: {
    device_code: string;
    code_verifier: string;
    device_name?: string;
  }): Promise<DevicePollResponse> {
    return apiClient.request<DevicePollResponse>({
      method: "POST",
      path: "/zotero/auth/device-poll",
      auth: false,
      retryOn429: false,
      timeoutMs: 15_000,
      json: params,
    });
  },

  exchangePkceCode(params: {
    code: string;
    code_verifier: string;
    device_name?: string;
  }): Promise<AuthExchangeResponse> {
    return apiClient.request<AuthExchangeResponse>({
      method: "POST",
      path: "/zotero/auth/exchange",
      auth: false,
      retryOn429: false,
      json: params,
    });
  },

  getMe(overrideToken?: string, options?: { signal?: AbortSignal }): Promise<UserInfo> {
    return apiClient.request<UserInfo>({
      method: "GET",
      path: "/zotero/me",
      overrideToken,
      timeoutMs: 15_000,
      signal: options?.signal,
    });
  },

  revokeCurrentToken(): Promise<void> {
    return apiClient.request<void>({
      method: "POST",
      path: "/zotero/tokens/revoke-current",
      retryOn429: false,
      timeoutMs: 15_000,
    });
  },
};
