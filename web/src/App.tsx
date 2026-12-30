import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, errorMessage, fetchMe, setSignedOutHandler } from "./api.ts";
import { Board } from "./Board.tsx";
import { Login } from "./Login.tsx";
import { navigate, safeNext, useUrl } from "./router.ts";
import type { User } from "./types.ts";
import { ErrorAlert, Loading } from "./ui.tsx";

type Session = { state: "checking" } | { state: "out" } | { state: "in"; user: User } | { state: "error"; message: string };

export function App(): ReactNode {
  const [session, setSession] = useState<Session>({ state: "checking" });
  const { path, query } = useUrl();

  const check = useCallback(async () => {
    setSession({ state: "checking" });
    try {
      setSession({ state: "in", user: await fetchMe() });
    } catch (error) {
      if (error instanceof ApiError && error.code === "UNAUTHENTICATED") setSession({ state: "out" });
      else setSession({ state: "error", message: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => setSession({ state: "out" }));
    void check();
    return () => setSignedOutHandler(() => {});
  }, [check]);

  // Keeps the address in step with the session, remembering where the user wanted to go.
  useEffect(() => {
    if (session.state === "out" && path !== "/login") {
      const wanted = path + (query && `?${query}`);
      navigate(wanted === "/" ? "/login" : `/login?${new URLSearchParams({ next: wanted })}`, { replace: true });
    }
    if (session.state === "in" && path === "/login") navigate(safeNext(query), { replace: true });
  }, [session.state, path, query]);

  if (session.state === "checking") return <main className="centered"><Loading /></main>;
  if (session.state === "error") {
    return (
      <main className="centered">
        <h1>Demo Todo</h1>
        <ErrorAlert message={session.message} action={{ label: "Try again", run: () => void check() }} />
      </main>
    );
  }
  if (session.state === "out") return <Login onSignedIn={(user) => setSession({ state: "in", user })} />;
  if (path === "/login") return null;
  return (
    <Board
      key={session.user.id}
      user={session.user}
      onSignedOut={() => {
        navigate("/login", { replace: true });
        setSession({ state: "out" });
      }}
    />
  );
}
