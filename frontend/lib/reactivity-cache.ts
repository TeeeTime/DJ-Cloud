"use client";

import { useEffect, useState } from "react";
import { tracksApi } from "@/lib/api";
import { useAuth } from "@/components/providers/auth-provider";

/**
 * Pre-computed ambient-mode bass reactivity for a track, as served by
 * GET /api/tracks/{id}/reactivity (format documented in backend/API.md).
 */
export interface BassReactivityData {
  /** Sustained bass values per second. */
  framesPerSecond: number;
  /** Sustained bass level per frame, 0..1. */
  sustained: Float32Array;
  /** Kick times in seconds, ascending. */
  kickTimes: Float64Array;
  /** Kick strengths, 0..1, parallel to kickTimes. */
  kickStrengths: Float32Array;
}

/** `undefined` = still loading, `null` = this track has none (or it failed to load). */
export type ReactivityResult = BassReactivityData | null;

const FORMAT_VERSION = 1;
const MAX_ENTRIES = 50;
/** A track without data may get it from the backend's startup backfill, so don't remember that forever. */
const MISSING_RETRY_MS = 60_000;

const entries = new Map<number, { value: ReactivityResult; at: number }>();
const inFlight = new Map<number, Promise<ReactivityResult>>();

function parse(buffer: ArrayBuffer): ReactivityResult {
  const view = new DataView(buffer);
  if (
    buffer.byteLength < 14 ||
    view.getUint8(0) !== 0x44 || // D
    view.getUint8(1) !== 0x4a || // J
    view.getUint8(2) !== 0x42 || // B
    view.getUint8(3) !== 0x52 || // R
    view.getUint8(4) !== FORMAT_VERSION
  ) {
    return null;
  }
  const framesPerSecond = view.getUint8(5);
  const frames = view.getUint32(6);
  const kicks = view.getUint32(10);
  if (framesPerSecond === 0 || buffer.byteLength < 14 + frames + kicks * 5) return null;

  const sustained = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    sustained[i] = view.getUint8(14 + i) / 255;
  }
  const kickTimes = new Float64Array(kicks);
  const kickStrengths = new Float32Array(kicks);
  let offset = 14 + frames;
  for (let k = 0; k < kicks; k++, offset += 5) {
    kickTimes[k] = view.getUint32(offset) / 1000;
    kickStrengths[k] = view.getUint8(offset + 4) / 255;
  }
  return { framesPerSecond, sustained, kickTimes, kickStrengths };
}

function remember(trackId: number, value: ReactivityResult) {
  entries.delete(trackId);
  entries.set(trackId, { value, at: Date.now() });
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value as number);
  }
}

function cached(trackId: number): ReactivityResult | undefined {
  const entry = entries.get(trackId);
  if (!entry) return undefined;
  if (entry.value === null && Date.now() - entry.at > MISSING_RETRY_MS) return undefined;
  return entry.value;
}

function load(trackId: number, authToken: string): Promise<ReactivityResult> {
  const pending = inFlight.get(trackId);
  if (pending) return pending;

  const promise = fetch(tracksApi.reactivityUrl(trackId), {
    headers: { Authorization: `Bearer ${authToken}` },
  })
    .then(async (res) => (res.ok ? parse(await res.arrayBuffer()) : null))
    .catch(() => null)
    .then((value) => {
      remember(trackId, value);
      return value;
    })
    .finally(() => inFlight.delete(trackId));
  inFlight.set(trackId, promise);
  return promise;
}

/** The track's reactivity data; only fetched while `enabled` (ambient mode with audio reactivity on). */
export function useReactivity(trackId: number | null | undefined, enabled: boolean): ReactivityResult | undefined {
  const { token } = useAuth();
  const active = enabled && trackId != null && !!token;
  const [loaded, setLoaded] = useState<{ trackId: number; value: ReactivityResult } | null>(null);

  useEffect(() => {
    if (!active || cached(trackId) !== undefined) return;
    let cancelled = false;
    load(trackId, token).then((value) => {
      if (!cancelled) setLoaded({ trackId, value });
    });
    return () => {
      cancelled = true;
    };
  }, [active, trackId, token]);

  if (!active) return undefined;
  const hit = cached(trackId);
  if (hit !== undefined) return hit;
  return loaded?.trackId === trackId ? loaded.value : undefined;
}
