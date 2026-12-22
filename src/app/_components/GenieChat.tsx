"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { type FormEvent, useEffect, useState } from "react";

interface UserProfile {
  city: string;
  diet: string;
  allergens: string[];
  defaultBudgetPaise: number;
}

export function stripMarkdownMarkers(text: string): string {
  return text.replaceAll("**", "").replaceAll(/(^|\s)\*([^\s*])/g, "$1$2").replaceAll(/([^\s*])\*(\s|$|[.,!?:;])/g, "$1$2");
}

export function GenieChat() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState("veg");
  const [allergensInput, setAllergensInput] = useState("peanut");
  const [authError, setAuthError] = useState<string | null>(null);
  const [input, setInput] = useState("");

  const { messages, sendMessage, status, error, setMessages } = useChat({
    transport: new DefaultChatTransport({
      api: "/api/chat",
      credentials: "include",
    }),
  });

  useEffect(() => {
    fetch("/api/profile", { credentials: "include" })
      .then(async (res) => {
        if (res.ok) {
          const data = (await res.json()) as { profile: UserProfile };
          setProfile(data.profile);
        }
      })
      .catch(() => undefined)
      .finally(() => setAuthChecked(true));
  }, []);

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/signup";
    const payload =
      authMode === "login"
        ? { email, password }
        : {
            email,
            password,
            name,
            city,
            diet,
            allergens: allergensInput
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          };

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { profile?: UserProfile; error?: string };
    if (!res.ok) {
      setAuthError(data.error ?? "Authentication failed");
      return;
    }
    if (data.profile) setProfile(data.profile);
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    setProfile(null);
    setMessages([]);
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || status === "streaming" || status === "submitted") return;
    setInput("");
    await sendMessage({ text: trimmed });
  }

  if (!authChecked) {
    return <main style={styles.container}><p>Loading Twiggy Genie...</p></main>;
  }

  if (!profile) {
    return (
      <main style={styles.container}>
        <section style={styles.card}>
          <h1 style={styles.title}>Twiggy Genie</h1>
          <p style={styles.subtitle}>Sign in to order safely with your dietary and allergen profile.</p>
          <div style={styles.tabs}>
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              style={authMode === "login" ? styles.tabActive : styles.tab}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("signup")}
              style={authMode === "signup" ? styles.tabActive : styles.tab}
            >
              Sign Up
            </button>
          </div>
          <form onSubmit={handleAuthSubmit} style={styles.form}>
            {authMode === "signup" && (
              <>
                <input
                  style={styles.input}
                  placeholder="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                <input
                  style={styles.input}
                  placeholder="City (e.g. Bengaluru)"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  required
                />
                <select style={styles.input} value={diet} onChange={(e) => setDiet(e.target.value)}>
                  <option value="veg">Veg</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-veg</option>
                </select>
                <input
                  style={styles.input}
                  placeholder="Allergens (comma-separated, e.g. peanut, dairy)"
                  value={allergensInput}
                  onChange={(e) => setAllergensInput(e.target.value)}
                />
              </>
            )}
            <input
              style={styles.input}
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <input
              style={styles.input}
              type="password"
              placeholder="Password (min 8 chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            {authError && <p style={styles.error}>{authError}</p>}
            <button type="submit" style={styles.button}>
              {authMode === "login" ? "Sign In" : "Create Account"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  const isBusy = status === "streaming" || status === "submitted";

  return (
    <main style={styles.container}>
      <header style={styles.header}>
        <div>
          <h1 style={styles.title}>Twiggy Genie</h1>
          <p style={styles.subtitle}>
            {profile.city} · {profile.diet} · Allergens:{" "}
            {profile.allergens.length > 0 ? profile.allergens.join(", ") : "none"} · Budget: ₹
            {Math.round(profile.defaultBudgetPaise / 100)}
          </p>
        </div>
        <button type="button" onClick={handleLogout} style={styles.logoutBtn}>
          Sign Out
        </button>
      </header>

      <section style={styles.chatBox} aria-live="polite">
        {messages.length === 0 && (
          <p style={styles.empty}>
            Ask Genie to find restaurants, check menus, manage your cart, or place an order.
          </p>
        )}
        {messages.map((m) => {
          const rawText = m.parts
            .filter((p): p is { type: "text"; text: string } => p.type === "text")
            .map((p) => p.text)
            .join("");
          const text = m.role === "assistant" ? stripMarkdownMarkers(rawText) : rawText;
          return (
            <div key={m.id} style={m.role === "user" ? styles.userMsg : styles.genieMsg}>
              <strong style={styles.roleLabel}>{m.role === "user" ? "You" : "Genie"}</strong>
              <div style={styles.msgBody}>{text || (isBusy ? "Thinking..." : "")}</div>
            </div>
          );
        })}
        {isBusy && <p style={styles.status}>Genie is working...</p>}
        {error && <p style={styles.error}>Error: {error.message}</p>}
      </section>

      <form onSubmit={handleSend} style={styles.composer}>
        <input
          style={styles.composerInput}
          placeholder="e.g. Find spicy veg food under ₹300 nearby, no peanuts"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={isBusy}
        />
        <button type="submit" style={styles.button} disabled={isBusy || !input.trim()}>
          Send
        </button>
      </form>
    </main>
  );
}

const styles = {
  container: {
    maxWidth: 760,
    margin: "0 auto",
    padding: "1.25rem",
    fontFamily: "system-ui, -apple-system, sans-serif",
    display: "flex",
    flexDirection: "column" as const,
    gap: "1rem",
    minHeight: "100vh",
    boxSizing: "border-box" as const,
  },
  card: {
    border: "1px solid #e5e7eb",
    borderRadius: 12,
    padding: "1.5rem",
    marginTop: "2rem",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "1rem",
    borderBottom: "1px solid #e5e7eb",
    paddingBottom: "0.75rem",
  },
  title: { margin: 0, fontSize: "1.35rem" },
  subtitle: { margin: "0.25rem 0 0", color: "#4b5563", fontSize: "0.9rem" },
  tabs: { display: "flex", gap: "0.5rem", margin: "1rem 0" },
  tab: {
    padding: "0.45rem 0.9rem",
    border: "1px solid #d1d5db",
    borderRadius: 8,
    background: "#fff",
    cursor: "pointer",
  },
  tabActive: {
    padding: "0.45rem 0.9rem",
    border: "1px solid #111827",
    borderRadius: 8,
    background: "#111827",
    color: "#fff",
    cursor: "pointer",
  },
  form: { display: "flex", flexDirection: "column" as const, gap: "0.75rem" },
  input: {
    padding: "0.65rem 0.75rem",
    border: "1px solid #d1d5db",
    borderRadius: 8,
    fontSize: "0.95rem",
  },
  button: {
    padding: "0.65rem 1.1rem",
    border: "none",
    borderRadius: 8,
    background: "#111827",
    color: "#fff",
    fontSize: "0.95rem",
    cursor: "pointer",
  },
  logoutBtn: {
    padding: "0.45rem 0.85rem",
    border: "1px solid #d1d5db",
    borderRadius: 8,
    background: "#fff",
    cursor: "pointer",
  },
  chatBox: {
    flex: 1,
    border: "1px solid #e5e7eb",
    borderRadius: 12,
    padding: "1rem",
    display: "flex",
    flexDirection: "column" as const,
    gap: "0.75rem",
    overflowY: "auto" as const,
    minHeight: 360,
    background: "#fafafa",
  },
  empty: { color: "#6b7280", margin: "auto", textAlign: "center" as const },
  userMsg: {
    alignSelf: "flex-end",
    maxWidth: "80%",
    background: "#111827",
    color: "#fff",
    padding: "0.65rem 0.9rem",
    borderRadius: 12,
  },
  genieMsg: {
    alignSelf: "flex-start",
    maxWidth: "85%",
    background: "#fff",
    border: "1px solid #e5e7eb",
    padding: "0.65rem 0.9rem",
    borderRadius: 12,
  },
  roleLabel: { display: "block", fontSize: "0.75rem", opacity: 0.75, marginBottom: "0.2rem" },
  msgBody: { whiteSpace: "pre-wrap" as const, lineHeight: 1.45 },
  status: { color: "#6b7280", fontSize: "0.85rem", margin: 0 },
  error: { color: "#b91c1c", fontSize: "0.9rem", margin: 0 },
  composer: { display: "flex", gap: "0.5rem" },
  composerInput: {
    flex: 1,
    padding: "0.7rem 0.85rem",
    border: "1px solid #d1d5db",
    borderRadius: 8,
    fontSize: "0.95rem",
  },
};
