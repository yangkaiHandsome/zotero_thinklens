export type OpenViewMode = "reader" | "workspace";
export type FolderMappingMode = "auto" | "root";
export type ReadingStatus = "unread" | "reading" | "intensive" | "completed";
export type TranslationViewMode = "layout" | "text";
export type TranslationStyle = "academic" | "readable" | "literal";

export interface StatelessLayoutTranslateResponse {
  mode: "layout";
  page_number: number;
  target_language: string;
  style: TranslationStyle | string;
  has_layout: boolean;
  image_data_url: string | null;
  html: string;
  layout_error?: string | null;
  charged_this_call: boolean;
}

export interface StatelessTextTranslateResponse {
  mode: "text";
  page_number: number;
  target_language: string;
  style: TranslationStyle | string;
  html: string;
  charged_this_call: boolean;
}

export interface StatelessSelectionResponse {
  action: "translate" | "explain";
  target_language: string;
  text: string;
}

export interface CachedPageTranslation {
  schemaVersion: 1;
  fileSha256: string;
  pageNumber: number;
  mode: TranslationViewMode;
  targetLanguage: string;
  style: TranslationStyle;
  hasLayout: boolean;
  imageDataUrl: string | null;
  html: string;
  layoutError?: string | null;
  cachedAt: string;
}

export interface UserInfo {
  id: string;
  username?: string | null;
  display_name: string;
  avatar_url?: string | null;
  github_login?: string | null;
  created_at?: string;
  subscription_tier: "free" | "plus" | "pro" | string;
  credits_used: number;
  credits_limit: number | null;
  credits_remaining: number | null;
  credits_reset_at?: string | null;
  subscription_expires_at?: string | null;
  is_guest?: boolean;
}

export interface PaperMetadata {
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxiv_id?: string;
  keywords?: string[];
  abstract?: string;
}

export interface ProjectOut {
  id: string;
  is_demo?: boolean;
  name: string;
  project_type?: string;
  created_at: string;
  updated_at: string;
  last_opened_at?: string;
  source?: {
    file_name: string;
    file_type: string;
    file_size: number;
    page_count?: number | null;
  };
  stats?: {
    knowledge_page_count: number;
    chat_message_count: number;
  };
  folder_id?: string | null;
  last_read_page?: number;
  reading_status?: ReadingStatus | string;
  paper_metadata?: PaperMetadata | null;
  is_scanned_pdf?: boolean;
  source_language?: string | null;
}

export interface DuplicateMatch {
  id: string;
  name: string;
  folder_id?: string | null;
  folder_name?: string | null;
  match_reason: string;
  reason_code:
    | "binding"
    | "binding_file_changed"
    | "file_sha256"
    | "multiple_sha256"
    | "doi"
    | "arxiv_id"
    | "title"
    | string;
  file_sha256?: string | null;
  last_read_page?: number;
  source_page_count?: number | null;
  reading_status?: string;
  created_at?: string | null;
}

export interface DuplicateCheckResult {
  exists: boolean;
  exact_match: boolean;
  match: DuplicateMatch | null;
  candidates: DuplicateMatch[];
}

export interface EnsureFolderResult {
  folder_id: string;
  created_count: number;
  resolved_path: Array<{ id: string; name: string }>;
}

export interface SyncPayloadPage {
  id: string;
  index: number;
  title: string;
  html: string;
  updated_at: string | null;
}

export interface SyncPayloadAnnotation {
  id: string;
  page_number: number;
  target: "original" | "translation" | string;
  type: "highlight" | "underline" | "note" | string;
  color: string;
  text: string;
  note: string;
  tags: string[];
  updated_at: string | null;
}

export interface SyncPayload {
  unchanged: boolean;
  knowledge_unchanged: boolean;
  annotations_unchanged: boolean;
  sync_version: string;
  knowledge_version: string;
  annotations_version: string;
  latest_updated_at: string | null;
  project: {
    id: string;
    name: string;
    reading_status: ReadingStatus | string;
    last_read_page: number;
    page_count: number | null;
    reader_url: string;
    workspace_url: string;
    knowledge_page_count: number;
    annotation_count: number;
    updated_at: string | null;
  };
  pages: SyncPayloadPage[];
  annotations: SyncPayloadAnnotation[];
}

export interface RemoteBinding {
  zotero_library_key: string;
  zotero_item_key: string;
  zotero_attachment_key: string;
  file_sha256?: string | null;
}

export interface MappingItem {
  project_id: string;
  name: string;
  file_sha256?: string | null;
  doi?: string | null;
  arxiv_id?: string | null;
  reading_status: string;
  last_read_page: number;
  page_count: number | null;
  knowledge_page_count: number;
  annotation_count: number;
  updated_at: string | null;
  bindings: RemoteBinding[];
}

export interface MappingsResponse {
  total: number;
  items: MappingItem[];
}

export interface SyncIndexRecord {
  serverOrigin: string;
  userId: string;
  libraryID: number;
  libraryKey: string;
  itemKey: string;
  attachmentKey: string;
  projectId: string;
  projectName?: string;
  fileSha256?: string;
  knowledgeNoteKey?: string;
  knowledgeNoteHash?: string;
  knowledgeVersion?: string;
  annotationNoteKey?: string;
  annotationNoteHash?: string;
  annotationsVersion?: string;
  knowledgePageCount?: number;
  annotationCount?: number;
  readingStatus?: string;
  lastReadPage?: number;
  pageCount?: number | null;
  lastSyncedAt: string;
  lastPulledAt?: string;
}

export interface SyncIndexFile {
  schemaVersion: 1;
  records: Record<string, SyncIndexRecord>;
}

export interface DeviceStartResponse {
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
}

export interface DevicePollResponse {
  status: "pending" | "approved" | "denied" | "expired";
  token_id?: string;
  access_token?: string;
  token_type?: string;
  expires_at?: string | null;
  user?: UserInfo;
}

export interface AuthExchangeResponse {
  token_id: string;
  access_token: string;
  token_type: string;
  expires_at: string | null;
  user: UserInfo;
}
