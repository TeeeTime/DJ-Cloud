const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function request<T>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(options.headers);
  // Let the browser set multipart/form-data with its boundary itself.
  if (!(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, "Could not reach the server. Is the backend running?");
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const isJson = res.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    throw new ApiError(res.status, body?.message ?? res.statusText, body);
  }

  return body as T;
}

export type Role = "USER" | "EDITOR" | "ADMIN";

export interface AuthResponse {
  token: string;
  username: string;
  role: Role;
}

export interface MeResponse {
  id: number;
  username: string;
  role: Role;
}

export interface MediaTokenResponse {
  token: string;
  expiresAt: string;
}

export const authApi = {
  login: (username: string, password: string) =>
    request<AuthResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),

  refresh: (token: string) => request<AuthResponse>("/api/auth/refresh", { method: "POST" }, token),

  me: (token: string) => request<MeResponse>("/api/auth/me", { method: "GET" }, token),

  mediaToken: (token: string) => request<MediaTokenResponse>("/api/auth/media-token", { method: "GET" }, token),

  logout: (token: string) => request<void>("/api/auth/logout", { method: "POST" }, token),

  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<void>(
      "/api/auth/change-password",
      { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) },
      token
    ),

  register: (username: string, password: string, registrationCode: string) =>
    request<void>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, password, registrationCode }),
    }),

  generateRegistrationCode: (token: string, role: Role) =>
    request<RegistrationCodeResponse>(
      "/api/auth/registration-codes",
      { method: "POST", body: JSON.stringify({ role }) },
      token
    ),

  markRecentlyAddedSeen: (token: string) =>
    request<void>("/api/auth/me/recently-added-seen", { method: "POST" }, token),
};

export interface RegistrationCodeResponse {
  code: string;
  role: Role;
}

export type TrackStatus = "QUEUED" | "PROCESSING" | "READY" | "FAILED";

export interface TrackResponse {
  id: number;
  title: string;
  durationSeconds: number;
  key: string | null;
  bpm: number;
  fileFormat: string;
  dateAdded: string;
  addedAt: string;
  status: TrackStatus;
  artists: string[];
  genres: string[];
  /** Changes whenever the cover art is replaced/removed — part of the (cacheable) cover URL. */
  coverVersion: number;
}

export type DuplicateReason = "EXACT_FILE" | "TITLE_AND_ARTIST";

export interface DuplicateTrackResponse {
  reason: DuplicateReason;
  existingTrack: TrackResponse;
}

export interface RecentTrackResponse {
  id: number;
  title: string;
  artists: string[];
  addedAt: string;
  isNew: boolean;
  status: TrackStatus;
  coverVersion: number;
}

export interface CoverVersionResponse {
  coverVersion: number;
}

/** The only cover sizes the backend serves (see GET /api/tracks/{id}/cover in backend/API.md). */
export type CoverSize = 64 | 128 | 512;

export interface RecentTracksResponse {
  tracks: RecentTrackResponse[];
  newCount: number;
}

export interface PageResponse<T> {
  content: T[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
  hasNext: boolean;
}

export interface TrackUpdateRequest {
  title: string;
  durationSeconds: number;
  key: string | null;
  bpm: number;
  fileFormat: string;
  status: TrackStatus;
  artistIds: number[];
  genreIds: number[];
}

export interface ArtistResponse {
  id: number;
  name: string;
}

export const artistsApi = {
  autocomplete: (query: string) => {
    const qs = new URLSearchParams();
    if (query) qs.set("query", query);
    return request<ArtistResponse[]>(`/api/artists/autocomplete?${qs.toString()}`, { method: "GET" });
  },
  create: (name: string, token: string) =>
    request<ArtistResponse>("/api/artists", { method: "POST", body: JSON.stringify({ name }) }, token),
};

export interface GenreResponse {
  id: number;
  name: string;
}

export interface GenreSyncResponse {
  id: number;
  name: string;
  syncEnabled: boolean;
}

export const genresApi = {
  autocomplete: (query: string) => {
    const qs = new URLSearchParams();
    if (query) qs.set("query", query);
    return request<GenreResponse[]>(`/api/genres/autocomplete?${qs.toString()}`, { method: "GET" });
  },
  create: (name: string, token: string) =>
    request<GenreResponse>("/api/genres", { method: "POST", body: JSON.stringify({ name }) }, token),
  distribution: () => request<GenreDistributionResponse[]>("/api/genres/distribution", { method: "GET" }),

  list: (token: string) =>
    request<GenreSyncResponse[]>("/api/genres", { method: "GET" }, token),

  enableSync: (name: string, token: string) =>
    request<GenreSyncResponse>(`/api/genres/${encodeURIComponent(name)}/sync`, { method: "POST" }, token),

  disableSync: (name: string, token: string) =>
    request<GenreSyncResponse>(`/api/genres/${encodeURIComponent(name)}/sync`, { method: "DELETE" }, token),

  getTracks: (name: string, params: TrackListParams = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.size !== undefined) query.set("size", String(params.size));
    if (params.sortBy) query.set("sortBy", params.sortBy);
    if (params.direction) query.set("direction", params.direction);
    if (params.query) query.set("query", params.query);
    const qs = query.toString();
    return request<PageResponse<TrackResponse>>(`/api/genres/${encodeURIComponent(name)}/tracks${qs ? `?${qs}` : ""}`, { method: "GET" });
  },

