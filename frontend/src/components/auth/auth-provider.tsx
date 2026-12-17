"use client";

import { useQueryClient } from "@tanstack/react-query";
import { onAuthStateChanged } from "firebase/auth";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AuthApiError,
  authApi,
  hasPassword,
  onAccessChanged,
  onSessionExpired,
  waitForGitHubSignIn,
  type AppUser,
  type User,
} from "@/lib/auth";
import { firebaseAuth } from "@/lib/firebase";
import { clearPersistedCache } from "@/lib/persist";
import { Presence } from "./presence";

/**
 * loading        working out who is signed in
 * anonymous      nobody is signed in
 * unverified     signed in, email not verified yet
 * forbidden      signed in and verified, but not an admin on the admins-only dev copy
 * authenticated  good to go
 */
export type AuthStatus = "loading" | "anonymous" | "unverified" | "forbidden" | "authenticated";

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  /** The API's view of the user: GitHub connection and sync state. */
  appUser: AppUser | null;
  /** Signed in with GitHub and hasn't set a password yet: the app asks for one first. */
  needsPassword: boolean;
  /** Re-read appUser from the API (after connecting GitHub, or a sync finishing). */
  reloadAppUser: () => Promise<AppUser | null>;
  /** Re-read the user from Firebase, e.g. after they clicked the verification link. */
  refresh: () => Promise<void>;
  signOut: (opts?: { forced?: boolean }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  // No password yet; asked for one unless they chose "Later" (appUser.password_skipped).
  const [noPassword, setNoPassword] = useState(false);
  const needsPassword = noPassword && !appUser?.password_skipped;
  const qc = useQueryClient();
  const router = useRouter();
  const lastUid = useRef<string | null>(null);

  const wipeLocalData = useCallback(() => {
    // Dashboard data must not outlive the session on a shared machine.
    qc.clear();
    clearPersistedCache();
  }, [qc]);

  /** Decide the status for a Firebase user, asking the API whether they have access. */
  const evaluate = useCallback(async (signedIn: User | null) => {
    // A GitHub sign-in finishing on the server: decide once it's done (the email
    // is verified by then, or the sign-in was undone).
    await waitForGitHubSignIn();
    const u = signedIn ? firebaseAuth().currentUser : null;
    if (!u) {
      setUser(null);
      setAppUser(null);
      setStatus("anonymous");
      return;
    }
    setUser(u);
    setNoPassword(!hasPassword(u));
    if (!u.emailVerified) {
      setStatus("unverified");
      return;
    }
    try {
      setAppUser(await authApi.me());
      setStatus("authenticated");
    } catch (e) {
      if (e instanceof AuthApiError && e.code === "admins_only") setStatus("forbidden");
      else if (e instanceof AuthApiError && e.code === "email_not_verified") setStatus("unverified");
      // API unreachable or cold-starting: let the dashboard in; its own requests
      // will show errors and retry, which beats locking the user out.
      else setStatus("authenticated");
    }
  }, []);

  useEffect(
    () =>
      onAuthStateChanged(firebaseAuth(), (u) => {
        // A different account (or none) means the cached dashboard isn't theirs.
        if ((u?.uid ?? null) !== lastUid.current) {
          if (lastUid.current !== null) wipeLocalData();
          lastUid.current = u?.uid ?? null;
        }
        setStatus("loading");
        void evaluate(u);
      }),
    [evaluate, wipeLocalData],
  );

  const signOut = useCallback(
    async (opts?: { forced?: boolean }) => {
      await authApi.signOut();
      wipeLocalData();
      router.replace(opts?.forced ? "/login?signed_out=1" : "/login");
    },
    [router, wipeLocalData],
  );

  // The API rejected a freshly refreshed token: the session is over (it expired,
  // or an admin ended it). Say so on the sign-in page rather than just landing there.
  useEffect(() => onSessionExpired(() => void signOut({ forced: true })), [signOut]);

  const refresh = useCallback(async () => {
    const u = firebaseAuth().currentUser;
    if (!u) return;
    await u.reload();
    // The ID token carries email_verified; mint a new one so the API sees the change.
    if (u.emailVerified) await u.getIdToken(true);
    await evaluate(firebaseAuth().currentUser);
  }, [evaluate]);

  const reloadAppUser = useCallback(async () => {
    try {
      const me = await authApi.me();
      setAppUser(me);
      return me;
    } catch (e) {
      // Not an admin on the admins-only dev copy: show that screen.
      if (e instanceof AuthApiError && e.code === "admins_only") setStatus("forbidden");
      return null;
    }
  }, []);

  // Mid-session changes the API reports on any request (access removed, GitHub
  // token refused): re-read the user once, and the layouts move to the right
  // screen. The re-read itself can answer 403 too, so ignore reports meanwhile.
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const rechecking = useRef(false);
  useEffect(
    () =>
      onAccessChanged(() => {
        if (statusRef.current !== "authenticated" || rechecking.current) return;
        rechecking.current = true;
        void reloadAppUser().finally(() => {
          setTimeout(() => (rechecking.current = false), 5000);
        });
      }),
    [reloadAppUser],
  );

  const value = useMemo(
    () => ({ status, user, appUser, needsPassword, reloadAppUser, refresh, signOut }),
    [status, user, appUser, needsPassword, reloadAppUser, refresh, signOut],
  );
  return (
    <AuthContext.Provider value={value}>
      {/* Signed in with access: check in while the app is in use. */}
      {status === "authenticated" && <Presence />}
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
