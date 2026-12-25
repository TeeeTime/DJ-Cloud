"use client";

import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/providers/auth-provider";
import { usePlayer } from "@/components/providers/player-provider";
import { tracksApi, ApiError } from "@/lib/api";
import { Loader2, AlertCircle } from "lucide-react";

interface ReanalyzeAllDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReanalyzeAllDialog({ open, onOpenChange }: ReanalyzeAllDialogProps) {
  const { token } = useAuth();
  const { refreshTracks } = usePlayer();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    if (!token) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await tracksApi.reanalyzeAll(token);
      await refreshTracks();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to queue reanalysis. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!isSubmitting) onOpenChange(val); if (!val) setError(null); }}>
      <DialogContent className="bg-zinc-950 border-zinc-900 text-white sm:max-w-sm rounded-xl p-6">
        <DialogHeader className="mb-4">
          <DialogTitle className="text-xl font-semibold">Reanalyze All Tracks</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-zinc-300">
          Are you sure you want to reanalyze every track in the library? Existing BPM and key values will be
          re-detected and overwritten, and tracks will be temporarily unplayable while processing.
        </p>
        {error && (
          <p className="text-sm text-red-400 mt-3 flex items-center gap-2" role="alert">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </p>
        )}
        <DialogFooter className="mt-6 gap-2">
          <Button
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
            variant="ghost"
            className="text-zinc-400 hover:text-white hover:bg-zinc-900"
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isSubmitting}
            className="bg-white hover:bg-zinc-200 text-black font-medium"
          >
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Reanalyze All"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