  downloadUrl: (name: string) => `${API_BASE_URL}/api/genres/${encodeURIComponent(name)}/download`,
};

export interface GenreDistributionResponse {
  name: string;
  count: number;
}

export type AnalysisStep = "VALIDATION" | "REMUX" | "PREVIEW_GENERATION" | "BPM_ANALYSIS" | "KEY_ANALYSIS";

export interface QueueStatus {
  queued: { trackId: number; title: string }[];
  processing: { trackId: number; title: string; step: AnalysisStep } | null;
}

export interface TrackFilters {
  minBpm?: number;
  maxBpm?: number;
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  genres?: string[];
}

export function hasActiveTrackFilters(filters: TrackFilters): boolean {
  return (
    filters.minBpm !== undefined ||
    filters.maxBpm !== undefined ||
    filters.minDurationSeconds !== undefined ||
    filters.maxDurationSeconds !== undefined ||
    (filters.genres !== undefined && filters.genres.length > 0)
  );
}

export interface TrackListParams extends TrackFilters {
  page?: number;
  size?: number;
  sortBy?: string;
  direction?: "asc" | "desc";
  query?: string;
  excludePlaylistId?: number;
}

export interface TrackBoundsResponse {
  minBpm: number | null;
  maxBpm: number | null;
  minDurationSeconds: number | null;
  maxDurationSeconds: number | null;
}

