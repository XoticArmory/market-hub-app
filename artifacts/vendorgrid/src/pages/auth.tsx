import { useState, useEffect, useRef } from "react";
import { useLocation, useSearch } from "wouter";
import { supabase } from "@/lib/supabase";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Store, Mail, Lock, Eye, EyeOff, ArrowRight, Loader2 } from "lucide-react";

export default function AuthPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const { isAuthenticated, isLoading } = useAuth();
  const [mode, setMode] = useState<"login" | "signup">(
    new URLSearchParams(search).get("mode") === "signup" ? "signup" : "login"
  );

  const nextParam = new URLSearchParams(search).get("next") || "/";

  useEffect(() => {
    if (!isLoading && isAuthenticated) setLocation(nextParam);
  }, [isAuthenticated, isLoading]);

  // Sync mode when URL search params change (e.g. navigating back from tour)
  useEffect(() => {
    const m = new URLSearchParams(search).get("mode");
    if (m === "signup") setMode("signup");
    else if (m === "login") setMode("login");
  }, [search]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [resending, setResending] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const exchangingRef = useRef(false);

  const confirmationReturn = `${window.location.origin}/auth?mode=login&next=${encodeURIComponent(nextParam)}`;

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => setResendCooldown(current => current - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);

    try {
      if (mode === "signup") {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim().toLowerCase(),
          password,
          options: {
            data: { first_name: firstName, last_name: lastName },
            emailRedirectTo: confirmationReturn,
          },
        });
        if (signUpError) throw signUpError;
        if (data.session) {
          await exchangeToken(data.session.access_token);
        } else {
          setSuccess(
            nextParam.startsWith("/upgrade")
              ? "Check your email to confirm your account. After confirmation, you'll continue to your selected Pro plan."
              : "Check your email to confirm your account. After confirmation, you'll be signed in to your free account."
          );
          setResendCooldown(60);
          setMode("login");
        }
      } else {
        const { data, error: signInError } = await supabase.auth.signInWithPassword({ email, password });
        if (signInError) throw signInError;
        if (data.session) {
          await exchangeToken(data.session.access_token);
        }
      }
    } catch (err: any) {
      setError(err.message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setError("Enter the email address you used to create your account.");
      return;
    }

    setError("");
    setSuccess("");
    setResending(true);
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: normalizedEmail,
        options: { emailRedirectTo: confirmationReturn },
      });
      if (resendError) {
        if (/rate limit/i.test(resendError.message)) {
          throw new Error("Supabase has temporarily limited verification emails. Please wait a few minutes, then try again.");
        }
        throw resendError;
      }
      setSuccess(`A new verification link was sent to ${normalizedEmail}. Check your inbox and spam folder.`);
      setResendCooldown(60);
    } catch (err: any) {
      setError(err.message || "Unable to resend the verification email.");
    } finally {
      setResending(false);
    }
  };

  const exchangeToken = async (access_token: string) => {
    if (exchangingRef.current) return;
    exchangingRef.current = true;
    try {
      const res = await fetch("/api/auth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ access_token }),
      });
      if (!res.ok) throw new Error("Failed to authenticate with server");
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/profile"] });
      setLocation(nextParam);
    } finally {
      exchangingRef.current = false;
    }
  };

  useEffect(() => {
    if (isLoading || isAuthenticated) return;
    supabase.auth.getSession().then(({ data }) => {
      const accessToken = data.session?.access_token;
      if (accessToken) exchangeToken(accessToken).catch((err) => setError(err.message || "Failed to finish signing in."));
    });
  }, [isAuthenticated, isLoading, nextParam]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-background to-primary/5 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-primary to-amber-500 text-white shadow-xl mb-4">
            <Store className="w-8 h-8" />
          </div>
          <h1 className="text-3xl font-display font-bold text-foreground mb-1">VendorGrid</h1>
          <p className="text-muted-foreground text-sm">Artisan Market Platform</p>
        </div>

        <div className="bg-card rounded-3xl shadow-2xl border border-border/50 overflow-hidden">
          <div className="flex border-b border-border/50">
            <button
              data-testid="tab-login"
              className={`flex-1 py-4 text-sm font-semibold transition-colors ${mode === "login" ? "bg-primary/5 text-primary border-b-2 border-primary" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => { setMode("login"); setError(""); setSuccess(""); }}
            >
              Sign In
            </button>
            <button
              data-testid="tab-signup"
              className={`flex-1 py-4 text-sm font-semibold transition-colors ${mode === "signup" ? "bg-primary/5 text-primary border-b-2 border-primary" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => { setMode("signup"); setError(""); setSuccess(""); }}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="p-8 space-y-4">
            {mode === "signup" && (
              <p className="text-center text-sm font-medium text-primary">Free forever — no credit card required</p>
            )}
            {mode === "signup" && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">First Name</label>
                  <Input
                    data-testid="input-first-name"
                    value={firstName}
                    onChange={e => setFirstName(e.target.value)}
                    placeholder="Jane"
                    required
                    className="h-11 rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Last Name</label>
                  <Input
                    data-testid="input-last-name"
                    value={lastName}
                    onChange={e => setLastName(e.target.value)}
                    placeholder="Smith"
                    className="h-11 rounded-xl"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  data-testid="input-email"
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  className="h-11 pl-10 rounded-xl"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  data-testid="input-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={mode === "signup" ? "At least 6 characters" : "Your password"}
                  required
                  minLength={6}
                  className="h-11 pl-10 pr-10 rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(s => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div data-testid="error-message" className="text-sm text-destructive bg-destructive/10 rounded-xl px-4 py-3 border border-destructive/20">
                {error}
              </div>
            )}

            {success && (
              <div data-testid="success-message" className="text-sm text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-950/30 rounded-xl px-4 py-3 border border-green-200 dark:border-green-800">
                {success}
              </div>
            )}

            <Button
              data-testid="button-submit"
              type="submit"
              disabled={loading}
              className="w-full h-12 rounded-xl bg-gradient-to-r from-primary to-amber-500 text-base font-semibold mt-2"
            >
              {loading ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" />{mode === "login" ? "Signing in..." : "Creating account..."}</>
              ) : (
                <>{mode === "login" ? "Sign In" : "Create Account"} <ArrowRight className="w-4 h-4 ml-2" /></>
              )}
            </Button>

            {mode === "login" && (
              <Button
                data-testid="button-resend-verification"
                type="button"
                variant="outline"
                disabled={resending || resendCooldown > 0}
                onClick={handleResendVerification}
                className="w-full h-11 rounded-xl"
              >
                {resending ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Sending verification email...</>
                ) : resendCooldown > 0 ? (
                  `Resend verification email in ${resendCooldown}s`
                ) : (
                  <><Mail className="w-4 h-4 mr-2" />Resend verification email</>
                )}
              </Button>
            )}
          </form>

          <div className="px-8 pb-8 -mt-2 text-center">
            <p className="text-xs text-muted-foreground">
              {mode === "login" ? "Don't have an account? " : "Already have an account? "}
              <button
                className="text-primary font-semibold hover:underline"
                onClick={() => {
                  if (mode === "login") {
                    setMode("signup");
                    setError("");
                    setSuccess("");
                  } else {
                    setMode("login");
                    setError("");
                    setSuccess("");
                  }
                }}
              >
                {mode === "login" ? "Create one free" : "Sign in"}
              </button>
            </p>
          </div>
        </div>

        <p className="text-center text-xs text-muted-foreground mt-6">
          By continuing, you agree to VendorGrid's Terms of Service and Privacy Policy.
        </p>
      </div>
    </div>
  );
}
