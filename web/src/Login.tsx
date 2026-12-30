import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, signIn } from "./api.ts";
import type { User } from "./types.ts";
import { ErrorAlert, useTitle } from "./ui.tsx";

export function Login({ onSignedIn }: { onSignedIn: (user: User) => void }): ReactNode {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const email = useRef<HTMLInputElement>(null);
  useTitle("Sign in");

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await signIn(String(form.get("email")).trim(), String(form.get("password"))));
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
      email.current?.focus();
    }
  }

  const describedBy = error ? "login-error" : undefined;
  return (
    <main className="centered">
      <form className="card login" onSubmit={(event) => void onSubmit(event)} noValidate data-testid="login-form" aria-labelledby="login-heading">
        <h1 id="login-heading">Sign in to Demo Todo</h1>
        {error && <ErrorAlert id="login-error" testId="login-error" message={error} />}
        <label>
          Email
          <input ref={email} name="email" type="email" autoComplete="username" autoFocus aria-invalid={!!error} aria-describedby={describedBy} data-testid="login-email" />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" aria-invalid={!!error} aria-describedby={describedBy} data-testid="login-password" />
        </label>
        <button type="submit" className="primary" aria-disabled={busy} data-testid="login-submit">{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