export const tracksApi = {
  list: (params: TrackListParams = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.size !== undefined) query.set("size", String(params.size));
    if (params.sortBy) query.set("sortBy", params.sortBy);
    if (params.direction) query.set("direction", params.direction);
    if (params.query) query.set("query", params.query);
    if (params.excludePlaylistId !== undefined) query.set("excludePlaylistId", String(params.excludePlaylistId));
    if (params.minBpm !== undefined) query.set("minBpm", String(params.minBpm));
    if (params.maxBpm !== undefined) query.set("maxBpm", String(params.maxBpm));
    if (params.minDurationSeconds !== undefined) query.set("minDurationSeconds", String(params.minDurationSeconds));
    if (params.maxDurationSeconds !== undefined) query.set("maxDurationSeconds", String(params.maxDurationSeconds));
    if (params.genres && params.genres.length > 0) query.set("genres", params.genres.join(","));
    const qs = query.toString();
    return request<PageResponse<TrackResponse>>(`/api/tracks${qs ? `?${qs}` : ""}`, { method: "GET" });
  },

  extremes: async (): Promise<TrackBoundsResponse> => {
    try {
      return await request<TrackBoundsResponse>("/api/tracks/extremes", { method: "GET" });
    } catch {
      // Fallback: fetch track list and calculate client-side
      const res = await request<PageResponse<TrackResponse>>("/api/tracks?page=0&size=1000", { method: "GET" });
      const validBpms = res.content.map(t => t.bpm).filter((b): b is number => typeof b === "number" && b > 0);
      const validDurations = res.content.map(t => t.durationSeconds).filter((d): d is number => typeof d === "number" && d > 0);
      return {
        minBpm: validBpms.length > 0 ? Math.min(...validBpms) : null,
        maxBpm: validBpms.length > 0 ? Math.max(...validBpms) : null,
        minDurationSeconds: validDurations.length > 0 ? Math.min(...validDurations) : null,
        maxDurationSeconds: validDurations.length > 0 ? Math.max(...validDurations) : null,
      };
    }
  },

  recent: (limit: number, token: string) =>
    request<RecentTracksResponse>(`/api/tracks/recent?limit=${limit}`, { method: "GET" }, token),

  get: (id: number) => request<TrackResponse>(`/api/tracks/${id}`, { method: "GET" }),

  byIds: (ids: number[]) =>
    request<TrackResponse[]>(`/api/tracks/batch?ids=${ids.join(",")}`, { method: "GET" }),

  upload: (file: File, token: string, confirmDuplicate = false) => {
    const formData = new FormData();
    // Explicit filename: Chromium otherwise sends a folder-dropped file's relative path
    // ("tech housie/track.wav") as the multipart filename.
    formData.append("file", file, file.name);
    const path = confirmDuplicate ? "/api/tracks?confirmDuplicate=true" : "/api/tracks";
    return request<TrackResponse>(path, { method: "POST", body: formData }, token);
  },

  update: (id: number, data: TrackUpdateRequest, token: string) =>
    request<TrackResponse>(
      `/api/tracks/${id}`,
      { method: "PUT", body: JSON.stringify(data) },
      token
    ),

  updateCover: (id: number, file: File, token: string) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<CoverVersionResponse>(`/api/tracks/${id}/cover`, { method: "PUT", body: formData }, token);
  },

  removeCover: (id: number, token: string) =>
    request<CoverVersionResponse>(`/api/tracks/${id}/cover`, { method: "DELETE" }, token),

  delete: (id: number, token: string) =>
    request<void>(`/api/tracks/${id}`, { method: "DELETE" }, token),

  reanalyze: (id: number, token: string) =>
    request<void>(`/api/tracks/${id}/reanalyze`, { method: "POST" }, token),

  audioUrl: (id: number) => `${API_BASE_URL}/api/tracks/${id}/audio`,

  /** Stable per (track, size, cover version) so the browser can cache it — fetched with an
   * Authorization header by lib/cover-cache.ts, never put into an <img> directly. */
  coverUrl: (id: number, size: CoverSize, version: number) =>
    `${API_BASE_URL}/api/tracks/${id}/cover?size=${size}&v=${version}`,

  downloadUrl: (id: number) => `${API_BASE_URL}/api/tracks/${id}/download`,

  queue: () => request<QueueStatus>("/api/tracks/queue", { method: "GET" }),
};

export interface PlaylistResponse {
  id: number;
  name: string;
  isPublic: boolean;
  ownerUsername: string;
  createdAt: string;
  trackCount: number;
  subscribed: boolean;
  syncEnabled: boolean;
  topGenres: string[];
}

export interface PlaylistDetailResponse {
  id: number;
  name: string;
  isPublic: boolean;
  ownerUsername: string;
  createdAt: string;
  canEditTracks: boolean;
  subscribed: boolean;
  syncEnabled: boolean;
  trackCount: number;
}

