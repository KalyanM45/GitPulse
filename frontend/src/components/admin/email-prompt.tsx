"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Info } from "lucide-react";
import { useState } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage } from "@/lib/auth";

/** The "i" beside the Emails title: a prompt that describes our email design, for ChatGPT. */
export function EmailPrompt() {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState("");
  const { data, error } = useQuery({
    queryKey: ["admin", "email-prompt"],
    queryFn: adminApi.emailPrompt,
    enabled: open,
    staleTime: Infinity,
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data!.prompt);
      setCopied(true);
      setFailed("");
    } catch {
      setFailed("The browser didn't allow copying. Click the page and try again.");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setCopied(false);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Email design prompt" title="Email design prompt">
          <Info className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Email design prompt"
        description="Paste it into ChatGPT and say what you want in the [brackets]. Then paste its answer into the Message box: Members → Edit."
        className="w-[min(94vw,46rem)]"
      >
        <div className="space-y-4 px-6 py-5">
          <FormAlert>{failed || (error ? authMessage(error) : "")}</FormAlert>
          {data ? (
            <pre
              tabIndex={0}
              aria-label="The prompt"
              className="h-[55dvh] overflow-y-auto rounded-control border border-hairline bg-base p-4 font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap text-ink-2 outline-none focus-visible:border-indigo-2"
            >
              {data.prompt}
            </pre>
          ) : (
            !error && <Skeleton className="h-[55dvh] w-full" />
          )}
          <div className="flex justify-end">
            <Button variant="primary" size="sm" className="gap-1.5" onClick={copy} disabled={!data}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy prompt"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
