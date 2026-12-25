"use client";

import React, { Suspense } from "react";
import { RequireAuth } from "@/components/providers/require-auth";
import { DigView } from "@/components/views/dig-view";

/** Standalone, full-screen page: deliberately no library Sidebar (see DigView). */
export default function DigPage() {
  return (
    <RequireAuth>
      <div className="flex flex-1 flex-col overflow-hidden bg-black ambient-surface-page text-zinc-300 font-sans selection:bg-zinc-800 animate-in fade-in duration-500">
        <Suspense fallback={null}>
          <DigView />
        </Suspense>
      </div>
    </RequireAuth>
  );
}
