"use client";

import { useMutation } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { adminApi, authMessage } from "@/lib/auth";

export function SetPassword({
  email,
  onDone,
  onError,
}: {
  email: string;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const save = useMutation({
    mutationFn: () => adminApi.setPassword(email, password),
    onSuccess: () => {
      setPassword("");
      onDone(`New password set for ${email}. They're signed out on other devices; share it with them privately.`);
    },
    onError: (e) => onError(authMessage(e)),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (password.length >= 8) save.mutate();
      }}
      className="flex flex-col gap-2 sm:flex-row"
    >
      <div className="relative flex-1">
        <Input
          type={show ? "text" : "password"}
          placeholder="New password (8+ characters)"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-label={`New password for ${email}`}
          className="pr-10"
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? "Hide password" : "Show password"}
          className="absolute top-1/2 right-3 -translate-y-1/2 text-ink-3 hover:text-ink-2"
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      <Button type="submit" variant="secondary" size="sm" loading={save.isPending} disabled={password.length < 8} className="shrink-0">
        Set password
      </Button>
    </form>
  );
}
