"use client";

import React from "react";
import Link from "next/link";
import { AuroraText } from "@/components/ui/aurora-text";
import { cn } from "@/lib/utils";

/** The DJ-CLOUD wordmark as a home button. Home for signed-in users is the overview, not the landing page. */
export function BrandLogo({ className, onNavigate }: { className?: string; onNavigate?: () => void }) {
  return (
    <Link href="/overview" onClick={() => onNavigate?.()} className={cn("group inline-flex items-center", className)}>
      <h1 className="text-xl font-black tracking-tighter group-hover:scale-105 transition-transform origin-left">
        <AuroraText colors={["#ffffff", "#a1a1aa", "#52525b", "#ffffff"]}>DJ-CLOUD</AuroraText>
      </h1>
    </Link>
  );
}
