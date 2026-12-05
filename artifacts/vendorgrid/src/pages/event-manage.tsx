import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useAuth } from "@/hooks/use-auth";
import { useProfile } from "@/hooks/use-profile";
import { useEvent } from "@/hooks/use-events";
import { useEventRegistrations, useApproveApplication, useRejectApplication } from "@/hooks/use-registrations";
import { useEventCosts, useAddEventCost, useDeleteEventCost } from "@/hooks/use-event-costs";
import { EventMapEditor } from "@/components/EventMapEditor";
import { EVENT_COST_CATEGORIES } from "@shared/routes";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  ArrowLeft, Store, Map as MapIcon, Users, CreditCard, Wallet, Trash2,
  Loader2, AlertCircle, LogIn, Crown, ThumbsUp, ThumbsDown, Plus,
  CheckCircle2, Eye,
} from "lucide-react";

const PENDING_STATUSES = ["awaiting_approval", "intent_pending", "pending"];
const ACCEPTED_STATUSES = ["approved", "paid"];

function formatCurrency(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function statusLabel(status: string) {
  switch (status) {
    case "awaiting_approval": return "Application";
    case "intent_pending": return "Vending Intent";
    case "pending": return "Awaiting Payment";
    case "approved": return "Accepted";
    case "paid": return "Confirmed";
    case "rejected": return "Declined";
    case "canceled": return "Canceled";
    default: return status;
  }
}

function costLabel(cost: { category: string; customLabel: string | null }) {
  if (cost.category === "custom") return cost.customLabel || "Custom";
  return EVENT_COST_CATEGORIES.find((c: { value: string; label: string }) => c.value === cost.category)?.label || cost.category;
}

export default function EventManagePage() {
  const { id } = useParams();
  const eventId = Number(id);
  const [, setLocation] = useLocation();
  const { user, isAuthenticated } = useAuth();
  const { data: profileData } = useProfile();
  const profile = profileData?.profile;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: event, isLoading: loadingEvent } = useEvent(eventId);
  const { data: registrations = [] } = useEventRegistrations(eventId);

  const isOwnerOrAdmin = !!event && (event.createdBy === user?.id || profile?.isAdmin === true);
  const isProOwner = profile?.isAdmin === true ||
    ((profile?.subscriptionTier === "vendor_pro" || profile?.subscriptionTier === "event_owner_pro") &&
      profile?.subscriptionStatus === "active");

  const approveApplication = useApproveApplication(eventId);
  const rejectApplication = useRejectApplication(eventId);
  const { data: costsData, isLoading: loadingCosts } = useEventCosts(eventId);
  const costs = costsData?.costs || [];
  const costsUnavailable = costsData?.unavailable === true;
  const addCost = useAddEventCost(eventId);
  const deleteCost = useDeleteEventCost(eventId);

  // ---- Cost form state ----
  const [costCategory, setCostCategory] = useState("space_rental");
  const [costCustomLabel, setCostCustomLabel] = useState("");
  const [costAmount, setCostAmount] = useState("");

  // ---- Payments (Stripe / Square) ----
  const { data: connectStatus } = useQuery<any>({
    queryKey: ["/api/connect/status"],
    queryFn: async () => {
      const res = await fetch("/api/connect/status", { credentials: "include" });
      if (res.status === 403) return { proRequired: true };
      if (!res.ok) return null;
      return res.json();
    },
    enabled: isOwnerOrAdmin,
    retry: false,
  });
  const refetchConnect = () => queryClient.invalidateQueries({ queryKey: ["/api/connect/status"] });
  const [squareForm, setSquareForm] = useState({ accessToken: "", locationId: "" });
  const [squareFormVisible, setSquareFormVisible] = useState(false);
  const { mutate: startStripeConnect, isPending: isStartingStripe } = useMutation({
    mutationFn: async () => {
      const r = await apiRequest("POST", "/api/connect/stripe/start", { returnTo: `/events/${eventId}/manage` });
      return r.json();
    },
    onSuccess: (data: any) => { if (data?.url) window.location.href = data.url; },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const { mutate: verifyStripe } = useMutation({
    mutationFn: async () => { const r = await apiRequest("POST", "/api/connect/stripe/verify"); return r.json(); },
    onSuccess: () => { refetchConnect(); toast({ title: "Stripe account verified!" }); },
    onError: () => toast({ title: "Verification pending", description: "Please complete Stripe onboarding first.", variant: "destructive" }),
  });
  const { mutate: disconnectStripe, isPending: isDisconnectingStripe } = useMutation({
    mutationFn: async () => { const r = await apiRequest("DELETE", "/api/connect/stripe"); return r.json(); },
    onSuccess: () => { refetchConnect(); toast({ title: "Stripe disconnected" }); },
  });
  const { mutate: saveSquare, isPending: isSavingSquare } = useMutation({
    mutationFn: async (data: { accessToken: string; locationId: string }) => { const r = await apiRequest("POST", "/api/connect/square", data); return r.json(); },
    onSuccess: () => { refetchConnect(); setSquareForm({ accessToken: "", locationId: "" }); setSquareFormVisible(false); toast({ title: "Square connected!" }); },
    onError: (e: any) => toast({ title: "Square connection failed", description: e.message, variant: "destructive" }),
  });
  const { mutate: disconnectSquare, isPending: isDisconnectingSquare } = useMutation({
    mutationFn: async () => { const r = await apiRequest("DELETE", "/api/connect/square"); return r.json(); },
    onSuccess: () => { refetchConnect(); toast({ title: "Square disconnected" }); },
  });

  // Handle return from Stripe Connect onboarding — lands back here via returnTo.
  // Waits until ownership is confirmed (the event loads after mount), then
  // verifies once and cleans the query params.
  const stripeReturnHandled = useRef(false);
  useEffect(() => {
    if (stripeReturnHandled.current || !isOwnerOrAdmin) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect") === "stripe" && params.get("result") === "success") {
      stripeReturnHandled.current = true;
      verifyStripe();
      setLocation(`/events/${eventId}/manage`, { replace: true });
    }
    // One-shot check once ownership is known; verifyStripe is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwnerOrAdmin, eventId]);

  // ---- Derived data ----
  const pendingRegs = useMemo(
    () => (registrations || []).filter((r: any) => PENDING_STATUSES.includes(r.status)),
    [registrations],
  );
  const acceptedRegs = useMemo(
    () => (registrations || []).filter((r: any) => ACCEPTED_STATUSES.includes(r.status)),
    [registrations],
  );
  const totalCostCents = useMemo(() => costs.reduce((s, c) => s + (c.amountCents || 0), 0), [costs]);
  const totalRevenueCents = useMemo(
    () => (registrations || []).filter((r: any) => r.status === "paid").reduce((s: number, r: any) => s + (r.amountCents || 0), 0),
    [registrations],
  );
  const totalProfitCents = totalRevenueCents - totalCostCents;
  const tally = useMemo(() => {
    const map = new Map<string, { applied: number; registered: number }>();
    for (const r of registrations || []) {
      const category = (r.vendorCategory as string) || "Uncategorized";
      const entry = map.get(category) || { applied: 0, registered: 0 };
      if (PENDING_STATUSES.includes(r.status)) entry.applied += 1;
      else if (ACCEPTED_STATUSES.includes(r.status)) entry.registered += 1;
      else continue;
      map.set(category, entry);
    }
    return [...map.entries()]
      .map(([category, counts]) => ({ category, ...counts, total: counts.applied + counts.registered }))
      .sort((a, b) => b.total - a.total);
  }, [registrations]);

  const handleAddCost = () => {
    const parsed = parseFloat(costAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      toast({ title: "Enter a cost amount", description: "The price must be more than $0.00.", variant: "destructive" });
      return;
    }
    if (costCategory === "custom" && !costCustomLabel.trim()) {
      toast({ title: "Name the custom category", description: "Type in the cost category for a custom entry.", variant: "destructive" });
      return;
    }
    addCost.mutate(
      { category: costCategory, customLabel: costCategory === "custom" ? costCustomLabel.trim() : undefined, amountCents: Math.round(parsed * 100) },
      {
        onSuccess: () => {
          setCostAmount("");
          setCostCustomLabel("");
        },
      },
    );
  };

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto py-16 md:py-24">
        <div className="bg-card border border-border/60 rounded-3xl p-8 md:p-10 text-center shadow-sm">
          <div className="w-16 h-16 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mx-auto mb-5">
            <Store className="w-8 h-8" />
          </div>
          <h1 className="text-3xl font-display font-bold mb-3">Manage Your Market</h1>
          <p className="text-muted-foreground mb-7">Sign in to manage this event.</p>
          <Button asChild className="rounded-xl px-7">
            <a href="/auth"><LogIn className="w-4 h-4 mr-2" />Sign In</a>
          </Button>
        </div>
      </div>
    );
  }

  if (loadingEvent) {
    return (
      <div className="max-w-4xl mx-auto py-4 md:py-8 space-y-4">
        {[1, 2, 3].map(i => (
          <div key={i} className="bg-card border border-border/50 rounded-2xl h-32 animate-pulse" />
        ))}
      </div>
    );
  }

  if (!event) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center">
        <h1 className="text-2xl font-display font-bold mb-2">Event not found</h1>
        <p className="text-muted-foreground mb-6">This event may have been removed.</p>
        <Button asChild variant="outline" className="rounded-xl"><Link href="/manage-markets">Back to Manage Markets</Link></Button>
      </div>
    );
  }

  if (!isOwnerOrAdmin) {
    return (
      <div className="max-w-xl mx-auto py-16 md:py-24">
        <div className="bg-card border border-border/60 rounded-3xl p-8 md:p-10 text-center shadow-sm">
          <div className="w-16 h-16 bg-destructive/10 text-destructive rounded-2xl flex items-center justify-center mx-auto mb-5">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h1 className="text-3xl font-display font-bold mb-3">Not your market</h1>
          <p className="text-muted-foreground mb-7">Only the event owner can manage this market.</p>
          <Button asChild variant="outline" className="rounded-xl px-7">
            <Link href={`/events/${event.id}`}><Eye className="w-4 h-4 mr-2" />View Event Page</Link>
          </Button>
        </div>
      </div>
    );
  }

  const eventDate = new Date(event.date);

  return (
    <div className="max-w-4xl mx-auto py-4 md:py-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <header className="mb-8">
        <Link href="/manage-markets" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
          <ArrowLeft className="w-4 h-4" />Back to Manage Markets
        </Link>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Badge className="bg-primary/10 text-primary border border-primary/20">Go To Market</Badge>
              {event.canceledAt && <Badge variant="destructive">Canceled</Badge>}
            </div>
            <h1 className="text-3xl md:text-4xl font-display font-bold text-foreground tracking-tight">{event.title}</h1>
            <p className="text-muted-foreground mt-2">
              {isNaN(eventDate.getTime()) ? "Date TBA" : format(eventDate, "EEEE, MMM d, yyyy · h:mm a")}
              {event.location ? ` · ${event.location}` : ""}
            </p>
          </div>
          <Button asChild variant="outline" className="rounded-xl shrink-0">
            <Link href={`/events/${event.id}`}><Eye className="w-4 h-4 mr-2" />View Event Page</Link>
          </Button>
        </div>
      </header>

      <div className="space-y-8">
        {/* 1. Event map */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1 flex items-center gap-2">
            <MapIcon className="w-5 h-5 text-primary" />Event Map
          </h2>
          <p className="text-sm text-muted-foreground mb-4">Build the floor plan and assign vendor spots. Booked spots show the vendor's name.</p>
          {isProOwner ? (
            <EventMapEditor eventId={eventId} registrations={registrations} />
          ) : (
            <div className="p-6 bg-card border border-border/60 rounded-2xl text-center">
              <Crown className="w-8 h-8 text-primary mx-auto mb-3" />
              <p className="font-semibold mb-1">Event maps are a Pro feature</p>
              <p className="text-sm text-muted-foreground mb-4">Upgrade to Pro to build a map for this market.</p>
              <Button asChild className="rounded-xl"><Link href="/upgrade">Upgrade to Pro</Link></Button>
            </div>
          )}
        </section>

        {/* 2. Vendors */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1 flex items-center gap-2">
            <Users className="w-5 h-5 text-primary" />Vendors
          </h2>
          <p className="text-sm text-muted-foreground mb-4">Review applications and confirm vendors for this market.</p>

          <Card className="mb-4">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Pending Registration <Badge variant="secondary" className="ml-1">{pendingRegs.length}</Badge></CardTitle>
              <CardDescription>Vendors waiting for your approval — applications, vending intents, and unpaid registrations.</CardDescription>
            </CardHeader>
            <CardContent>
              {pendingRegs.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No vendors waiting for approval.</p>
              ) : (
                <div className="space-y-3">
                  {pendingRegs.map((r: any) => (
                    <div key={r.id} className="flex items-center gap-4 p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-2xl" data-testid={`pending-vendor-${r.id}`}>
                      <Avatar className="w-10 h-10"><AvatarImage src={r.vendorAvatar || ""} /><AvatarFallback><Store className="w-4 h-4" /></AvatarFallback></Avatar>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold truncate">{r.vendorName || "Vendor"}</p>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">{statusLabel(r.status)}</Badge>
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">{r.vendorCategory || "Uncategorized"}</Badge>
                          {r.spotName && <span className="text-xs text-muted-foreground">Spot: {r.spotName}</span>}
                          {r.amountCents > 0 && <span className="text-xs text-muted-foreground">{formatCurrency(r.amountCents)}</span>}
                          <span className="text-xs text-muted-foreground">{r.createdAt ? format(new Date(r.createdAt), "MMM d, h:mm a") : ""}</span>
                        </div>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          className="rounded-xl gap-1.5 h-8 text-xs border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                          onClick={() => rejectApplication.mutate(r.id)}
                          disabled={rejectApplication.isPending}
                          data-testid={`button-decline-${r.id}`}
                        >
                          <ThumbsDown className="w-3.5 h-3.5" />Decline
                        </Button>
                        <Button
                          size="sm"
                          className="rounded-xl gap-1.5 h-8 text-xs bg-green-600 hover:bg-green-700"
                          onClick={() => approveApplication.mutate(r.id)}
                          disabled={approveApplication.isPending}
                          data-testid={`button-accept-${r.id}`}
                        >
                          <ThumbsUp className="w-3.5 h-3.5" />Accept
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Accepted Vendors <Badge variant="secondary" className="ml-1">{acceptedRegs.length}</Badge></CardTitle>
              <CardDescription>Confirmed vendors for this market.</CardDescription>
            </CardHeader>
            <CardContent>
              {acceptedRegs.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No accepted vendors yet.</p>
              ) : (
                <div className="space-y-3">
                  {acceptedRegs.map((r: any) => (
                    <div key={r.id} className="flex items-center gap-4 p-4 bg-card rounded-2xl border border-border/50 shadow-sm" data-testid={`accepted-vendor-${r.id}`}>
                      <Avatar className="w-10 h-10"><AvatarImage src={r.vendorAvatar || ""} /><AvatarFallback><Store className="w-4 h-4" /></AvatarFallback></Avatar>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold truncate">{r.vendorName || "Vendor"}</p>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">{r.vendorCategory || "Uncategorized"}</Badge>
                          {r.spotName && <span className="text-xs text-muted-foreground">Spot: {r.spotName}</span>}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        {r.amountCents > 0 && <p className="text-sm font-medium">{formatCurrency(r.amountCents)}</p>}
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-green-700 border-green-300 dark:text-green-400">{statusLabel(r.status)}</Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        {/* 3. Payments */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1 flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-primary" />Payments
          </h2>
          <p className="text-sm text-muted-foreground mb-4">Connect a payment processor so vendors can pay for spaces directly to you.</p>
          {connectStatus?.proRequired ? (
            <div className="p-6 bg-card border border-border/60 rounded-2xl text-center">
              <Crown className="w-8 h-8 text-primary mx-auto mb-3" />
              <p className="font-semibold mb-1">Connecting Stripe or Square requires Pro</p>
              <p className="text-sm text-muted-foreground mb-4">Upgrade to Pro to take vendor payments through VendorGrid.</p>
              <Button asChild className="rounded-xl"><Link href="/upgrade">Upgrade to Pro</Link></Button>
            </div>
          ) : connectStatus === null ? (
            <div className="p-6 bg-card border border-border/60 rounded-2xl text-center">
              <p className="text-sm text-muted-foreground">Couldn't load your payment connections. You can manage them on your <Link href="/profile?tab=payments" className="text-primary hover:underline">profile payments tab</Link>.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Stripe */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Stripe</CardTitle>
                  <CardDescription>Take card payments through Stripe Connect.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {connectStatus?.stripe?.onboarded ? (
                    <>
                      <p className="text-sm flex items-center gap-2 text-green-700 dark:text-green-400"><CheckCircle2 className="w-4 h-4" />Connected</p>
                      <p className="text-xs text-muted-foreground break-all">Account ID: <code className="bg-muted px-1.5 py-0.5 rounded">{connectStatus.stripe.accountId}</code></p>
                      <Button size="sm" variant="outline" className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => disconnectStripe()} disabled={isDisconnectingStripe} data-testid="button-disconnect-stripe">
                        {isDisconnectingStripe ? <Loader2 className="w-4 h-4 animate-spin" /> : "Disconnect"}
                      </Button>
                    </>
                  ) : connectStatus?.stripe ? (
                    <>
                      <p className="text-sm text-amber-700 dark:text-amber-400">Onboarding started but not finished.</p>
                      <Button size="sm" className="rounded-xl" onClick={() => startStripeConnect()} disabled={isStartingStripe} data-testid="button-continue-stripe-onboarding">
                        {isStartingStripe ? <Loader2 className="w-4 h-4 animate-spin" /> : "Continue Onboarding"}
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">Not connected.</p>
                      <Button size="sm" className="rounded-xl" onClick={() => startStripeConnect()} disabled={isStartingStripe} data-testid="button-connect-stripe">
                        {isStartingStripe ? <Loader2 className="w-4 h-4 animate-spin" /> : "Connect Stripe"}
                      </Button>
                    </>
                  )}
                </CardContent>
              </Card>
              {/* Square */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Square</CardTitle>
                  <CardDescription>Take payments through your Square account.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {connectStatus?.square ? (
                    <>
                      <p className="text-sm flex items-center gap-2 text-green-700 dark:text-green-400"><CheckCircle2 className="w-4 h-4" />Connected</p>
                      <p className="text-xs text-muted-foreground break-all">Location ID: <code className="bg-muted px-1.5 py-0.5 rounded">{connectStatus.square.locationId}</code></p>
                      <Button size="sm" variant="outline" className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => disconnectSquare()} disabled={isDisconnectingSquare} data-testid="button-disconnect-square">
                        {isDisconnectingSquare ? <Loader2 className="w-4 h-4 animate-spin" /> : "Disconnect"}
                      </Button>
                    </>
                  ) : squareFormVisible ? (
                    <>
                      <Input
                        placeholder="Square access token"
                        value={squareForm.accessToken}
                        onChange={e => setSquareForm(f => ({ ...f, accessToken: e.target.value }))}
                        className="rounded-xl"
                        data-testid="input-square-token"
                      />
                      <Input
                        placeholder="Square location ID"
                        value={squareForm.locationId}
                        onChange={e => setSquareForm(f => ({ ...f, locationId: e.target.value }))}
                        className="rounded-xl"
                        data-testid="input-square-location"
                      />
                      <div className="flex gap-2">
                        <Button size="sm" className="rounded-xl" onClick={() => saveSquare(squareForm)} disabled={isSavingSquare || !squareForm.accessToken.trim() || !squareForm.locationId.trim()} data-testid="button-save-square">
                          {isSavingSquare ? <Loader2 className="w-4 h-4 animate-spin" /> : "Connect Square"}
                        </Button>
                        <Button size="sm" variant="outline" className="rounded-xl" onClick={() => setSquareFormVisible(false)}>Cancel</Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">Not connected.</p>
                      <Button size="sm" className="rounded-xl" onClick={() => setSquareFormVisible(true)} data-testid="button-connect-square">Connect Square</Button>
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </section>

        {/* 4. Costs */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1 flex items-center gap-2">
            <Wallet className="w-5 h-5 text-primary" />Event Costs
          </h2>
          <p className="text-sm text-muted-foreground mb-4">Log what this market costs you — space rental, marketing, supplies, decorations, or a custom category.</p>
          {costsUnavailable ? (
            <div className="p-6 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-2xl flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-800 dark:text-amber-300">Costs aren't available yet</p>
                <p className="text-sm text-amber-700 dark:text-amber-400">The event-costs setup still needs to be run in the database. Everything else on this page works — costs will appear here once that's done.</p>
              </div>
            </div>
          ) : (
            <Card>
              <CardContent className="pt-6 space-y-4">
                {loadingCosts ? (
                  <div className="flex justify-center py-6"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
                ) : costs.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">No costs logged yet. Add your first cost below.</p>
                ) : (
                  <div className="space-y-2">
                    {costs.map((c: any) => (
                      <div key={c.id} className="flex items-center gap-3 p-3 bg-muted/40 rounded-xl border border-border/50" data-testid={`cost-${c.id}`}>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold truncate">{costLabel(c)}</p>
                          <p className="text-xs text-muted-foreground">{c.createdAt ? format(new Date(c.createdAt), "MMM d, yyyy") : ""}</p>
                        </div>
                        <p className="text-sm font-medium shrink-0">{formatCurrency(c.amountCents)}</p>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="rounded-xl h-8 w-8 p-0 text-muted-foreground hover:text-destructive shrink-0"
                          onClick={() => deleteCost.mutate(c.id)}
                          disabled={deleteCost.isPending}
                          aria-label={`Remove ${costLabel(c)} cost`}
                          data-testid={`button-delete-cost-${c.id}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="border-t border-border/50 pt-4">
                  <div className="flex flex-wrap gap-3 items-end">
                    <div className="flex-1 min-w-[160px]">
                      <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Category</label>
                      <Select value={costCategory} onValueChange={v => setCostCategory(v)}>
                        <SelectTrigger className="rounded-xl" data-testid="select-cost-category">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {EVENT_COST_CATEGORIES.map((c: { value: string; label: string }) => (
                            <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {costCategory === "custom" && (
                      <div className="flex-1 min-w-[160px]">
                        <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Custom category</label>
                        <Input
                          placeholder="e.g. Photography"
                          value={costCustomLabel}
                          onChange={e => setCostCustomLabel(e.target.value)}
                          className="rounded-xl"
                          data-testid="input-cost-custom-label"
                        />
                      </div>
                    )}
                    <div className="flex-1 min-w-[140px]">
                      <label className="text-xs font-semibold text-muted-foreground mb-1.5 block">Price</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                        <Input
                          inputMode="decimal"
                          placeholder="0.00"
                          value={costAmount}
                          onChange={e => setCostAmount(e.target.value)}
                          className="rounded-xl pl-7"
                          data-testid="input-cost-amount"
                        />
                      </div>
                    </div>
                    <Button className="rounded-xl gap-1.5 shrink-0" onClick={handleAddCost} disabled={addCost.isPending} data-testid="button-add-cost">
                      {addCost.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}Add Cost
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </section>

        {/* 5. Totals */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1">Totals</h2>
          <p className="text-sm text-muted-foreground mb-4">Revenue counts paid vendor registrations only. Profit is revenue minus costs.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card>
              <CardHeader className="pb-2"><CardDescription>Total Cost</CardDescription></CardHeader>
              <CardContent><p className="text-2xl font-display font-bold">{costsUnavailable ? "—" : formatCurrency(totalCostCents)}</p></CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardDescription>Total Revenue</CardDescription></CardHeader>
              <CardContent><p className="text-2xl font-display font-bold">{formatCurrency(totalRevenueCents)}</p></CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardDescription>Total Profit</CardDescription></CardHeader>
              <CardContent>
                <p className={`text-2xl font-display font-bold ${!costsUnavailable && totalProfitCents < 0 ? "text-destructive" : ""}`}>
                  {costsUnavailable ? "—" : formatCurrency(totalProfitCents)}
                </p>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* 6. Vendor category tally */}
        <section>
          <h2 className="text-xl font-display font-bold mb-1">Vendors by Category</h2>
          <p className="text-sm text-muted-foreground mb-4">How many vendors in each category have applied, and how many are registered. Vendors who haven't picked a category show as Uncategorized.</p>
          <Card>
            <CardContent className="pt-6">
              {tally.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No vendors yet — the tally will fill in as vendors apply.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-muted-foreground border-b border-border/60">
                        <th className="font-semibold py-2 pr-4">Category</th>
                        <th className="font-semibold py-2 pr-4 text-right">Applied</th>
                        <th className="font-semibold py-2 text-right">Registered</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tally.map(row => (
                        <tr key={row.category} className="border-b border-border/40 last:border-0">
                          <td className="py-2.5 pr-4 font-medium">{row.category}</td>
                          <td className="py-2.5 pr-4 text-right">{row.applied}</td>
                          <td className="py-2.5 text-right">{row.registered}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
