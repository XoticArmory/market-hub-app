import { useState, type ReactNode } from "react";
import { useLocation, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useProfile } from "@/hooks/use-profile";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowLeft, Target, TrendingUp, TrendingDown, Minus, Package,
  DollarSign, Loader2, Crown, AlertTriangle, Trash2, BarChart3,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

interface AnalysisRow {
  catalogItemId: number;
  itemName: string;
  eventId: number;
  eventTitle: string;
  eventDate: string;
  quantityAssigned: number;
  totalSold: number;
  priceCents: number;
}

interface OrphanSale {
  catalogItemId: number;
  itemName: string;
  eventId: number;
  eventTitle: string;
  totalSold: number;
}

interface AnalysisResponse {
  year: number;
  years: number[];
  rows: AnalysisRow[];
  orphanSales: OrphanSale[];
}

type RecAction = "Increase" | "Stay" | "Decrease" | "Drop" | "Check allocation";

interface Recommendation extends AnalysisRow {
  sellThrough: number | null; // fraction sold / allocated; null when allocated is 0
  recommended: number;
  changePct: number | null; // null when allocated is 0
  action: RecAction;
  lowConfidence: boolean;
}

const TARGET_SELL_THROUGH = 0.5;

function formatPrice(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** Recommendation for one (item, event) row, targeting 50% sell-through. */
function recommend(row: AnalysisRow, tolerancePct: number): Recommendation | null {
  const allocated = row.quantityAssigned;
  const sold = row.totalSold;
  // No signal at all — nothing to recommend.
  if (allocated === 0 && sold === 0) return null;
  const lowConfidence = allocated > 0 && allocated < 5;
  if (allocated === 0) {
    // Sold without any allocation: never divide by zero, flag for review.
    return {
      ...row,
      sellThrough: null,
      recommended: Math.round(sold / TARGET_SELL_THROUGH),
      changePct: null,
      action: "Check allocation",
      lowConfidence: false,
    };
  }
  const sellThrough = sold / allocated;
  if (sold === 0) {
    return { ...row, sellThrough, recommended: 0, changePct: -100, action: "Drop", lowConfidence };
  }
  // 1e-9 epsilon: 11/20 is exactly 55% on paper, but in floating point
  // 11/20 - 0.5 === 0.050000000000000044, which would fall outside a ±5% band.
  if (Math.abs(sellThrough - TARGET_SELL_THROUGH) <= tolerancePct / 100 + 1e-9) {
    return { ...row, sellThrough, recommended: allocated, changePct: 0, action: "Stay", lowConfidence };
  }
  const recommended = Math.round(sold / TARGET_SELL_THROUGH);
  const changePct = Math.round(((recommended - allocated) / allocated) * 100);
  return {
    ...row,
    sellThrough,
    recommended,
    changePct,
    action: recommended > allocated ? "Increase" : "Decrease",
    lowConfidence,
  };
}

function actionBadge(action: RecAction) {
  switch (action) {
    case "Increase":
      return (
        <Badge className="bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/10 border-emerald-500/20">
          <TrendingUp className="w-3 h-3 mr-1" />Increase
        </Badge>
      );
    case "Stay":
      return (
        <Badge variant="secondary">
          <Minus className="w-3 h-3 mr-1" />Stay
        </Badge>
      );
    case "Decrease":
      return (
        <Badge className="bg-amber-500/10 text-amber-600 hover:bg-amber-500/10 border-amber-500/20">
          <TrendingDown className="w-3 h-3 mr-1" />Decrease
        </Badge>
      );
    case "Drop":
      return (
        <Badge className="bg-red-500/10 text-red-600 hover:bg-red-500/10 border-red-500/20">
          <Trash2 className="w-3 h-3 mr-1" />Drop
        </Badge>
      );
    case "Check allocation":
      return (
        <Badge className="bg-orange-500/10 text-orange-600 hover:bg-orange-500/10 border-orange-500/20">
          <AlertTriangle className="w-3 h-3 mr-1" />Check allocation
        </Badge>
      );
  }
}

export default function InventoryAnalysisPage() {
  const [, setLocation] = useLocation();
  const { data: profileData } = useProfile();
  const profile = profileData?.profile;
  const isPro = profile && (profile.subscriptionTier === "vendor_pro" || profile.subscriptionTier === "event_owner_pro") && profile.subscriptionStatus === "active";
  const isAdmin = profile?.isAdmin === true;
  const hasAccess = isPro || isAdmin;

  const [year, setYear] = useState<number | null>(null);
  const [tolerance, setTolerance] = useState(5);

  const { data, isLoading } = useQuery<AnalysisResponse>({
    queryKey: ["/api/vendor/inventory/analysis", year],
    queryFn: () =>
      fetch(
        year !== null ? `/api/vendor/inventory/analysis?year=${year}` : "/api/vendor/inventory/analysis",
        { credentials: "include" },
      ).then((r) => r.json()),
    enabled: !!hasAccess,
  });

  // Guard against malformed rows: without this a single bad row turns
  // every total on the page into NaN (same pattern as inventory-analytics).
  const rows = (data?.rows ?? []).map((r) => ({
    ...r,
    catalogItemId: Number(r.catalogItemId) || 0,
    eventId: Number(r.eventId) || 0,
    quantityAssigned: Number(r.quantityAssigned) || 0,
    totalSold: Number(r.totalSold) || 0,
    priceCents: Number(r.priceCents) || 0,
  }));
  const orphanSales = (data?.orphanSales ?? []).map((o) => ({
    ...o,
    catalogItemId: Number(o.catalogItemId) || 0,
    eventId: Number(o.eventId) || 0,
    totalSold: Number(o.totalSold) || 0,
  }));
  const years = (data?.years ?? []).map((y) => Number(y) || 0).filter((y) => y > 0);
  const effectiveYear = year ?? data?.year ?? null;

  // --- KPIs (year-scoped) ---
  const totalUnits = rows.reduce((s, r) => s + r.totalSold, 0);
  const totalRevenue = rows.reduce((s, r) => s + r.totalSold * r.priceCents, 0);
  const totalAllocated = rows.reduce((s, r) => s + r.quantityAssigned, 0);
  const overallSellThrough = totalAllocated > 0 ? Math.round((totalUnits / totalAllocated) * 100) : null;
  const itemsAnalyzed = new Set(rows.map((r) => r.catalogItemId)).size;

  // --- Pareto: items ranked by units sold ---
  const paretoMap = new Map<number, { catalogItemId: number; itemName: string; units: number; revenue: number }>();
  for (const r of rows) {
    const entry = paretoMap.get(r.catalogItemId) ?? { catalogItemId: r.catalogItemId, itemName: r.itemName, units: 0, revenue: 0 };
    entry.units += r.totalSold;
    entry.revenue += r.totalSold * r.priceCents;
    paretoMap.set(r.catalogItemId, entry);
  }
  const pareto = [...paretoMap.values()].sort((a, b) => b.units - a.units);
  let paretoCum = 0;
  const paretoRows = pareto.map((p, i) => {
    const share = totalUnits > 0 ? (p.units / totalUnits) * 100 : 0;
    paretoCum += share;
    return { ...p, rank: i + 1, sharePct: share, cumPct: paretoCum };
  });
  const chartData = pareto.slice(0, 10).map((p) => ({ name: truncate(p.itemName, 14), sold: p.units }));

  // --- Best event per item: most units sold; tie -> higher sell-through, then earliest date ---
  const bestByItem = new Map<number, { eventId: number; eventTitle: string; eventDate: string; sold: number; sellThrough: number | null; itemTotal: number }>();
  for (const r of rows) {
    const itemTotal = paretoMap.get(r.catalogItemId)?.units ?? 0;
    const sellThrough = r.quantityAssigned > 0 ? r.totalSold / r.quantityAssigned : null;
    const candidate = { eventId: r.eventId, eventTitle: r.eventTitle, eventDate: r.eventDate, sold: r.totalSold, sellThrough, itemTotal };
    const current = bestByItem.get(r.catalogItemId);
    if (!current) {
      bestByItem.set(r.catalogItemId, candidate);
      continue;
    }
    const currentSt = current.sellThrough ?? -1;
    const candidateSt = candidate.sellThrough ?? -1;
    if (
      candidate.sold > current.sold ||
      (candidate.sold === current.sold && candidateSt > currentSt) ||
      (candidate.sold === current.sold && candidateSt === currentSt && new Date(candidate.eventDate).getTime() < new Date(current.eventDate).getTime())
    ) {
      bestByItem.set(r.catalogItemId, candidate);
    }
  }
  const bestEvents = [...paretoMap.values()]
    .sort((a, b) => b.units - a.units)
    .map((p) => ({ ...p, best: bestByItem.get(p.catalogItemId)! }))
    .filter((p) => p.best);

  // --- Recommendations: one per (item, event), biggest moves first ---
  const recommendations = rows
    .map((r) => recommend(r, tolerance))
    .filter((r): r is Recommendation => r !== null)
    .sort((a, b) => {
      const av = a.changePct === null ? -1 : Math.abs(a.changePct);
      const bv = b.changePct === null ? -1 : Math.abs(b.changePct);
      return bv - av;
    });

  // --- Season totals per item: recommended total = sum of per-event recommendations ---
  const seasonMap = new Map<number, { catalogItemId: number; itemName: string; totalAllocated: number; totalSold: number; recommendedTotal: number }>();
  for (const rec of recommendations) {
    const entry = seasonMap.get(rec.catalogItemId) ?? { catalogItemId: rec.catalogItemId, itemName: rec.itemName, totalAllocated: 0, totalSold: 0, recommendedTotal: 0 };
    entry.totalAllocated += rec.quantityAssigned;
    entry.totalSold += rec.totalSold;
    entry.recommendedTotal += rec.recommended;
    seasonMap.set(rec.catalogItemId, entry);
  }
  const seasonTotals = [...seasonMap.values()]
    .map((s) => ({
      ...s,
      changePct: s.totalAllocated > 0 ? Math.round(((s.recommendedTotal - s.totalAllocated) / s.totalAllocated) * 100) : null,
    }))
    .sort((a, b) => b.totalSold - a.totalSold);

  if (profileData === undefined) {
    return (
      <div className="space-y-4 max-w-6xl mx-auto">
        <Skeleton className="h-10 w-64 rounded-xl" />
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center gap-4">
        <div className="w-16 h-16 rounded-2xl bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center">
          <Crown className="w-8 h-8 text-amber-500" />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-foreground">Pro Feature</h2>
          <p className="text-muted-foreground mt-1 max-w-sm">The Inventory Analysis is available for VendorGrid Pro subscribers.</p>
        </div>
        <Link href="/pro">
          <Button className="rounded-xl gap-2">
            <Crown className="w-4 h-4" />Upgrade to Pro
          </Button>
        </Link>
      </div>
    );
  }

  const bandLow = 50 - tolerance;
  const bandHigh = 50 + tolerance;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => setLocation("/inventory")} aria-label="Back to inventory" title="Back to inventory">
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-teal-500/10">
            <Target className="w-5 h-5 text-teal-600" />
          </div>
          <div>
            <h1 className="text-xl font-bold">Inventory Analysis</h1>
            <p className="text-sm text-muted-foreground">
              What sold, where it sold best, and what to bring next time{effectiveYear ? ` — ${effectiveYear}` : ""}
            </p>
          </div>
        </div>
      </div>

      {/* Controls */}
      <Card>
        <CardContent className="pt-4 flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Year</label>
            <Select
              value={effectiveYear !== null ? String(effectiveYear) : ""}
              onValueChange={(v) => setYear(Number(v) || null)}
              disabled={years.length === 0}
            >
              <SelectTrigger className="rounded-xl w-36" data-testid="select-analysis-year">
                <SelectValue placeholder="No years yet" />
              </SelectTrigger>
              <SelectContent>
                {years.map((y) => (
                  <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Stay band</label>
            <Select value={String(tolerance)} onValueChange={(v) => setTolerance(Number(v) || 5)}>
              <SelectTrigger className="rounded-xl w-56" data-testid="select-analysis-tolerance">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="5">±5% (45–55% stay)</SelectItem>
                <SelectItem value="10">±10% (40–60% stay)</SelectItem>
                <SelectItem value="15">±15% (35–65% stay)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-sm text-muted-foreground pb-2">
            Target: 50% sell-through. Within {bandLow}–{bandHigh}% → Stay.
          </p>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <BarChart3 className="w-10 h-10 mx-auto mb-3" />
          <p className="font-medium">No allocations in {effectiveYear ?? "this year"} yet</p>
          <p className="text-sm mt-1">Allocate items to events and log sales to see recommendations.</p>
          <Button className="mt-4" variant="outline" onClick={() => setLocation("/inventory")}>
            Go to Inventory
          </Button>
        </div>
      ) : (
        <>
          {/* KPI strip */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <MetricCard icon={<Package className="w-4 h-4" />} label="Units Sold" value={String(totalUnits)} color="text-emerald-600" />
            <MetricCard icon={<DollarSign className="w-4 h-4" />} label="Total Revenue" value={formatPrice(totalRevenue)} color="text-primary" />
            <MetricCard icon={<Package className="w-4 h-4" />} label="Total Allocated" value={String(totalAllocated)} color="text-violet-600" />
            <MetricCard icon={<Target className="w-4 h-4" />} label="Sell-through" value={overallSellThrough === null ? "—" : `${overallSellThrough}%`} color="text-blue-600" />
            <MetricCard icon={<BarChart3 className="w-4 h-4" />} label="Items Analyzed" value={String(itemsAnalyzed)} color="text-amber-600" />
          </div>

          {/* Pareto chart + table */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Best Sellers — Pareto</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {paretoRows.some((p) => p.units > 0) && (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={chartData} margin={{ top: 4, right: 8, left: -20, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                    <Tooltip
                      formatter={(val: number) => [`${val} sold`, "Units"]}
                      contentStyle={{ fontSize: 12 }}
                    />
                    <Bar dataKey="sold" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b">
                      <th className="py-2 pr-2 font-medium">#</th>
                      <th className="py-2 pr-2 font-medium">Item</th>
                      <th className="py-2 pr-2 font-medium text-right">Units sold</th>
                      <th className="py-2 pr-2 font-medium text-right">Revenue</th>
                      <th className="py-2 pr-2 font-medium text-right">% of units</th>
                      <th className="py-2 font-medium text-right">Cumulative %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paretoRows.map((p) => (
                      <tr key={p.catalogItemId} className="border-b last:border-0">
                        <td className="py-2 pr-2 text-muted-foreground">{p.rank}</td>
                        <td className="py-2 pr-2 font-medium">{p.itemName}</td>
                        <td className="py-2 pr-2 text-right font-semibold">{p.units}</td>
                        <td className="py-2 pr-2 text-right">{formatPrice(p.revenue)}</td>
                        <td className="py-2 pr-2 text-right">{p.sharePct.toFixed(1)}%</td>
                        <td className="py-2 text-right">{p.cumPct.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Best event per item */}
          {bestEvents.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Best Event per Item</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-muted-foreground border-b">
                        <th className="py-2 pr-2 font-medium">Item</th>
                        <th className="py-2 pr-2 font-medium">Best event</th>
                        <th className="py-2 pr-2 font-medium text-right">Sold there</th>
                        <th className="py-2 pr-2 font-medium text-right">% of item&apos;s sales</th>
                        <th className="py-2 font-medium text-right">Sell-through there</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bestEvents.map((p) => (
                        <tr key={p.catalogItemId} className="border-b last:border-0">
                          <td className="py-2 pr-2 font-medium">{p.itemName}</td>
                          <td className="py-2 pr-2">
                            {p.best.eventTitle}
                            <span className="text-muted-foreground"> · {formatDate(p.best.eventDate)}</span>
                          </td>
                          <td className="py-2 pr-2 text-right font-semibold">{p.best.sold}</td>
                          <td className="py-2 pr-2 text-right">
                            {p.best.itemTotal > 0 ? `${((p.best.sold / p.best.itemTotal) * 100).toFixed(1)}%` : "—"}
                          </td>
                          <td className="py-2 text-right">
                            {p.best.sellThrough === null ? "—" : `${Math.round(p.best.sellThrough * 100)}%`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Season totals per item */}
          {seasonTotals.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Next Season — Total Inventory per Item</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-muted-foreground border-b">
                        <th className="py-2 pr-2 font-medium">Item</th>
                        <th className="py-2 pr-2 font-medium text-right">Allocated</th>
                        <th className="py-2 pr-2 font-medium text-right">Sold</th>
                        <th className="py-2 pr-2 font-medium text-right">Recommended total</th>
                        <th className="py-2 font-medium text-right">Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seasonTotals.map((s) => (
                        <tr key={s.catalogItemId} className="border-b last:border-0">
                          <td className="py-2 pr-2 font-medium">{s.itemName}</td>
                          <td className="py-2 pr-2 text-right">{s.totalAllocated}</td>
                          <td className="py-2 pr-2 text-right">{s.totalSold}</td>
                          <td className="py-2 pr-2 text-right font-semibold">{s.recommendedTotal}</td>
                          <td className={`py-2 text-right font-semibold ${s.changePct === null ? "" : s.changePct > 0 ? "text-emerald-600" : s.changePct < 0 ? "text-amber-600" : ""}`}>
                            {s.changePct === null ? "—" : `${s.changePct > 0 ? "+" : ""}${s.changePct}%`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground mt-3">
                  Recommended total is the sum of the per-event recommendations below.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Recommendations */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recommended Stock per Item per Event</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b">
                      <th className="py-2 pr-2 font-medium">Item</th>
                      <th className="py-2 pr-2 font-medium">Event</th>
                      <th className="py-2 pr-2 font-medium text-right">Allocated</th>
                      <th className="py-2 pr-2 font-medium text-right">Sold</th>
                      <th className="py-2 pr-2 font-medium text-right">Sell-through</th>
                      <th className="py-2 pr-2 font-medium text-right">Recommended</th>
                      <th className="py-2 pr-2 font-medium text-right">Change</th>
                      <th className="py-2 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recommendations.map((rec) => (
                      <tr key={`${rec.catalogItemId}-${rec.eventId}`} className="border-b last:border-0">
                        <td className="py-2 pr-2 font-medium">
                          {rec.itemName}
                          {rec.lowConfidence && (
                            <span className="block text-xs text-muted-foreground font-normal">Low confidence — under 5 allocated</span>
                          )}
                        </td>
                        <td className="py-2 pr-2">
                          {rec.eventTitle}
                          <span className="text-muted-foreground"> · {formatDate(rec.eventDate)}</span>
                        </td>
                        <td className="py-2 pr-2 text-right">{rec.quantityAssigned}</td>
                        <td className="py-2 pr-2 text-right">{rec.totalSold}</td>
                        <td className="py-2 pr-2 text-right">
                          {rec.sellThrough === null ? "—" : `${Math.round(rec.sellThrough * 100)}%`}
                        </td>
                        <td className="py-2 pr-2 text-right font-semibold">{rec.recommended}</td>
                        <td className={`py-2 pr-2 text-right font-semibold ${rec.changePct === null ? "" : rec.changePct > 0 ? "text-emerald-600" : rec.changePct < 0 ? "text-amber-600" : ""}`}>
                          {rec.changePct === null ? "—" : `${rec.changePct > 0 ? "+" : ""}${rec.changePct}%`}
                        </td>
                        <td className="py-2 text-right">{actionBadge(rec.action)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Orphan sales */}
          {orphanSales.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Sales Without an Allocation</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  These sales have no matching allocation — the item may have been removed from the event after sales were logged.
                </p>
                {orphanSales.map((o) => (
                  <div key={`${o.catalogItemId}-${o.eventId}`} className="flex items-center justify-between p-3 rounded-lg border">
                    <div>
                      <p className="font-medium text-sm">{o.itemName}</p>
                      <p className="text-xs text-muted-foreground">{o.eventTitle}</p>
                    </div>
                    <span className="font-semibold text-sm">{o.totalSold} sold</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <p className="text-xs text-muted-foreground leading-relaxed">
            Sell-through = units sold ÷ units allocated to that event. Recommendations target 50% sell-through:
            recommended allocation = units sold ÷ 0.50. Rows within the selected band stay at current levels; sold 0 means
            Drop. Recommendations are advisory — they don&apos;t change any allocations. Unmet demand (orders taken after
            selling out) isn&apos;t tracked yet; sales above the allocated amount are the signal the tool uses.
          </p>
        </>
      )}
    </div>
  );
}

function MetricCard({
  icon, label, value, color,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  color: string;
}) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className={`flex items-center gap-1.5 mb-1 ${color}`}>
          {icon}
          <span className="text-xs font-medium uppercase tracking-wide">{label}</span>
        </div>
        <div className="text-2xl font-bold">{value}</div>
      </CardContent>
    </Card>
  );
}