export const playlistsApi = {
  list: (token: string, editableOnly = false) =>
    request<PlaylistResponse[]>(`/api/playlists?editableOnly=${editableOnly}`, { method: "GET" }, token),

  get: (id: number, token: string) =>
    request<PlaylistDetailResponse>(`/api/playlists/${id}`, { method: "GET" }, token),

  playlistIdsForTrack: (trackId: number, token: string) =>
    request<number[]>(`/api/playlists/track/${trackId}`, { method: "GET" }, token),

  getTracks: (id: number, params: TrackListParams, token: string) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.size !== undefined) query.set("size", String(params.size));
    if (params.sortBy) query.set("sortBy", params.sortBy);
    if (params.direction) query.set("direction", params.direction);
    if (params.query) query.set("query", params.query);
    const qs = query.toString();
    return request<PageResponse<TrackResponse>>(`/api/playlists/${id}/tracks${qs ? `?${qs}` : ""}`, { method: "GET" }, token);
  },

  create: (name: string, isPublic: boolean, token: string) =>
    request<PlaylistResponse>(
      "/api/playlists",
      { method: "POST", body: JSON.stringify({ name, isPublic }) },
      token
    ),

  copy: (sourcePlaylistId: number, name: string, isPublic: boolean, token: string) =>
    request<PlaylistResponse>(
      `/api/playlists/${sourcePlaylistId}/copy`,
      { method: "POST", body: JSON.stringify({ name, isPublic }) },
      token
    ),

  update: (id: number, name: string, isPublic: boolean, token: string) =>
    request<PlaylistResponse>(
      `/api/playlists/${id}`,
      { method: "PUT", body: JSON.stringify({ name, isPublic }) },
      token
    ),

  delete: (id: number, token: string) =>
    request<void>(`/api/playlists/${id}`, { method: "DELETE" }, token),

  subscribe: (id: number, token: string) =>
    request<PlaylistDetailResponse>(`/api/playlists/${id}/subscription`, { method: "POST" }, token),

  unsubscribe: (id: number, token: string) =>
    request<PlaylistDetailResponse>(`/api/playlists/${id}/subscription`, { method: "DELETE" }, token),

  enableSync: (id: number, token: string) =>
    request<PlaylistDetailResponse>(`/api/playlists/${id}/sync`, { method: "POST" }, token),

  disableSync: (id: number, token: string) =>
    request<PlaylistDetailResponse>(`/api/playlists/${id}/sync`, { method: "DELETE" }, token),

  addTrack: (playlistId: number, trackId: number, token: string) =>
    request<PlaylistDetailResponse>(
      `/api/playlists/${playlistId}/tracks`,
      { method: "POST", body: JSON.stringify({ trackId }) },
      token
    ),

  removeTrack: (playlistId: number, trackId: number, token: string) =>
    request<PlaylistDetailResponse>(
      `/api/playlists/${playlistId}/tracks/${trackId}`,
      { method: "DELETE" },
      token
    ),

  reorderTrack: (playlistId: number, trackId: number, afterTrackId: number | null, token: string) =>
    request<PlaylistDetailResponse>(
      `/api/playlists/${playlistId}/tracks/${trackId}/position`,
      { method: "PUT", body: JSON.stringify({ afterTrackId }) },
      token
    ),

  downloadUrl: (id: number) => `${API_BASE_URL}/api/playlists/${id}/download`,
};

export type DigTier = "DIRECT" | "SIBLING" | "WILDCARD";

export interface DigCardResponse {
  track: TrackResponse;
  tier: DigTier;
  /** DIRECT: the shared playlist genre. SIBLING: the sibling genre that got it picked. */
  matchedGenre: string | null;
  /** SIBLING only: the playlist genre matchedGenre is related to. */
  viaGenre: string | null;
  /** Precomputed 96-bar normalized waveform peaks (0..100), or null when unavailable. */
  waveformPeaks: number[] | null;
  /** Estimated high-energy drop/chorus start ratio (0..1), or null when unavailable. */
  dropStartRatio: number | null;
  /** Median BPM of the target playlist, or null if no tracks in the playlist have BPM yet. */
  playlistAvgBpm: number | null;
  /** True when the track's Camelot key mixes harmonically with the playlist. */
  harmonicMatch: boolean;
  /** Canonical Camelot key in the playlist that this track pairs with, or null. */
  matchedKey: string | null;
  /** Unswiped READY candidates matching active filters (including this card). */
  remainingCount: number;
}

export interface DigNextOptions {
  bpmMatch?: boolean;
  harmonic?: boolean;
}

/** Crate Digger (see backend API.md). EDITOR/ADMIN only. */
export const digApi = {
  /** Resolves to null when the deck is exhausted (204). */
  next: async (playlistId: number, exclude: number[], token: string, options?: DigNextOptions) => {
    const params = new URLSearchParams();
    if (exclude.length) params.set("exclude", exclude.join(","));
    if (options?.bpmMatch) params.set("bpmMatch", "true");
    if (options?.harmonic) params.set("harmonic", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    const card = await request<DigCardResponse | undefined>(`/api/dig/${playlistId}/next${qs}`, { method: "GET" }, token);
    return card ?? null;
  },

  genres: (playlistId: number, token: string) =>
    request<string[]>(`/api/dig/${playlistId}/genres`, { method: "GET" }, token),

  decline: (playlistId: number, trackId: number, token: string) =>
    request<void>(`/api/dig/${playlistId}/declines`, { method: "POST", body: JSON.stringify({ trackId }) }, token),

  undoDecline: (playlistId: number, trackId: number, token: string) =>
    request<void>(`/api/dig/${playlistId}/declines/${trackId}`, { method: "DELETE" }, token),

  restart: (playlistId: number, token: string) =>
    request<void>(`/api/dig/${playlistId}/declines`, { method: "DELETE" }, token),
};
