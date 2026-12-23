"use client";

import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useMemberActions } from "@/components/admin/member-bits";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { Input } from "@/components/ui/primitives";

/** Make someone an admin by email, whether or not they have an account yet. */
export function AddAdmin() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const { setRole } = useMemberActions(setError);
  const change = (o: boolean) => {
    setOpen(o);
    setEmail("");
    setError("");
  };
  return (
    <>
      <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => change(true)}>
        <ShieldCheck className="size-3.5" /> Add admin
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent
          title="Add an admin"
          description="They can open this console, see every member, and change plans and passwords. If they haven't signed up yet, it applies when they do."
        >
          <form
            className="space-y-4 px-6 py-5"
            onSubmit={(e) => {
              e.preventDefault();
              setError("");
              setRole.mutate({ email: email.trim(), role: "admin" }, { onSuccess: () => change(false) });
            }}
          >
            <Field label="Email they sign in with" htmlFor="new-admin">
              <Input
                id="new-admin"
                type="email"
                autoComplete="off"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
              />
            </Field>
            <FormAlert>{error}</FormAlert>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => change(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" variant="primary" loading={setRole.isPending} disabled={!email.trim()}>
                Add admin
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
