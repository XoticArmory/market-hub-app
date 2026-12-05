import { useState, useEffect, useMemo, useRef } from "react";
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { ImageUpload } from "@/components/image-upload";
import { useProfile, useUpsertProfile } from "@/hooks/use-profile";
import { useReferralCode, useCreateReferralCode } from "@/hooks/use-referral";
import { useAuth } from "@/hooks/use-auth";
import { usePortalSession } from "@/hooks/use-stripe";
import { useNotifications, useMarkAllRead } from "@/hooks/use-notifications";
import { useSendNotification } from "@/hooks/use-notifications";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { User, Package, Users, CreditCard, CheckCircle, Loader2, MapPin, ShieldCheck, Bell, Map, Star, Crown, Send, TrendingUp, Eye, ShoppingBag, Plus, Pencil, Trash2, DollarSign, Tag, XCircle, MessageSquare, MessageCircle, Search, ArrowLeft, Gift, Copy } from "lucide-react";
import { useLocation, useSearch, Link } from "wouter";
import { useEvents } from "@/hooks/use-events";
import { format } from "date-fns";
import { EventMapEditor } from "@/components/EventMapEditor";
import { useToast } from "@/hooks/use-toast";
import { VENDOR_CATEGORIES } from "@shared/routes";


const TIER_LABELS: Record<string, string> = {
  event_owner_pro: "VendorGrid Pro",
  vendor_pro: "VendorGrid Pro",
  free: "Free",
};

function tierToProfileType(_tier?: string | null, status?: string | null): string {
  if (status === "active") return "pro";
  return "general";
}

function _VendorAnalyticsTab_REMOVED({ userId }: { userId: string }) {
  const { toast } = useToast();

  // Inventory tracker state
  const [showItemDialog, setShowItemDialog] = useState(false);
  const [editingItem, setEditingItem] = useState<any>(null);
  const [itemForm, setItemForm] = useState({ eventId: "", itemName: "", quantityBrought: "", quantitySold: "", priceCents: "" });

  // Catalog state
  const [showCatalogDialog, setShowCatalogDialog] = useState(false);
  const [editingCatalog, setEditingCatalog] = useState<any>(null);
  const [catalogForm, setCatalogForm] = useState({ itemName: "", quantity: "", priceCents: "", imageUrl: "" });
  const [showAssignDialog, setShowAssignDialog] = useState(false);
  const [assigningItem, setAssigningItem] = useState<any>(null);
  const [assignEventId, setAssignEventId] = useState<string>("");
  const [assignQty, setAssignQty] = useState<string>("");

  const { data: analytics, isLoading } = useQuery<any>({
    queryKey: ["/api/vendor/analytics"],
  });

  const { data: inventory, isLoading: isLoadingInventory } = useQuery<any[]>({
    queryKey: ["/api/vendor/inventory"],
    queryFn: async () => {
      const res = await fetch("/api/vendor/inventory", { credentials: "include" });
      return res.json();
    },
  });

  const { data: catalogItems = [], isLoading: isLoadingCatalog } = useQuery<any[]>({
    queryKey: ["/api/vendor/catalog"],
  });

  const { data: allEvents = [] } = useQuery<any[]>({
    queryKey: ["/api/events"],
  });

  // Inventory mutations
  const createItem = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/vendor/inventory", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      setShowItemDialog(false);
      setItemForm({ eventId: "", itemName: "", quantityBrought: "", quantitySold: "", priceCents: "" });
      toast({ title: "Item added!" });
    },
  });

  const updateItem = useMutation({
    mutationFn: ({ id, ...data }: any) => apiRequest("PATCH", `/api/vendor/inventory/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      setShowItemDialog(false);
      setEditingItem(null);
      toast({ title: "Item updated!" });
    },
  });

  const deleteItem = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/vendor/inventory/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      toast({ title: "Item removed." });
    },
  });

  const logSale = useMutation({
    mutationFn: ({ id, quantitySold }: { id: number; quantitySold: number }) =>
      apiRequest("PATCH", `/api/vendor/inventory/${id}`, { quantitySold }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
    },
  });

  // Catalog mutations
  const createCatalogItem = useMutation({
    mutationFn: (data: any) => apiRequest("POST", "/api/vendor/catalog", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/catalog"] });
      setShowCatalogDialog(false);
      setCatalogForm({ itemName: "", quantity: "", priceCents: "", imageUrl: "" });
      toast({ title: "Item added to catalog!" });
    },
  });

  const updateCatalogItem = useMutation({
    mutationFn: ({ id, ...data }: any) => apiRequest("PATCH", `/api/vendor/catalog/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/catalog"] });
      setShowCatalogDialog(false);
      setEditingCatalog(null);
      toast({ title: "Item updated!" });
    },
  });

  const deleteCatalogItem = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/vendor/catalog/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/catalog"] });
      toast({ title: "Item removed from catalog." });
    },
  });

  const assignToEvent = useMutation({
    mutationFn: ({ id, eventId, quantityAssigned }: any) =>
      apiRequest("POST", `/api/vendor/catalog/${id}/assign`, { eventId, quantityAssigned }),
    onSuccess: (_data, variables) => {
      const eid = Number(variables.eventId);
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/catalog"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      queryClient.invalidateQueries({ queryKey: ["/api/events/:eventId/posts", eid] });
      queryClient.invalidateQueries({ queryKey: ["/api/events/:id", eid] });
      setShowAssignDialog(false);
      setAssignEventId("");
      setAssignQty("");
      toast({ title: "Item assigned to event!" });
    },
  });

  const removeAssignment = useMutation({
    mutationFn: ({ catalogItemId, eventId }: any) =>
      apiRequest("DELETE", `/api/vendor/catalog/${catalogItemId}/assign/${eventId}`),
    onSuccess: (_data, variables) => {
      const eid = Number(variables.eventId);
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/catalog"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/inventory"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      queryClient.invalidateQueries({ queryKey: ["/api/events/:eventId/posts", eid] });
      queryClient.invalidateQueries({ queryKey: ["/api/events/:id", eid] });
      toast({ title: "Assignment removed." });
    },
  });

  const openAddCatalog = () => {
    setEditingCatalog(null);
    setCatalogForm({ itemName: "", quantity: "", priceCents: "", imageUrl: "" });
    setShowCatalogDialog(true);
  };

  const openEditCatalog = (item: any) => {
    setEditingCatalog(item);
    setCatalogForm({
      itemName: item.itemName,
      quantity: String(item.quantity),
      priceCents: String(item.priceCents / 100),
      imageUrl: item.imageUrl || "",
    });
    setShowCatalogDialog(true);
  };

  const handleSaveCatalog = () => {
    const payload = {
      itemName: catalogForm.itemName,
      quantity: Number(catalogForm.quantity) || 0,
      priceCents: Math.round(parseFloat(catalogForm.priceCents || "0") * 100),
      imageUrl: catalogForm.imageUrl || null,
    };
    if (editingCatalog) {
      updateCatalogItem.mutate({ id: editingCatalog.id, ...payload });
    } else {
      createCatalogItem.mutate(payload);
    }
  };

  const openAssign = (item: any) => {
    setAssigningItem(item);
    setAssignEventId("");
    setAssignQty(String(item.quantity));
    setShowAssignDialog(true);
  };

  const handleAssign = () => {
    if (!assignEventId || !assignQty) return;
    assignToEvent.mutate({ id: assigningItem.id, eventId: Number(assignEventId), quantityAssigned: Number(assignQty) });
  };

  const openAdd = () => {
    setEditingItem(null);
    setItemForm({ eventId: "", itemName: "", quantityBrought: "", quantitySold: "", priceCents: "" });
    setShowItemDialog(true);
  };

  const openEdit = (item: any) => {
    setEditingItem(item);
    setItemForm({
      eventId: item.eventId ? String(item.eventId) : "",
      itemName: item.itemName,
      quantityBrought: String(item.quantityBrought),
      quantitySold: String(item.quantitySold),
      priceCents: String(item.priceCents / 100),
    });
    setShowItemDialog(true);
  };

  const handleSaveItem = () => {
    const payload = {
      eventId: itemForm.eventId ? Number(itemForm.eventId) : undefined,
      itemName: itemForm.itemName,
      quantityBrought: Number(itemForm.quantityBrought) || 0,
      quantitySold: Number(itemForm.quantitySold) || 0,
      priceCents: Math.round(parseFloat(itemForm.priceCents || "0") * 100),
    };
    if (editingItem) {
      updateItem.mutate({ id: editingItem.id, ...payload });
    } else {
      createItem.mutate(payload);
    }
  };

  const attendedEvents: any[] = analytics?.attendedEvents || [];
  const profileViewCount: number = analytics?.profileViewCount ?? 0;
  const itemSummary: Record<string, any> = analytics?.itemSummary || {};
  const inventoryByEvent: Record<number, any[]> = analytics?.inventoryByEvent || {};

  const totalRevenueCents = Object.values(itemSummary).reduce((sum: number, v: any) => sum + (v.totalRevenueCents || 0), 0);
  const totalSold = Object.values(itemSummary).reduce((sum: number, v: any) => sum + (v.totalSold || 0), 0);

  const activeEvents = (allEvents as any[]).filter((e: any) => !e.canceledAt);

  // Pareto: revenue by event, sorted descending, with cumulative % — must be before any early return
  const paretoData = useMemo(() => {
    const byEvent: { eventId: number; eventTitle: string; revenueCents: number }[] = [];
    for (const ev of attendedEvents) {
      const items: any[] = inventoryByEvent[ev.id] || [];
      const revenueCents = items.reduce((s: number, i: any) => s + (i.quantitySold || 0) * (i.priceCents || 0), 0);
      byEvent.push({ eventId: ev.id, eventTitle: ev.title, revenueCents });
    }
    const sorted = [...byEvent].sort((a, b) => b.revenueCents - a.revenueCents);
    const grandTotal = sorted.reduce((s, e) => s + e.revenueCents, 0);
    let cumulative = 0;
    return sorted.map((e) => {
      cumulative += e.revenueCents;
      return {
        name: e.eventTitle.length > 18 ? e.eventTitle.slice(0, 16) + "…" : e.eventTitle,
        fullName: e.eventTitle,
        revenue: e.revenueCents / 100,
        cumulativePct: grandTotal > 0 ? Math.round((cumulative / grandTotal) * 100) : 0,
      };
    });
  }, [attendedEvents, inventoryByEvent]);

  const hasParetoData = paretoData.some((d) => d.revenue > 0);

  // Pareto: units sold by item name, sorted descending, with cumulative %
  const itemParetoData = useMemo(() => {
    const entries = Object.entries(itemSummary).map(([name, data]: [string, any]) => ({
      name: name.length > 18 ? name.slice(0, 16) + "…" : name,
      fullName: name,
      sold: data.totalSold as number,
    }));
    const sorted = [...entries].sort((a, b) => b.sold - a.sold);
    const grandTotal = sorted.reduce((s, e) => s + e.sold, 0);
    let cumulative = 0;
    return sorted.map((e) => {
      cumulative += e.sold;
      return {
        ...e,
        cumulativePct: grandTotal > 0 ? Math.round((cumulative / grandTotal) * 100) : 0,
      };
    });
  }, [itemSummary]);

  const hasItemParetoData = itemParetoData.some((d) => d.sold > 0);

  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Events Attended", value: attendedEvents.length, icon: CheckCircle },
          { label: "Profile Views", value: profileViewCount, icon: Eye },
          { label: "Items Sold", value: totalSold, icon: ShoppingBag },
          { label: "Revenue", value: `$${(totalRevenueCents / 100).toFixed(2)}`, icon: DollarSign },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="bg-card border border-border/50 rounded-2xl p-5 shadow-sm" data-testid={`stat-${label.toLowerCase().replace(/\s/g, '-')}`}>
            <div className="flex items-center gap-2 mb-1">
              <Icon className="w-4 h-4 text-primary" />
              <p className="text-sm text-muted-foreground">{label}</p>
            </div>
            <p className="text-3xl font-bold text-foreground mt-1">{value}</p>
          </div>
        ))}
      </div>

      {/* Pareto Chart — Revenue by Event */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><TrendingUp className="w-5 h-5 text-primary" />Revenue by Event</CardTitle>
          <CardDescription>Bars show revenue per event (left axis). The red line tracks cumulative % of total (right axis). Updates live as you edit your inventory.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
          ) : !hasParetoData ? (
            <div className="text-center py-10 bg-muted/30 rounded-2xl border border-dashed">
              <TrendingUp className="w-10 h-10 mx-auto mb-3 opacity-40" />
              <p className="text-sm text-muted-foreground">No sales data yet. Log sold quantities in the Inventory Tracker to see your Pareto analysis.</p>
            </div>
          ) : (
            <div className="w-full" style={{ height: 280 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={paretoData} margin={{ top: 8, right: 40, left: 0, bottom: 40 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    angle={-35}
                    textAnchor="end"
                    interval={0}
                    height={56}
                  />
                  <YAxis
                    yAxisId="bar"
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    tickFormatter={(v: number) => `$${v % 1 === 0 ? v : v.toFixed(2)}`}
                    width={56}
                  />
                  <YAxis
                    yAxisId="line"
                    orientation="right"
                    domain={[0, 100]}
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    tickFormatter={(v: number) => `${v}%`}
                    width={40}
                  />
                  <Tooltip
                    contentStyle={{ borderRadius: "12px", border: "1px solid hsl(var(--border))", background: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))" }}
                    formatter={(value: any, name: string) => {
                      if (name === "revenue") return [`$${Number(value).toFixed(2)}`, "Revenue"];
                      if (name === "cumulativePct") return [`${value}%`, "Cumulative"];
                      return [value, name];
                    }}
                    labelFormatter={(_label: any, payload: any[]) => payload?.[0]?.payload?.fullName || _label}
                  />
                  <Bar yAxisId="bar" dataKey="revenue" radius={[6, 6, 0, 0]} maxBarSize={64} data-testid="pareto-bar">
                    {paretoData.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={`hsl(var(--primary) / ${Math.max(0.4, 1 - index * (0.5 / Math.max(paretoData.length - 1, 1)))})`}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="line"
                    type="monotone"
                    dataKey="cumulativePct"
                    stroke="#ef4444"
                    strokeWidth={2}
                    dot={{ r: 4, fill: "#ef4444", strokeWidth: 0 }}
                    activeDot={{ r: 6 }}
                    data-testid="pareto-line"
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pareto Chart — Units Sold by Item */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShoppingBag className="w-5 h-5 text-primary" />Units Sold by Item</CardTitle>
          <CardDescription>Bars show total units sold per item (left axis). The red line tracks cumulative % of all units sold (right axis). Updates live as you edit your inventory.</CardDescription>
        </CardHeader>
        <CardContent>
          {!hasItemParetoData ? (
            <div className="text-center py-10 bg-muted/30 rounded-2xl border border-dashed">
              <ShoppingBag className="w-10 h-10 mx-auto mb-3 opacity-40" />
              <p className="text-sm text-muted-foreground">No units sold yet. Log sold quantities in the Inventory Tracker to see your item Pareto analysis.</p>
            </div>
          ) : (
            <div className="w-full" style={{ height: 280 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={itemParetoData} margin={{ top: 8, right: 40, left: 0, bottom: 40 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    angle={-35}
                    textAnchor="end"
                    interval={0}
                    height={56}
                  />
                  <YAxis
                    yAxisId="bar"
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    tickFormatter={(v: number) => String(Math.round(v))}
                    allowDecimals={false}
                    width={40}
                  />
                  <YAxis
                    yAxisId="line"
                    orientation="right"
                    domain={[0, 100]}
                    tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    tickFormatter={(v: number) => `${v}%`}
                    width={40}
                  />
                  <Tooltip
                    contentStyle={{ borderRadius: "12px", border: "1px solid hsl(var(--border))", background: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))" }}
                    formatter={(value: any, name: string) => {
                      if (name === "sold") return [value, "Units Sold"];
                      if (name === "cumulativePct") return [`${value}%`, "Cumulative"];
                      return [value, name];
                    }}
                    labelFormatter={(_label: any, payload: any[]) => payload?.[0]?.payload?.fullName || _label}
                  />
                  <Bar yAxisId="bar" dataKey="sold" radius={[6, 6, 0, 0]} maxBarSize={64} data-testid="item-pareto-bar">
                    {itemParetoData.map((_entry, index) => (
                      <Cell
                        key={`cell-item-${index}`}
                        fill={`hsl(var(--primary) / ${Math.max(0.4, 1 - index * (0.5 / Math.max(itemParetoData.length - 1, 1)))})`}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="line"
                    type="monotone"
                    dataKey="cumulativePct"
                    stroke="#ef4444"
                    strokeWidth={2}
                    dot={{ r: 4, fill: "#ef4444", strokeWidth: 0 }}
                    activeDot={{ r: 6 }}
                    data-testid="item-pareto-line"
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* My Items Catalog */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Tag className="w-5 h-5 text-primary" />My Items</CardTitle>
            <CardDescription>Log your products here, then assign them to events so they appear on your vendor card.</CardDescription>
          </div>
          <Button size="sm" className="rounded-xl" onClick={openAddCatalog} data-testid="button-add-catalog-item">
            <Plus className="w-4 h-4 mr-1" />Add Item
          </Button>
        </CardHeader>
        <CardContent>
          {isLoadingCatalog ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
          ) : (catalogItems as any[]).length === 0 ? (
            <div className="text-center py-10 bg-muted/30 rounded-2xl border border-dashed">
              <Package className="w-10 h-10 mx-auto mb-3 opacity-40" />
              <p className="text-sm text-muted-foreground">No items yet. Add items to your catalog to assign them to events.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {(catalogItems as any[]).map((item: any) => (
                <div key={item.id} className="flex items-center gap-4 p-4 bg-muted/30 rounded-2xl border border-border/40" data-testid={`catalog-item-${item.id}`}>
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt={item.itemName} className="w-14 h-14 rounded-xl object-cover shrink-0 border border-border/30" />
                  ) : (
                    <div className="w-14 h-14 rounded-xl bg-muted flex items-center justify-center shrink-0 border border-border/30">
                      <Package className="w-6 h-6 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-foreground truncate">{item.itemName}</p>
                    <p className="text-sm text-muted-foreground">Qty: {item.quantity} · ${(item.priceCents / 100).toFixed(2)} each</p>
                    {item.assignments?.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {item.assignments.map((a: any) => {
                          const ev = activeEvents.find((e: any) => e.id === a.eventId);
                          return ev ? (
                            <Badge key={a.id} variant="secondary" className="text-xs gap-1">
                              {ev.title} ({a.quantityAssigned})
                              <button
                                onClick={() => removeAssignment.mutate({ catalogItemId: item.id, eventId: a.eventId })}
                                className="ml-1 hover:text-destructive transition-colors"
                                data-testid={`button-remove-assignment-${item.id}-${a.eventId}`}
                                aria-label={`Remove ${item.itemName} assignment from ${ev.title}`}
                                title={`Remove ${item.itemName} assignment from ${ev.title}`}
                              >×</button>
                            </Badge>
                          ) : null;
                        })}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button size="sm" variant="outline" className="rounded-xl h-8 px-3 text-xs" onClick={() => openAssign(item)} data-testid={`button-assign-${item.id}`}>
                      Assign to Event
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8 w-8 p-0" aria-label={`Edit ${item.itemName}`} title={`Edit ${item.itemName}`} onClick={() => openEditCatalog(item)} data-testid={`button-edit-catalog-${item.id}`}><Pencil className="w-3.5 h-3.5" /></Button>
                    <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-destructive hover:text-destructive" aria-label={`Delete ${item.itemName}`} title={`Delete ${item.itemName}`} onClick={() => deleteCatalogItem.mutate(item.id)} data-testid={`button-delete-catalog-${item.id}`}><Trash2 className="w-3.5 h-3.5" /></Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {attendedEvents.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><CheckCircle className="w-5 h-5 text-primary" />Events Attended</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              {attendedEvents.map((ev: any) => (
                <div key={ev.id} className="flex items-center justify-between p-3 bg-muted/40 rounded-xl" data-testid={`attended-event-${ev.id}`}>
                  <div>
                    <p className="font-medium text-foreground">{ev.title}</p>
                    <p className="text-xs text-muted-foreground">{ev.location} · {format(new Date(ev.date), "MMM d, yyyy")}</p>
                  </div>
                  <div className="text-right text-sm">
                    {inventoryByEvent[ev.id]?.length > 0 && (
                      <Badge variant="secondary">{inventoryByEvent[ev.id].length} item{inventoryByEvent[ev.id].length !== 1 ? "s" : ""} tracked</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {Object.keys(itemSummary).length > 0 && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><TrendingUp className="w-5 h-5 text-primary" />Sales Summary</CardTitle><CardDescription>Aggregated across all events.</CardDescription></CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Item</th>
                    <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Sold</th>
                    <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Revenue</th>
                    <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Events</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(itemSummary).map(([name, data]: [string, any]) => (
                    <tr key={name} className="border-b border-border/30 hover:bg-muted/30 transition-colors" data-testid={`item-summary-${name}`}>
                      <td className="py-3 px-3 font-medium">{name}</td>
                      <td className="py-3 px-3 text-right">{data.totalSold}</td>
                      <td className="py-3 px-3 text-right text-green-600 font-semibold">${(data.totalRevenueCents / 100).toFixed(2)}</td>
                      <td className="py-3 px-3 text-muted-foreground text-xs">{data.events.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Package className="w-5 h-5 text-primary" />Inventory Tracker</CardTitle>
            <CardDescription>Log items you brought to each event and track what you sold.</CardDescription>
          </div>
          <Button size="sm" className="rounded-xl" onClick={openAdd} data-testid="button-add-item">
            <Plus className="w-4 h-4 mr-1" />Add Item
          </Button>
        </CardHeader>
        <CardContent className="space-y-6">
          {isLoadingInventory ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
          ) : (inventory || []).length === 0 ? (
            <div className="text-center py-10 bg-muted/30 rounded-2xl border border-dashed">
              <Package className="w-10 h-10 mx-auto mb-3 opacity-40" />
              <p className="text-sm text-muted-foreground">No inventory items yet. Click <strong>Add Item</strong> to start tracking.</p>
            </div>
          ) : (() => {
            // Group by month, newest first
            const groups: Record<string, { sortKey: number; items: any[] }> = {};
            for (const item of (inventory || [])) {
              const raw = item.eventDate || item.createdAt;
              const d = raw ? new Date(raw) : null;
              const label = d ? format(d, "MMMM yyyy") : "No Date";
              const sortKey = d ? d.getTime() : 0;
              if (!groups[label]) groups[label] = { sortKey, items: [] };
              groups[label].items.push(item);
            }
            const sorted = Object.entries(groups).sort((a, b) => b[1].sortKey - a[1].sortKey);
            return (
              <div className="space-y-6">
                {sorted.map(([month, { items: monthItems }]) => {
                  const monthRevenue = monthItems.reduce((s, i) => s + (i.quantitySold * i.priceCents), 0) / 100;
                  const isSaving = logSale.isPending;
                  return (
                    <div key={month} className="rounded-2xl border border-border/60 overflow-hidden">
                      <div className="flex items-center justify-between px-4 py-2.5 bg-muted/40 border-b border-border/60">
                        <span className="font-semibold text-sm text-foreground" data-testid={`month-header-${month.replace(/\s/g, "-")}`}>{month}</span>
                        <span className="text-xs font-medium text-green-600">${monthRevenue.toFixed(2)} earned · {monthItems.length} item{monthItems.length !== 1 ? "s" : ""}</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-border/40 bg-background">
                              <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Item</th>
                              <th className="text-left py-2 px-3 font-semibold text-muted-foreground hidden sm:table-cell">Event</th>
                              <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Brought</th>
                              <th className="text-center py-2 px-3 font-semibold text-muted-foreground">Sold</th>
                              <th className="text-right py-2 px-3 font-semibold text-muted-foreground hidden md:table-cell">Left</th>
                              <th className="text-right py-2 px-3 font-semibold text-muted-foreground hidden md:table-cell">Revenue</th>
                              <th className="py-2 px-3"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {monthItems.map((item: any) => {
                              const remaining = Math.max(0, item.quantityBrought - item.quantitySold);
                              const pct = item.quantityBrought > 0 ? remaining / item.quantityBrought : 0;
                              const remainingColor = remaining === 0 ? "text-destructive font-bold" : pct <= 0.25 ? "text-amber-500 font-semibold" : "text-green-600 font-semibold";
                              const displayEvent = item.eventTitle || (item.eventId ? attendedEvents.find((e: any) => e.id === item.eventId)?.title : null);
                              return (
                                <tr key={item.id} className="border-b border-border/30 hover:bg-muted/30 transition-colors" data-testid={`inventory-item-${item.id}`}>
                                  <td className="py-3 px-3 font-medium">{item.itemName}</td>
                                  <td className="py-3 px-3 text-muted-foreground text-xs hidden sm:table-cell">
                                    {displayEvent ? <span className="bg-muted px-2 py-0.5 rounded-full">{displayEvent}</span> : <span className="opacity-40">—</span>}
                                  </td>
                                  <td className="py-3 px-3 text-right text-muted-foreground">{item.quantityBrought}</td>
                                  <td className="py-2 px-3">
                                    <div className="flex items-center justify-center gap-1">
                                      <button
                                        className="w-6 h-6 rounded-md bg-muted hover:bg-destructive/10 hover:text-destructive flex items-center justify-center text-muted-foreground transition-colors disabled:opacity-40"
                                        onClick={() => item.quantitySold > 0 && logSale.mutate({ id: item.id, quantitySold: item.quantitySold - 1 })}
                                        disabled={item.quantitySold <= 0 || isSaving}
                                        data-testid={`button-unsell-${item.id}`}
                                        aria-label={isSaving
                                          ? `Cannot undo a sale for ${item.itemName}: a sale update is in progress`
                                          : item.quantitySold <= 0
                                            ? `Cannot undo a sale for ${item.itemName}: no sales have been logged`
                                            : `Undo one sale of ${item.itemName}`}
                                        title={isSaving
                                          ? "A sale update is in progress"
                                          : item.quantitySold <= 0 ? "No sales have been logged" : `Undo one sale of ${item.itemName}`}
                                      >−</button>
                                      <span className="w-8 text-center font-semibold tabular-nums" data-testid={`sold-count-${item.id}`}>{item.quantitySold}</span>
                                      <button
                                        className="w-6 h-6 rounded-md bg-primary/10 hover:bg-primary/20 text-primary flex items-center justify-center font-bold transition-colors disabled:opacity-40"
                                        onClick={() => item.quantitySold < item.quantityBrought && logSale.mutate({ id: item.id, quantitySold: item.quantitySold + 1 })}
                                        disabled={item.quantitySold >= item.quantityBrought || isSaving}
                                        data-testid={`button-sell-${item.id}`}
                                        aria-label={isSaving
                                          ? `Cannot log a sale for ${item.itemName}: a sale update is in progress`
                                          : item.quantitySold >= item.quantityBrought
                                            ? `Cannot log a sale for ${item.itemName}: all brought units are sold`
                                            : `Log one sale of ${item.itemName}`}
                                        title={isSaving
                                          ? "A sale update is in progress"
                                          : item.quantitySold >= item.quantityBrought
                                            ? "All brought units are sold"
                                            : `Log one sale of ${item.itemName}`}
                                      >+</button>
                                    </div>
                                  </td>
                                  <td className={`py-3 px-3 text-right hidden md:table-cell ${remainingColor}`} data-testid={`remaining-${item.id}`}>
                                    {remaining === 0 ? "Sold out" : remaining}
                                  </td>
                                  <td className="py-3 px-3 text-right text-green-600 font-semibold hidden md:table-cell">${((item.quantitySold * item.priceCents) / 100).toFixed(2)}</td>
                                  <td className="py-3 px-3 text-right">
                                    <div className="flex gap-1 justify-end">
                                      <Button size="sm" variant="ghost" className="h-7 w-7 p-0" aria-label={`Edit ${item.itemName}`} title={`Edit ${item.itemName}`} onClick={() => openEdit(item)} data-testid={`button-edit-item-${item.id}`}><Pencil className="w-3.5 h-3.5" /></Button>
                                      <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive" aria-label={`Delete ${item.itemName}`} title={`Delete ${item.itemName}`} onClick={() => deleteItem.mutate(item.id)} data-testid={`button-delete-item-${item.id}`}><Trash2 className="w-3.5 h-3.5" /></Button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </CardContent>
      </Card>

      {/* Add/Edit Catalog Item Dialog */}
      <Dialog open={showCatalogDialog} onOpenChange={setShowCatalogDialog}>
        <DialogContent className="rounded-2xl">
          <DialogHeader><DialogTitle>{editingCatalog ? "Edit Item" : "Add Item to Catalog"}</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div>
              <label className="text-sm font-semibold mb-2 block">Item Name</label>
              <Input data-testid="input-catalog-name" placeholder="e.g. Hand-poured candles" value={catalogForm.itemName} onChange={e => setCatalogForm(f => ({ ...f, itemName: e.target.value }))} className="rounded-xl" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-semibold mb-2 block">Quantity</label>
                <Input data-testid="input-catalog-qty" type="number" min="0" placeholder="0" value={catalogForm.quantity} onChange={e => setCatalogForm(f => ({ ...f, quantity: e.target.value }))} className="rounded-xl" />
              </div>
              <div>
                <label className="text-sm font-semibold mb-2 block">Price ($)</label>
                <Input data-testid="input-catalog-price" type="number" min="0" step="0.01" placeholder="0.00" value={catalogForm.priceCents} onChange={e => setCatalogForm(f => ({ ...f, priceCents: e.target.value }))} className="rounded-xl" />
              </div>
            </div>
            <div>
              <label className="text-sm font-semibold mb-2 block">Photo (optional)</label>
              <ImageUpload
                value={catalogForm.imageUrl}
                onChange={url => setCatalogForm(f => ({ ...f, imageUrl: url }))}
                data-testid="input-catalog-image"
              />
            </div>
            <Button className="w-full rounded-xl" disabled={!catalogForm.itemName || createCatalogItem.isPending || updateCatalogItem.isPending} onClick={handleSaveCatalog} data-testid="button-save-catalog">
              {(createCatalogItem.isPending || updateCatalogItem.isPending) ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving...</> : editingCatalog ? "Update Item" : "Add to Catalog"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Assign to Event Dialog */}
      <Dialog open={showAssignDialog} onOpenChange={setShowAssignDialog}>
        <DialogContent className="rounded-2xl">
          <DialogHeader><DialogTitle>Assign to Event</DialogTitle></DialogHeader>
          {assigningItem && (
            <div className="space-y-4 pt-2">
              <div className="flex items-center gap-3 p-3 bg-muted/40 rounded-xl">
                {assigningItem.imageUrl ? (
                  <img src={assigningItem.imageUrl} alt={assigningItem.itemName} className="w-10 h-10 rounded-lg object-cover" />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center"><Package className="w-4 h-4 text-muted-foreground" /></div>
                )}
                <div>
                  <p className="font-semibold text-sm">{assigningItem.itemName}</p>
                  <p className="text-xs text-muted-foreground">${(assigningItem.priceCents / 100).toFixed(2)} · {assigningItem.quantity} in stock</p>
                </div>
              </div>
              <div>
                <label className="text-sm font-semibold mb-2 block">Select Event</label>
                <select
                  className="w-full h-11 rounded-xl border border-border px-3 bg-background text-foreground text-sm"
                  value={assignEventId}
                  onChange={e => setAssignEventId(e.target.value)}
                  data-testid="select-assign-event"
                >
                  <option value="">Choose an event...</option>
                  {activeEvents.map((ev: any) => (
                    <option key={ev.id} value={ev.id}>{ev.title} — {format(new Date(ev.date), "MMM d, yyyy")}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-sm font-semibold mb-2 block">Quantity to Assign</label>
                <Input data-testid="input-assign-qty" type="number" min="1" max={assigningItem.quantity} placeholder="0" value={assignQty} onChange={e => setAssignQty(e.target.value)} className="rounded-xl" />
              </div>
              <Button className="w-full rounded-xl" disabled={!assignEventId || !assignQty || assignToEvent.isPending} onClick={handleAssign} data-testid="button-confirm-assign">
                {assignToEvent.isPending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Assigning...</> : "Assign to Event"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Add/Edit Inventory Item Dialog */}
      <Dialog open={showItemDialog} onOpenChange={setShowItemDialog}>
        <DialogContent className="rounded-2xl">
          <DialogHeader><DialogTitle>{editingItem ? "Edit Item" : "Add Inventory Item"}</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div>
              <label className="text-sm font-semibold mb-2 block">Link to Event <span className="text-muted-foreground font-normal">(optional)</span></label>
              <select
                className="w-full h-11 rounded-xl border border-border px-3 bg-background text-foreground text-sm"
                value={itemForm.eventId}
                onChange={e => setItemForm(f => ({ ...f, eventId: e.target.value }))}
                data-testid="select-item-event"
              >
                <option value="">— No event —</option>
                {allEvents.map((ev: any) => (
                  <option key={ev.id} value={ev.id}>{ev.title} — {format(new Date(ev.date), "MMM d, yyyy")}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-sm font-semibold mb-2 block">Item Name</label>
              <Input data-testid="input-item-name" placeholder="e.g. Hand-poured candles" value={itemForm.itemName} onChange={e => setItemForm(f => ({ ...f, itemName: e.target.value }))} className="rounded-xl" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-semibold mb-2 block">Qty Brought</label>
                <Input data-testid="input-qty-brought" type="number" min="0" placeholder="0" value={itemForm.quantityBrought} onChange={e => setItemForm(f => ({ ...f, quantityBrought: e.target.value }))} className="rounded-xl" />
              </div>
              <div>
                <label className="text-sm font-semibold mb-2 block">Qty Sold</label>
                <Input data-testid="input-qty-sold" type="number" min="0" placeholder="0" value={itemForm.quantitySold} onChange={e => setItemForm(f => ({ ...f, quantitySold: e.target.value }))} className="rounded-xl" />
              </div>
              <div>
                <label className="text-sm font-semibold mb-2 block">Price ($)</label>
                <Input data-testid="input-price" type="number" min="0" step="0.01" placeholder="0.00" value={itemForm.priceCents} onChange={e => setItemForm(f => ({ ...f, priceCents: e.target.value }))} className="rounded-xl" />
              </div>
            </div>
            <Button className="w-full rounded-xl" disabled={!itemForm.itemName || createItem.isPending || updateItem.isPending} onClick={handleSaveItem} data-testid="button-save-item">
              {(createItem.isPending || updateItem.isPending) ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving...</> : editingItem ? "Update Item" : "Add Item"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const TIER_LABELS_PROMO: Record<string, string> = {
  vendor_pro: "VendorGrid Pro",
};

function AdminPromoSection({ userId }: { userId: string }) {
  const { toast } = useToast();
  const [promoForm, setPromoForm] = useState({ code: "", discountPercent: "", discountDurationMonths: "", applicableTier: "all", expiresAt: "", maxUses: "" });

  const { data: codes = [], isLoading: loadingCodes } = useQuery<any[]>({
    queryKey: ["/api/admin/promo-codes"],
    queryFn: async () => { const r = await fetch("/api/admin/promo-codes", { credentials: "include" }); return r.json(); },
    enabled: !!userId,
  });

  const createCode = useMutation({
    mutationFn: async (data: any) => {
      const r = await fetch("/api/admin/promo-codes", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(data) });
      if (!r.ok) { const e = await r.json(); throw new Error(e.message); }
      return r.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/promo-codes"] });
      setPromoForm({ code: "", discountPercent: "", discountDurationMonths: "", applicableTier: "all", expiresAt: "", maxUses: "" });
      toast({ title: "Promo code created" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const revokeCode = useMutation({
    mutationFn: async (id: number) => {
      const r = await fetch(`/api/admin/promo-codes/${id}`, { method: "DELETE", credentials: "include" });
      if (!r.ok) { const e = await r.json(); throw new Error(e.message); }
      return r.json();
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/admin/promo-codes"] }); toast({ title: "Code revoked" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const handleCreate = () => {
    if (!promoForm.code || !promoForm.discountPercent) return;
    createCode.mutate({
      code: promoForm.code,
      type: "discount",
      discountPercent: parseInt(promoForm.discountPercent),
      discountDurationMonths: promoForm.discountDurationMonths ? parseInt(promoForm.discountDurationMonths) : undefined,
      applicableTier: promoForm.applicableTier === "all" ? undefined : promoForm.applicableTier,
      expiresAt: promoForm.expiresAt || undefined,
      maxUses: promoForm.maxUses ? parseInt(promoForm.maxUses) : undefined,
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Tag className="w-5 h-5 text-primary" />Promotion Codes</CardTitle>
        <CardDescription>Create discount codes to share with users for reduced subscription pricing.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Create Form */}
        <div className="space-y-4 p-5 bg-muted/40 rounded-2xl border border-border/50">
          <p className="text-sm font-semibold text-foreground">New Promo Code</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Code</label>
              <Input placeholder="e.g. SPRING50" value={promoForm.code} onChange={e => setPromoForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} className="rounded-xl font-mono" data-testid="input-billing-promo-code" />
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Discount %</label>
              <Input type="number" min={1} max={100} placeholder="e.g. 50" value={promoForm.discountPercent} onChange={e => setPromoForm(f => ({ ...f, discountPercent: e.target.value }))} className="rounded-xl" data-testid="input-billing-discount" />
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Discount Duration</label>
              <select className="w-full h-10 rounded-xl border border-border px-3 bg-background text-foreground text-sm" value={promoForm.discountDurationMonths || "forever"} onChange={e => setPromoForm(f => ({ ...f, discountDurationMonths: e.target.value === "forever" ? "" : e.target.value }))}>
                <option value="forever">Forever (permanent)</option>
                <option value="1">1 month</option>
                <option value="3">3 months</option>
                <option value="6">6 months</option>
                <option value="12">12 months</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Applicable Tier</label>
              <select className="w-full h-10 rounded-xl border border-border px-3 bg-background text-foreground text-sm" value={promoForm.applicableTier} onChange={e => setPromoForm(f => ({ ...f, applicableTier: e.target.value }))}>
                <option value="all">All tiers</option>
                <option value="vendor_pro">VendorGrid Pro only</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Max Uses (blank = unlimited)</label>
              <Input type="number" min={1} placeholder="e.g. 100" value={promoForm.maxUses} onChange={e => setPromoForm(f => ({ ...f, maxUses: e.target.value }))} className="rounded-xl" />
            </div>
            <div className="md:col-span-2">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block">Expiry Date (optional)</label>
              <Input type="datetime-local" value={promoForm.expiresAt} onChange={e => setPromoForm(f => ({ ...f, expiresAt: e.target.value }))} className="rounded-xl" />
            </div>
          </div>
          <Button onClick={handleCreate} disabled={createCode.isPending || !promoForm.code || !promoForm.discountPercent} className="rounded-xl" data-testid="button-billing-create-promo">
            {createCode.isPending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Creating...</> : <><Tag className="w-4 h-4 mr-2" />Create Code</>}
          </Button>
        </div>

        {/* Existing Codes */}
        <div className="space-y-3">
          <p className="text-sm font-semibold text-foreground">Active Codes</p>
          {loadingCodes ? <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
            : codes.filter((c: any) => c.isActive).length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No active promo codes.</p>
            ) : (
              codes.filter((c: any) => c.isActive).map((c: any) => (
                <div key={c.id} className="flex items-center justify-between p-3 rounded-xl border border-border bg-card" data-testid={`billing-promo-${c.id}`}>
                  <div className="flex items-center gap-3 min-w-0">
                    <Tag className="w-4 h-4 text-primary shrink-0" />
                    <div className="min-w-0">
                      <p className="font-mono font-bold text-sm text-foreground">{c.code}</p>
                      <div className="flex flex-wrap gap-1.5 mt-0.5">
                        <Badge variant="secondary" className="text-xs">{c.discountPercent}% off</Badge>
                        <Badge variant="outline" className="text-xs">{c.discountDurationMonths ? `${c.discountDurationMonths}mo discount` : 'Forever'}</Badge>
                        {c.applicableTier && <Badge variant="outline" className="text-xs">{TIER_LABELS_PROMO[c.applicableTier] || c.applicableTier}</Badge>}
                        <Badge variant="outline" className="text-xs">{c.usesCount}{c.maxUses ? `/${c.maxUses}` : ''} uses</Badge>
                        {c.expiresAt && <Badge variant="outline" className="text-xs">Expires {format(new Date(c.expiresAt), "MMM d, yyyy")}</Badge>}
                      </div>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" className="rounded-xl border-destructive/50 text-destructive hover:bg-destructive/10 shrink-0 ml-3" onClick={() => revokeCode.mutate(c.id)} disabled={revokeCode.isPending} data-testid={`button-billing-revoke-${c.id}`}>
                    <XCircle className="w-4 h-4 mr-1" />Revoke
                  </Button>
                </div>
              ))
            )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function ProfilePage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const { data: profileData, isLoading: isLoadingProfile } = useProfile();
  const { mutate: upsertProfile, isPending: isSaving } = useUpsertProfile();
  const { mutate: portal, isPending: isPortal } = usePortalSession();
  const { data: events } = useEvents();
  const { data: notifications } = useNotifications();
  const { mutate: markAllRead } = useMarkAllRead();
  const { mutate: sendNotification, isPending: isSendingNotif } = useSendNotification();
  const [, setLocation] = useLocation();
  const search = useSearch();

  const profile = profileData?.profile;
  const userId = user?.id;
  const isAdmin = profile?.isAdmin === true;

  const isEventOwnerPro = isAdmin || ((profile?.subscriptionTier === "vendor_pro" || profile?.subscriptionTier === "event_owner_pro") && profile?.subscriptionStatus === "active");
  const isVendorPro = isEventOwnerPro;
  const hasActivePro = isAdmin || (profile?.subscriptionStatus === "active" && (profile?.subscriptionTier !== "free" && profile?.subscriptionTier !== null));
  const requestedTab = new URLSearchParams(search).get("tab");
  const publicTabs = ["profile", "billing", "notifications", "messages"];
  const ownerTabs = ["events", "map", "payments"];
  const activeTab = requestedTab && (publicTabs.includes(requestedTab) || (isEventOwnerPro && ownerTabs.includes(requestedTab)))
    ? requestedTab
    : "profile";
  const selectTab = (tab: string) => {
    setLocation(`/profile?tab=${encodeURIComponent(tab)}`);
  };
  const lastMarkedUnreadIds = useRef("");
  useEffect(() => {
    if (activeTab !== "notifications" || !notifications) return;
    const unreadIds = notifications.filter((n: { id: number; read: boolean }) => !n.read).map((n: { id: number }) => n.id).join(",");
    if (unreadIds && unreadIds !== lastMarkedUnreadIds.current) {
      lastMarkedUnreadIds.current = unreadIds;
      markAllRead();
    }
  }, [activeTab, notifications, markAllRead]);

  const [form, setForm] = useState({
    profileType: profile?.profileType || "general",
    areaCode: profile?.areaCode || "",
    bio: profile?.bio || "",
    businessName: profile?.businessName || "",
    websiteUrl: profile?.websiteUrl || "",
    phoneNumber: profile?.phoneNumber || "",
    newEventNotifyMethod: profile?.newEventNotifyMethod || "none",
    category: profile?.category || "",
  });
  const [notifForm, setNotifForm] = useState({ title: "", message: "", targetAudience: "vendor_pro" });
  const [broadcastAreaCodes, setBroadcastAreaCodes] = useState<string[]>([]);
  const [broadcastAreaInput, setBroadcastAreaInput] = useState("");
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [notifAreaCodes, setNotifAreaCodes] = useState<string[]>(() => profile?.notificationAreaCodes ?? []);
  const [notifAreaInput, setNotifAreaInput] = useState("");

  const { data: welcomeLetters, refetch: refetchWelcomeLetters } = useQuery<{
    free: { title: string; message: string; enabled: boolean };
    pro: { title: string; message: string; enabled: boolean };
  }>({
    queryKey: ["/api/admin/welcome-letters"],
    enabled: isAdmin,
  });

  const [wlFree, setWlFree] = useState({ title: "", message: "", enabled: false });
  const [wlPro, setWlPro] = useState({ title: "", message: "", enabled: false });

  useEffect(() => {
    if (welcomeLetters) {
      setWlFree(welcomeLetters.free);
      setWlPro(welcomeLetters.pro);
    }
  }, [welcomeLetters]);

  const { toast } = useToast();
  const { mutate: saveWelcomeLetter, isPending: isSavingWl } = useMutation({
    mutationFn: ({ tier, data }: { tier: "free" | "pro"; data: { title: string; message: string; enabled: boolean } }) =>
      apiRequest("PUT", `/api/admin/welcome-letters/${tier}`, data),
    onSuccess: () => { toast({ title: "Welcome letter saved" }); refetchWelcomeLetters(); },
    onError: (e: any) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  useEffect(() => {
    if (profile?.notificationAreaCodes) setNotifAreaCodes(profile.notificationAreaCodes);
  }, [profile?.notificationAreaCodes?.join(",")]);

  const { mutate: saveNotifAreas, isPending: isSavingAreas } = useMutation({
    mutationFn: (codes: string[]) => apiRequest("PATCH", "/api/profile/notification-areas", { notificationAreaCodes: codes }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/profile"] }),
  });

  // Payment Connect state
  const [squareForm, setSquareForm] = useState({ accessToken: "", locationId: "" });
  const [squareFormVisible, setSquareFormVisible] = useState(false);
  const { data: connectStatus, refetch: refetchConnect } = useQuery<any>({
    queryKey: ["/api/connect/status"],
    enabled: isEventOwnerPro,
    retry: false,
  });
  const { mutate: startStripeConnect, isPending: isStartingStripe } = useMutation({
    mutationFn: async () => { const r = await apiRequest("POST", "/api/connect/stripe/start"); return r.json(); },
    onSuccess: (data: any) => { if (data?.url) window.location.href = data.url; },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const { mutate: verifyStripe, isPending: isVerifyingStripe } = useMutation({
    mutationFn: async () => { const r = await apiRequest("POST", "/api/connect/stripe/verify"); return r.json(); },
    onSuccess: () => { refetchConnect(); queryClient.invalidateQueries({ queryKey: ["/api/profile"] }); toast({ title: "Stripe account verified!" }); },
    onError: (e: any) => toast({ title: "Verification pending", description: "Please complete Stripe onboarding first.", variant: "destructive" }),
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

  // Handle return from Stripe Connect onboarding
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect") === "stripe" && params.get("result") === "success") {
      verifyStripe();
      setLocation("/profile?tab=payments", { replace: true });
    }
  }, []);

  const addNotifArea = () => {
    const code = notifAreaInput.trim();
    if (!code || notifAreaCodes.includes(code) || notifAreaCodes.length >= 10) return;
    const next = [...notifAreaCodes, code];
    setNotifAreaCodes(next);
    setNotifAreaInput("");
    saveNotifAreas(next);
  };

  const removeNotifArea = (code: string) => {
    const next = notifAreaCodes.filter(c => c !== code);
    setNotifAreaCodes(next);
    saveNotifAreas(next);
  };

  if (profile && form.profileType === "general" && !form.areaCode && !form.bio) {
    setForm({
      profileType: profile.profileType || "general",
      areaCode: profile.areaCode || "",
      bio: profile.bio || "",
      businessName: profile.businessName || "",
      websiteUrl: profile.websiteUrl || "",
      phoneNumber: profile.phoneNumber || "",
      newEventNotifyMethod: profile.newEventNotifyMethod || "none",
      category: profile.category || "",
    });
  }

  // ---- DM state ----
  const [dmView, setDmView] = useState<"inbox" | "sent">("inbox");
  const [dmComposeOpen, setDmComposeOpen] = useState(false);
  const [dmSearchQ, setDmSearchQ] = useState("");
  const [dmRecipient, setDmRecipient] = useState<{ id: string; name: string; businessName: string | null } | null>(null);
  const [dmComposeContent, setDmComposeContent] = useState("");
  const [dmThreadOpen, setDmThreadOpen] = useState(false);
  const [dmThreadOther, setDmThreadOther] = useState<{ id: string; name: string } | null>(null);
  const [dmReplyContent, setDmReplyContent] = useState("");

  const { data: dmInbox = [], refetch: refetchInbox } = useQuery<any[]>({
    queryKey: ["/api/dm"],
    enabled: isAuthenticated,
  });

  const { data: dmSent = [], refetch: refetchSent } = useQuery<any[]>({
    queryKey: ["/api/dm/sent"],
    enabled: isAuthenticated,
  });

  const { data: dmSearchResults = [], isFetching: isSearching } = useQuery<any[]>({
    queryKey: ["/api/users/search", dmSearchQ],
    queryFn: async () => {
      if (dmSearchQ.trim().length < 2) return [];
      const res = await fetch(`/api/users/search?q=${encodeURIComponent(dmSearchQ)}`, { credentials: "include" });
      return res.json();
    },
    enabled: dmSearchQ.trim().length >= 2,
  });

  const { data: dmThreadMessages = [], refetch: refetchThread } = useQuery<any[]>({
    queryKey: ["/api/dm/thread", dmThreadOther?.id],
    queryFn: async () => {
      if (!dmThreadOther?.id) return [];
      const res = await fetch(`/api/dm/thread/${dmThreadOther.id}`, { credentials: "include" });
      return res.json();
    },
    enabled: dmThreadOpen && !!dmThreadOther?.id,
    refetchInterval: dmThreadOpen ? 5000 : false,
  });

  const sendDm = useMutation({
    mutationFn: async ({ recipientId, content }: { recipientId: string; content: string }) => {
      const res = await apiRequest("POST", "/api/dm", { recipientId, content });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dm"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dm/sent"] });
      setDmComposeOpen(false);
      setDmRecipient(null);
      setDmSearchQ("");
      setDmComposeContent("");
      toast({ title: "Message sent!" });
    },
    onError: (e: any) => toast({ title: "Send failed", description: e.message, variant: "destructive" }),
  });

  const replyDm = useMutation({
    mutationFn: async (content: string) => {
      const res = await apiRequest("POST", "/api/dm", { recipientId: dmThreadOther!.id, content });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dm"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dm/sent"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dm/thread", dmThreadOther?.id] });
      refetchThread();
      refetchInbox();
      refetchSent();
      setDmReplyContent("");
    },
    onError: (e: any) => toast({ title: "Send failed", description: e.message, variant: "destructive" }),
  });

  const markThreadRead = useMutation({
    mutationFn: async (otherId: string) => {
      const res = await apiRequest("POST", `/api/dm/thread/${otherId}/read`, {});
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dm"] });
    },
  });

  const openThread = (otherId: string, otherName: string) => {
    setDmThreadOther({ id: otherId, name: otherName });
    setDmReplyContent("");
    setDmThreadOpen(true);
    markThreadRead.mutate(otherId);
  };

  const myEvents = events?.filter(e => e.createdBy === user?.id) || [];
  const attendingEventIds = (profileData?.attendance || []).filter((a: any) => a.status === "attending").map((a: any) => a.eventId);
  const attendingEvents = events?.filter(e => attendingEventIds.includes(e.id)) || [];
  const alertUnreadCount = (notifications || []).filter((n: any) => !n.read).length;
  const dmUnreadCount = (dmInbox as any[]).reduce((sum: number, c: any) => sum + (c.unreadCount || 0), 0);

  // Loading first: the signed-out gate below must not flash while auth or
  // profile state is still resolving on a direct load.
  if (authLoading || isLoadingProfile) {
    return <div className="flex justify-center py-20"><Loader2 className="w-10 h-10 animate-spin text-primary" /></div>;
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto mt-20 text-center bg-card p-12 rounded-3xl border border-border shadow-lg">
        <User className="w-16 h-16 text-primary mx-auto mb-6" />
        <h2 className="text-3xl font-display font-bold mb-4">Sign In Required</h2>
        <Button asChild size="lg" className="w-full rounded-xl"><a href="/auth">Sign In</a></Button>
      </div>
    );
  }

  const currentTierLabel = isAdmin ? "All Access (Admin)" : TIER_LABELS[profile?.subscriptionTier || "free"];

  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-12">
      <div className="flex flex-col md:flex-row gap-6 items-start md:items-center">
        <Avatar className="w-20 h-20 border-4 border-primary/20 shadow-lg">
          <AvatarImage src={user?.profileImageUrl || ""} />
          <AvatarFallback className="bg-primary/10 text-primary text-2xl"><User className="w-8 h-8" /></AvatarFallback>
        </Avatar>
        <div className="flex-1">
          <h1 className="text-3xl font-display font-bold text-foreground">{user?.firstName} {user?.lastName}</h1>
          <p className="text-muted-foreground">{user?.email}</p>
          <div className="flex flex-wrap gap-2 mt-2">
            {profile && <Badge variant="secondary" className="capitalize">{tierToProfileType(profile.subscriptionTier, profile.subscriptionStatus).replace("_", " ")}</Badge>}
            {profile?.areaCode && <Badge variant="outline"><MapPin className="w-3 h-3 mr-1" />{profile.areaCode}</Badge>}
            {isAdmin && <Badge className="bg-amber-500 text-white"><ShieldCheck className="w-3 h-3 mr-1" />Admin — All Access</Badge>}
            {hasActivePro && !isAdmin && (
              <Badge className="bg-gradient-to-r from-primary to-amber-500 text-white border-0">
                <Crown className="w-3 h-3 mr-1" />{currentTierLabel}
              </Badge>
            )}
          </div>
        </div>
        {!hasActivePro && (
          <Button className="rounded-xl bg-gradient-to-r from-primary to-amber-500 shadow-lg" onClick={() => setLocation("/pro")} data-testid="button-upgrade">
            <Crown className="w-4 h-4 mr-2" />Upgrade to Pro
          </Button>
        )}
      </div>

      {hasActivePro && <ReferralGiftCard />}

      <Tabs value={activeTab} onValueChange={selectTab} className="space-y-6">
        <TabsList className="bg-muted/50 p-1 rounded-xl h-auto flex-wrap gap-1">
          <TabsTrigger value="profile" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-profile">Profile</TabsTrigger>
          <TabsTrigger value="billing" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-billing">Billing</TabsTrigger>
          <TabsTrigger value="notifications" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm relative" data-testid="tab-notifications">
            Notifications
            {alertUnreadCount > 0 && (
              <span className="sr-only">, {alertUnreadCount} unread</span>
            )}
            {alertUnreadCount > 0 && (
              <span aria-hidden="true" className="ml-2 bg-destructive text-destructive-foreground text-xs rounded-full px-1.5 py-0.5 min-w-[18px] inline-block text-center">{alertUnreadCount}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="messages" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-messages">
            Messages
            {dmUnreadCount > 0 && <span className="sr-only">, {dmUnreadCount} unread</span>}
            {dmUnreadCount > 0 && <span aria-hidden="true" className="ml-2 bg-destructive text-destructive-foreground text-xs rounded-full px-1.5 py-0.5 min-w-[18px] inline-block text-center">{dmUnreadCount}</span>}
          </TabsTrigger>
          {isEventOwnerPro && (
            <>
              <TabsTrigger value="events" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-events">Events</TabsTrigger>
              <TabsTrigger value="map" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-map">
                <Map className="w-4 h-4 mr-1.5" />Map
              </TabsTrigger>
              <TabsTrigger value="payments" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm" data-testid="tab-payments">
                <DollarSign className="w-4 h-4 mr-1.5" />Payments
              </TabsTrigger>
            </>
          )}
        </TabsList>

        {/* PROFILE */}
        <TabsContent value="profile" className="space-y-6 mt-0">
          <Card>
            <CardHeader><CardTitle>Profile Settings</CardTitle><CardDescription>Manage your area code, vendor name, and bio.</CardDescription></CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-semibold mb-2 block">Area Code / ZIP</label>
                  <Input data-testid="input-area-code" placeholder="e.g. 90210" value={form.areaCode} onChange={e => setForm(f => ({ ...f, areaCode: e.target.value }))} className="rounded-xl" />
                </div>
                <div>
                  <label className="text-sm font-semibold mb-2 block">Category</label>
                  <Select value={form.category} onValueChange={v => setForm(f => ({ ...f, category: v }))}>
                    <SelectTrigger className="rounded-xl" data-testid="select-category">
                      <SelectValue placeholder="Choose a category..." />
                    </SelectTrigger>
                    <SelectContent>
                      {VENDOR_CATEGORIES.map((c: string) => (
                        <SelectItem key={c} value={c}>{c}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">What you sell — organizers see it on their vendor tally.</p>
                </div>
                {isVendorPro && (
                  <div>
                    <label className="text-sm font-semibold mb-2 block">Vendor Name</label>
                    <Input data-testid="input-vendor-name" placeholder="Your vendor or business name" value={form.businessName} onChange={e => setForm(f => ({ ...f, businessName: e.target.value }))} className="rounded-xl" />
                    <p className="text-xs text-muted-foreground mt-1">Displayed when you're added as a vendor at an event.</p>
                  </div>
                )}
              </div>
              {isVendorPro && (
                <div>
                  <label className="text-sm font-semibold mb-1 block flex items-center gap-2">
                    Notification Area Codes
                    <span className="text-xs font-normal text-primary bg-primary/10 px-2 py-0.5 rounded-full">Vendor Pro</span>
                  </label>
                  <p className="text-xs text-muted-foreground mb-3">Add extra ZIP / area codes to receive push notifications from events in those areas too. Up to 10 total.</p>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {notifAreaCodes.map(code => (
                      <span key={code} className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-sm font-medium text-primary" data-testid={`badge-notif-area-${code}`}>
                        <MapPin className="w-3 h-3" />
                        {code}
                        <button onClick={() => removeNotifArea(code)} className="ml-0.5 hover:text-destructive transition-colors" data-testid={`button-remove-notif-area-${code}`} aria-label={`Remove ${code}`}>
                          <XCircle className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    ))}
                    {notifAreaCodes.length === 0 && <p className="text-sm text-muted-foreground italic">No extra areas added yet.</p>}
                  </div>
                  {notifAreaCodes.length < 10 && (
                    <div className="flex gap-2">
                      <Input
                        placeholder="e.g. 90210"
                        value={notifAreaInput}
                        onChange={e => setNotifAreaInput(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && addNotifArea()}
                        className="rounded-xl max-w-[160px]"
                        data-testid="input-notif-area-code"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={addNotifArea}
                        disabled={!notifAreaInput.trim() || isSavingAreas}
                        className="rounded-xl"
                        data-testid="button-add-notif-area"
                      >
                        {isSavingAreas ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><Plus className="w-3.5 h-3.5 mr-1" />Add</>}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {/* New Event Notification Preferences */}
              <div className="border-t pt-5">
                <div className="flex items-center gap-2 mb-1">
                  <Bell className="w-4 h-4 text-primary" />
                  <label className="text-sm font-semibold">New Event Alerts</label>
                </div>
                <p className="text-xs text-muted-foreground mb-4">Get notified when a new event is posted in your area code. Currently delivered as in-app notifications.</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs text-muted-foreground mb-1.5 block font-medium">Notification Method</label>
                    <Select value={form.newEventNotifyMethod} onValueChange={v => setForm(f => ({ ...f, newEventNotifyMethod: v }))}>
                      <SelectTrigger className="rounded-xl" data-testid="select-notify-method">
                        <SelectValue placeholder="Choose..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No notifications</SelectItem>
                        <SelectItem value="in_app">In-app notification</SelectItem>
                        <SelectItem value="email">Email (coming soon)</SelectItem>
                        <SelectItem value="sms">Text message / SMS (coming soon)</SelectItem>
                        <SelectItem value="both">Email + SMS (coming soon)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {(form.newEventNotifyMethod === "sms" || form.newEventNotifyMethod === "both") && (
                    <div>
                      <label className="text-xs text-muted-foreground mb-1.5 block font-medium">Phone Number</label>
                      <Input
                        data-testid="input-phone-number"
                        type="tel"
                        placeholder="+1 (555) 000-0000"
                        value={form.phoneNumber}
                        onChange={e => setForm(f => ({ ...f, phoneNumber: e.target.value }))}
                        className="rounded-xl"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="text-sm font-semibold mb-2 block">Bio</label>
                <Textarea data-testid="input-bio" placeholder="Tell the community about yourself..." value={form.bio} onChange={e => setForm(f => ({ ...f, bio: e.target.value }))} className="rounded-xl resize-none" rows={3} />
              </div>
              {(isEventOwnerPro || isVendorPro) && (
                <div>
                  <label className="text-sm font-semibold mb-2 block flex items-center gap-2">
                    Website URL <span className="text-xs font-normal text-primary bg-primary/10 px-2 py-0.5 rounded-full">Pro Feature</span>
                  </label>
                  <Input
                    data-testid="input-website-url"
                    placeholder="https://yourwebsite.com"
                    value={form.websiteUrl}
                    onChange={e => setForm(f => ({ ...f, websiteUrl: e.target.value }))}
                    className="rounded-xl"
                    type="url"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {isEventOwnerPro ? "Shown on your event cards so attendees can visit your site." : "Shown on your vendor cards at events."}
                  </p>
                </div>
              )}
              <Button onClick={() => upsertProfile({ ...form, category: form.category || null })} disabled={isSaving} className="rounded-xl" data-testid="button-save-profile">
                {isSaving ? "Saving..." : "Save Profile"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* EVENTS (Only for Event Owner Pro) */}
        {isEventOwnerPro && (
          <TabsContent value="events" className="mt-0 space-y-6">
            {myEvents.length > 0 && (
              <div className="space-y-6">
                <h3 className="text-xl font-display font-bold mb-4">My Events</h3>
                {myEvents.map(event => (
                  <Card key={event.id}>
                    <CardHeader className="flex flex-row items-center justify-between">
                      <div>
                        <CardTitle>{event.title}</CardTitle>
                        <CardDescription>{event.location} · {format(new Date(event.date), 'MMM d, yyyy')}</CardDescription>
                      </div>
                      <Link href={`/events/${event.id}`}>
                        <Button size="sm" variant="outline" className="rounded-xl">View Details</Button>
                      </Link>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="flex flex-wrap gap-3 text-sm mb-4">
                        <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5 text-primary" />{event.attendingCount || 0} attending</span>
                        <span className="flex items-center gap-1"><Package className="w-3.5 h-3.5 text-primary" />{event.vendorSpacesUsed || 0}/{event.vendorSpaces || 0} vendor spaces</span>
                      </div>
                      <div className="border-t pt-4">
                        <h5 className="text-sm font-semibold mb-3 flex items-center gap-2">
                          <Map className="w-4 h-4 text-primary" />Quick Map Edit
                        </h5>
                        <EventMapEditor eventId={event.id} />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            {myEvents.length === 0 && (
              <div className="text-center py-16 bg-card rounded-2xl border border-dashed border-border">
                <Package className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
                <p className="text-muted-foreground">No events yet. Start by adding your first market!</p>
                <Button asChild className="mt-4 rounded-xl" variant="outline">
                  <Link href="/add-event">Create Event</Link>
                </Button>
              </div>
            )}
          </TabsContent>
        )}

        {/* NOTIFICATIONS (alerts first, with owner/admin tools below) */}
        <TabsContent value="notifications" className="mt-0 flex flex-col gap-6">
          {isAdmin && (
            <Card className="order-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Bell className="w-5 h-5 text-primary" />Welcome Letters
                </CardTitle>
                <CardDescription>Automatically sent to new subscribers when they join. Edit and toggle each one independently.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {(["free", "pro"] as const).map((tier) => {
                  const state = tier === "free" ? wlFree : wlPro;
                  const setState = tier === "free" ? setWlFree : setWlPro;
                  const label = tier === "free" ? "Free Subscriber Welcome" : "Pro Subscriber Welcome";
                  const hint = tier === "free"
                    ? "Sent when a new user completes their profile for the first time."
                    : "Sent when a user activates a Pro subscription via Stripe or admin.";
                  return (
                    <div key={tier} className="rounded-xl border border-border p-5 space-y-4">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <p className="font-semibold text-foreground">{label}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>
                        </div>
                        <label className="flex items-center gap-2 cursor-pointer shrink-0">
                          <span className="text-xs font-medium text-muted-foreground">{state.enabled ? "Active" : "Disabled"}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={state.enabled}
                            onClick={() => setState(s => ({ ...s, enabled: !s.enabled }))}
                            className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none ${state.enabled ? "bg-primary" : "bg-muted"}`}
                            data-testid={`toggle-welcome-letter-${tier}`}
                          >
                            <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow ring-0 transition-transform ${state.enabled ? "translate-x-5" : "translate-x-0"}`} />
                          </button>
                        </label>
                      </div>
                      <div>
                        <label className="text-sm font-semibold mb-2 block">Notification Title</label>
                        <Input
                          placeholder={`e.g. Welcome to VendorGrid${tier === "pro" ? " Pro" : ""}!`}
                          value={state.title}
                          onChange={e => setState(s => ({ ...s, title: e.target.value }))}
                          className="rounded-xl"
                          data-testid={`input-wl-title-${tier}`}
                        />
                      </div>
                      <div>
                        <label className="text-sm font-semibold mb-2 block">Message</label>
                        <Textarea
                          placeholder="Write the welcome message here…"
                          value={state.message}
                          onChange={e => setState(s => ({ ...s, message: e.target.value }))}
                          className="rounded-xl resize-none"
                          rows={4}
                          data-testid={`input-wl-message-${tier}`}
                        />
                      </div>
                      <div className="flex justify-end">
                        <Button
                          size="sm"
                          className="rounded-xl"
                          disabled={!state.title || !state.message || isSavingWl}
                          onClick={() => saveWelcomeLetter({ tier, data: state })}
                          data-testid={`button-save-welcome-letter-${tier}`}
                        >
                          {isSavingWl ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving…</> : "Save Letter"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          {isEventOwnerPro && (
            <Card className="order-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Send className="w-5 h-5 text-primary" />Broadcast Notification</CardTitle>
                <CardDescription>Send an in-app push notification to users in your area.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-semibold mb-2 block">Target Audience</label>
                  <select
                    className="w-full h-11 rounded-xl border border-border px-3 bg-background text-foreground text-sm"
                    value={notifForm.targetAudience}
                    onChange={e => setNotifForm(f => ({ ...f, targetAudience: e.target.value }))}
                    data-testid="select-target-audience"
                  >
                    <option value="vendor_pro">Pro accounts</option>
                    <option value="general">General (free) accounts</option>
                    <option value="all">All accounts</option>
                  </select>
                </div>
                <div>
                  <label className="text-sm font-semibold mb-2 block">Filter by Area Code <span className="font-normal text-muted-foreground">(optional — leave empty to reach all)</span></label>
                  <div className="flex gap-2">
                    <Input
                      placeholder="e.g. 90210"
                      value={broadcastAreaInput}
                      onChange={e => setBroadcastAreaInput(e.target.value.replace(/\D/g, '').slice(0, 5))}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && broadcastAreaInput.length === 5 && !broadcastAreaCodes.includes(broadcastAreaInput)) {
                          setBroadcastAreaCodes(c => [...c, broadcastAreaInput]);
                          setBroadcastAreaInput('');
                        }
                      }}
                      className="rounded-xl font-mono"
                      data-testid="input-broadcast-area-code"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-xl shrink-0"
                      disabled={broadcastAreaInput.length !== 5 || broadcastAreaCodes.includes(broadcastAreaInput)}
                      onClick={() => { setBroadcastAreaCodes(c => [...c, broadcastAreaInput]); setBroadcastAreaInput(''); }}
                      data-testid="button-add-broadcast-area"
                    >Add</Button>
                  </div>
                  {broadcastAreaCodes.length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-2">
                      {broadcastAreaCodes.map(code => (
                        <span key={code} className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-sm font-mono font-medium text-primary">
                          {code}
                          <button onClick={() => setBroadcastAreaCodes(c => c.filter(x => x !== code))} aria-label={`Remove area code ${code}`} title={`Remove area code ${code}`} className="hover:text-destructive transition-colors" data-testid={`button-remove-broadcast-area-${code}`}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="text-sm font-semibold mb-2 block">Notification Title</label>
                  <Input
                    data-testid="input-notif-title"
                    placeholder="e.g. New Market Open — Spring Edition!"
                    value={notifForm.title}
                    onChange={e => setNotifForm(f => ({ ...f, title: e.target.value }))}
                    className="rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold mb-2 block">Message</label>
                  <Textarea
                    data-testid="input-notif-message"
                    placeholder="Write your message..."
                    value={notifForm.message}
                    onChange={e => setNotifForm(f => ({ ...f, message: e.target.value }))}
                    className="rounded-xl resize-none"
                    rows={4}
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold mb-2 block">Link to Event (Optional)</label>
                  <select
                    className="w-full h-11 rounded-xl border border-border px-3 bg-background text-foreground text-sm"
                    value={selectedEventId || ""}
                    onChange={e => setSelectedEventId(e.target.value ? Number(e.target.value) : null)}
                    data-testid="select-event"
                  >
                    <option value="">No event link</option>
                    {myEvents.map(e => (
                      <option key={e.id} value={e.id}>{e.title}</option>
                    ))}
                  </select>
                </div>
                <Button
                  className="rounded-xl w-full bg-gradient-to-r from-primary to-amber-500"
                  disabled={!notifForm.title || !notifForm.message || isSendingNotif}
                  onClick={() => {
                    sendNotification({ title: notifForm.title, message: notifForm.message, eventId: selectedEventId || undefined, targetAudience: notifForm.targetAudience, targetAreaCodes: broadcastAreaCodes });
                    setNotifForm({ title: "", message: "", targetAudience: "vendor_pro" });
                    setBroadcastAreaCodes([]);
                    setBroadcastAreaInput('');
                    setSelectedEventId(null);
                  }}
                  data-testid="button-send-notification"
                >
                  {isSendingNotif ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Sending...</> : <><Send className="w-4 h-4 mr-2" />Send Notification</>}
                </Button>
              </CardContent>
            </Card>
          )}

          {/* My Alerts */}
          <Card className="order-1">
            <CardHeader className="flex flex-row items-center justify-between">
              <div><CardTitle>My Alerts</CardTitle><CardDescription>In-app alerts from event owners and the platform.</CardDescription></div>
              {alertUnreadCount > 0 && (
                <Button size="sm" variant="outline" className="rounded-xl" onClick={() => markAllRead()}>Mark all read</Button>
              )}
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {(notifications || []).length === 0 && (
                  <div className="text-center py-12 text-muted-foreground">
                    <Bell className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p>No notifications yet.</p>
                  </div>
                )}
                {(notifications || []).map((n: any) => (
                  <div key={n.id} className={`p-4 rounded-xl border transition-all ${n.read ? 'bg-muted/30 border-border/30' : 'bg-primary/5 border-primary/20'}`} data-testid={`notification-${n.id}`}>
                    <div className="flex items-start gap-3">
                      <div className={`w-2 h-2 rounded-full mt-2 shrink-0 ${n.read ? 'bg-muted-foreground/30' : 'bg-primary'}`} />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm text-foreground">{n.title}</p>
                        <p className="text-sm text-muted-foreground mt-0.5">{n.message}</p>
                        <p className="text-xs text-muted-foreground mt-1">{format(new Date(n.createdAt), 'MMM d, h:mm a')}</p>
                      </div>
                      {n.eventId && (
                        <Link href={`/events/${n.eventId}`}>
                          <Button size="sm" variant="outline" className="rounded-xl h-7 text-xs">View Event</Button>
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* DIRECT MESSAGES */}
        <TabsContent value="messages" className="mt-0 space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><MessageSquare className="w-5 h-5 text-primary" />Direct Messages</CardTitle>
                <CardDescription>Send a private message to any user on VendorGrid.</CardDescription>
              </div>
              <Button size="sm" className="rounded-xl" onClick={() => { setDmRecipient(null); setDmSearchQ(""); setDmComposeContent(""); setDmComposeOpen(true); }}>
                <MessageCircle className="w-4 h-4 mr-1.5" />New Message
              </Button>
            </CardHeader>
            <CardContent>
              {/* Inbox / Sent toggle */}
              <div className="flex gap-1 p-1 bg-muted/50 rounded-xl mb-4 w-fit">
                <button
                  onClick={() => setDmView("inbox")}
                  className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${dmView === "inbox" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  Inbox {dmUnreadCount > 0 && <span className="ml-1 bg-destructive text-destructive-foreground text-xs rounded-full px-1.5 py-0.5">{dmUnreadCount}</span>}
                </button>
                <button
                  onClick={() => setDmView("sent")}
                  className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${dmView === "sent" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  Sent
                </button>
              </div>

              {dmView === "inbox" && (
                (dmInbox as any[]).length === 0 ? (
                  <div className="text-center py-10 text-muted-foreground">
                    <MessageSquare className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p className="text-sm">No messages yet. Send your first message!</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(dmInbox as any[]).map((conv: any) => (
                      <button
                        key={conv.otherId}
                        className={`w-full text-left p-4 rounded-xl border transition-all hover:bg-muted/50 ${conv.unreadCount > 0 ? 'bg-primary/5 border-primary/20' : 'bg-muted/20 border-border/30'}`}
                        onClick={() => openThread(conv.otherId, conv.otherBusinessName || conv.otherName)}
                        data-testid={`dm-conv-${conv.otherId}`}
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <User className="w-4 h-4 text-primary" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-semibold text-sm text-foreground truncate">
                                {conv.otherBusinessName || conv.otherName}
                              </p>
                              <div className="flex items-center gap-2 shrink-0">
                                {conv.unreadCount > 0 && (
                                  <span className="bg-destructive text-destructive-foreground text-xs rounded-full px-1.5 py-0.5 min-w-[18px] text-center">{conv.unreadCount}</span>
                                )}
                                <span className="text-xs text-muted-foreground">{format(new Date(conv.lastAt), 'MMM d')}</span>
                              </div>
                            </div>
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              {conv.lastSenderId === userId ? "You: " : ""}{conv.lastContent}
                            </p>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )
              )}

              {dmView === "sent" && (
                (dmSent as any[]).length === 0 ? (
                  <div className="text-center py-10 text-muted-foreground">
                    <Send className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p className="text-sm">No sent messages yet.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(dmSent as any[]).map((msg: any) => (
                      <button
                        key={msg.id}
                        className="w-full text-left p-4 rounded-xl border bg-muted/20 border-border/30 transition-all hover:bg-muted/50"
                        onClick={() => openThread(msg.recipientId, msg.recipientName)}
                        data-testid={`dm-sent-${msg.id}`}
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center shrink-0">
                            <User className="w-4 h-4 text-muted-foreground" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-semibold text-sm text-foreground truncate">To: {msg.recipientName}</p>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className={`text-xs px-2 py-0.5 rounded-full ${msg.read ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary'}`}>
                                  {msg.read ? "Read" : "Unread"}
                                </span>
                                <span className="text-xs text-muted-foreground">{format(new Date(msg.createdAt), 'MMM d, h:mm a')}</span>
                              </div>
                            </div>
                            <p className="text-xs text-muted-foreground truncate mt-0.5">{msg.content}</p>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* DM Compose Dialog */}
        <Dialog open={dmComposeOpen} onOpenChange={(o) => { setDmComposeOpen(o); if (!o) { setDmRecipient(null); setDmSearchQ(""); setDmComposeContent(""); } }}>
          <DialogContent className="rounded-2xl max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><MessageCircle className="w-5 h-5 text-primary" />New Message</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              {!dmRecipient ? (
                <div>
                  <label className="text-sm font-semibold mb-2 block">Search for a user</label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <Input
                      placeholder="Name or business name…"
                      value={dmSearchQ}
                      onChange={e => setDmSearchQ(e.target.value)}
                      className="rounded-xl pl-9"
                      autoFocus
                    />
                  </div>
                  {isSearching && <p className="text-xs text-muted-foreground mt-2">Searching…</p>}
                  {!isSearching && dmSearchQ.length >= 2 && (dmSearchResults as any[]).length === 0 && (
                    <p className="text-xs text-muted-foreground mt-2">No users found.</p>
                  )}
                  {(dmSearchResults as any[]).length > 0 && (
                    <div className="mt-2 space-y-1 max-h-56 overflow-y-auto">
                      {(dmSearchResults as any[]).map((u: any) => (
                        <button
                          key={u.id}
                          className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted/60 transition-colors flex items-center gap-3"
                          onClick={() => { setDmRecipient(u); setDmSearchQ(""); }}
                        >
                          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <User className="w-4 h-4 text-primary" />
                          </div>
                          <div>
                            <p className="text-sm font-medium text-foreground">{u.businessName || u.name}</p>
                            {u.businessName && <p className="text-xs text-muted-foreground">{u.name}</p>}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-muted/40 border border-border/40">
                    <button onClick={() => setDmRecipient(null)} aria-label="Back to conversations" title="Back to conversations" className="text-muted-foreground hover:text-foreground transition-colors">
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                      <User className="w-3.5 h-3.5 text-primary" />
                    </div>
                    <p className="text-sm font-semibold">{dmRecipient.businessName || dmRecipient.name}</p>
                  </div>
                  <div>
                    <label className="text-sm font-semibold mb-2 block">Message</label>
                    <Textarea
                      placeholder="Write your message…"
                      value={dmComposeContent}
                      onChange={e => setDmComposeContent(e.target.value)}
                      className="rounded-xl resize-none"
                      rows={4}
                      autoFocus
                    />
                  </div>
                  <Button
                    className="w-full rounded-xl"
                    disabled={!dmComposeContent.trim() || sendDm.isPending}
                    onClick={() => sendDm.mutate({ recipientId: dmRecipient.id, content: dmComposeContent })}
                  >
                    {sendDm.isPending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Sending…</> : <><Send className="w-4 h-4 mr-2" />Send Message</>}
                  </Button>
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>

        {/* DM Thread Dialog */}
        <Dialog open={dmThreadOpen} onOpenChange={(o) => { setDmThreadOpen(o); if (!o) setDmReplyContent(""); }}>
          <DialogContent className="rounded-2xl max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <MessageSquare className="w-5 h-5 text-primary" />
                {dmThreadOther?.name || "Conversation"}
              </DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-3 pt-2">
              <div className="max-h-80 overflow-y-auto space-y-3 pr-1">
                {(dmThreadMessages as any[]).length === 0 && (
                  <p className="text-center text-sm text-muted-foreground py-6">No messages yet.</p>
                )}
                {(dmThreadMessages as any[]).map((msg: any) => {
                  const isMine = msg.senderId === userId;
                  return (
                    <div key={msg.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[75%] px-4 py-2.5 rounded-2xl text-sm ${isMine ? 'bg-primary text-primary-foreground rounded-br-sm' : 'bg-muted border border-border/40 rounded-bl-sm'}`}>
                        <p>{msg.content}</p>
                        <p className={`text-xs mt-1 ${isMine ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
                          {format(new Date(msg.createdAt), 'MMM d, h:mm a')}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2 pt-2 border-t border-border/40">
                <Textarea
                  placeholder="Reply…"
                  value={dmReplyContent}
                  onChange={e => setDmReplyContent(e.target.value)}
                  className="rounded-xl resize-none text-sm"
                  rows={2}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && dmReplyContent.trim()) {
                      e.preventDefault();
                      replyDm.mutate(dmReplyContent);
                    }
                  }}
                />
                <Button
                  size="sm"
                  className="rounded-xl self-end px-4"
                  disabled={!dmReplyContent.trim() || replyDm.isPending}
                  onClick={() => replyDm.mutate(dmReplyContent)}
                >
                  {replyDm.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* EVENT MAP (Event Owner Pro only) */}
        {isEventOwnerPro && (
          <TabsContent value="map" className="mt-0">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Map className="w-5 h-5 text-primary" />Event Map Builder</CardTitle>
                <CardDescription>Select one of your events and design the vendor layout. Click an empty cell after typing a spot name to place it.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-semibold mb-2 block">Select Event</label>
                  <select
                    className="w-full h-11 rounded-xl border border-border px-3 bg-background text-foreground text-sm"
                    value={selectedEventId || ""}
                    onChange={e => setSelectedEventId(e.target.value ? Number(e.target.value) : null)}
                    data-testid="select-event-map"
                  >
                    <option value="">Choose an event...</option>
                    {myEvents.map(e => (
                      <option key={e.id} value={e.id}>{e.title}</option>
                    ))}
                  </select>
                </div>
                {selectedEventId && (
                  <div className="pt-4 border-t">
                    <EventMapEditor eventId={selectedEventId} readOnly={false} />
                  </div>
                )}
                {!selectedEventId && (
                  <div className="text-center py-12 bg-muted/30 rounded-2xl border border-dashed">
                    <Map className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p className="text-sm text-muted-foreground">Select an event above to start building its vendor map.</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}

        {/* BILLING */}
        <TabsContent value="billing" className="mt-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><CreditCard className="w-5 h-5 text-primary" />Subscription</CardTitle>
              <CardDescription>Manage your Pro subscription and billing.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className={`p-6 rounded-2xl border-2 ${hasActivePro ? 'border-green-500/30 bg-green-50/50 dark:bg-green-900/10' : 'border-border bg-muted/50'}`}>
                <div className="flex items-center gap-3">
                  {hasActivePro ? <Crown className="w-7 h-7 text-amber-500" /> : <CreditCard className="w-7 h-7 text-muted-foreground" />}
                  <div>
                    <p className="font-bold text-lg text-foreground">{hasActivePro ? currentTierLabel : "Free Account"}</p>
                    <p className="text-sm text-muted-foreground">
                      {isAdmin ? "Admin account — full platform access with all fees waived." : hasActivePro ? "Your Pro subscription is active." : "Upgrade to unlock premium features."}
                    </p>
                  </div>
                </div>
                {isAdmin && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {["Event Owner Pro", "Vendor Pro"].map(tier => (
                      <Badge key={tier} className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                        <CheckCircle className="w-3 h-3 mr-1" />{tier}
                      </Badge>
                    ))}
                    <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border border-green-300 dark:border-green-700">
                      <Star className="w-3 h-3 mr-1" />All Fees Waived
                    </Badge>
                  </div>
                )}
              </div>
              {hasActivePro && !isAdmin ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-3">
                    <Button variant="outline" onClick={() => portal()} disabled={isPortal} className="rounded-xl" data-testid="button-manage-billing">
                      <CreditCard className="w-4 h-4 mr-2" />
                      {isPortal ? "Opening..." : "Manage Billing & Payment"}
                    </Button>
                    <Button variant="outline" onClick={() => portal()} disabled={isPortal} className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" data-testid="button-cancel-subscription">
                      {isPortal ? "Opening..." : "Cancel Subscription"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">Canceling keeps your Pro access until the end of the current billing period. No partial refunds.</p>
                </div>
              ) : !hasActivePro ? (
                <Button onClick={() => setLocation("/pro")} className="rounded-xl bg-gradient-to-r from-primary to-amber-500 shadow-lg" data-testid="button-go-upgrade">
                  <Crown className="w-4 h-4 mr-2" />View Pro Plans
                </Button>
              ) : null}
            </CardContent>
          </Card>

          {/* ADMIN: Promo Code Management */}
          {isAdmin && <AdminPromoSection userId={userId || ""} />}
        </TabsContent>

        {/* PAYMENTS */}
        {isEventOwnerPro && (
          <TabsContent value="payments" className="mt-0 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><DollarSign className="w-5 h-5 text-primary" />Payment Processing</CardTitle>
                <CardDescription>Connect a payment processor so vendors can pay for spaces directly to you. You can connect Stripe, Square, or both — the first one configured will be used.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">

                {/* Stripe Connect */}
                <div className="rounded-2xl border p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 flex items-center justify-center">
                        <CreditCard className="w-5 h-5 text-[#635BFF]" />
                      </div>
                      <div>
                        <p className="font-semibold text-foreground">Stripe</p>
                        <p className="text-xs text-muted-foreground">Payments go directly to your Stripe account</p>
                      </div>
                    </div>
                    {connectStatus?.stripe?.onboarded ? (
                      <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border-green-300 dark:border-green-700 gap-1.5">
                        <CheckCircle className="w-3.5 h-3.5" />Connected
                      </Badge>
                    ) : connectStatus?.stripe ? (
                      <Badge variant="outline" className="text-amber-600 border-amber-400 gap-1.5">
                        <Loader2 className="w-3.5 h-3.5" />Onboarding incomplete
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-muted-foreground gap-1.5">Not connected</Badge>
                    )}
                  </div>

                  {connectStatus?.stripe?.onboarded ? (
                    <div className="flex gap-3 flex-wrap">
                      <p className="text-sm text-muted-foreground flex-1">Account ID: <code className="text-xs bg-muted px-1.5 py-0.5 rounded">{connectStatus.stripe.accountId}</code></p>
                      <Button size="sm" variant="outline" className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => disconnectStripe()} disabled={isDisconnectingStripe} data-testid="button-disconnect-stripe">
                        {isDisconnectingStripe ? <Loader2 className="w-4 h-4 animate-spin" /> : "Disconnect"}
                      </Button>
                    </div>
                  ) : connectStatus?.stripe && !connectStatus.stripe.onboarded ? (
                    <div className="flex gap-3 flex-wrap items-center">
                      <p className="text-sm text-muted-foreground flex-1">Your Stripe account needs to finish onboarding before it can accept payments.</p>
                      <div className="flex gap-2">
                        <Button size="sm" className="rounded-xl" onClick={() => startStripeConnect()} disabled={isStartingStripe} data-testid="button-continue-stripe-onboarding">
                          {isStartingStripe ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Redirecting...</> : "Continue Setup"}
                        </Button>
                        <Button size="sm" variant="outline" className="rounded-xl" onClick={() => verifyStripe()} disabled={isVerifyingStripe} data-testid="button-verify-stripe">
                          {isVerifyingStripe ? <Loader2 className="w-4 h-4 animate-spin" /> : "Check Status"}
                        </Button>
                        <Button size="sm" variant="outline" className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => disconnectStripe()} disabled={isDisconnectingStripe}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button className="rounded-xl gap-2" onClick={() => startStripeConnect()} disabled={isStartingStripe} data-testid="button-connect-stripe">
                      {isStartingStripe ? <><Loader2 className="w-4 h-4 animate-spin" />Redirecting to Stripe...</> : <><CreditCard className="w-4 h-4" />Connect Stripe Account</>}
                    </Button>
                  )}
                </div>

                {/* Square */}
                <div className="rounded-2xl border p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center">
                        <span className="font-bold text-lg text-foreground">⬛</span>
                      </div>
                      <div>
                        <p className="font-semibold text-foreground">Square</p>
                        <p className="text-xs text-muted-foreground">Accept payments through your Square account</p>
                      </div>
                    </div>
                    {connectStatus?.square?.connected ? (
                      <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border-green-300 dark:border-green-700 gap-1.5">
                        <CheckCircle className="w-3.5 h-3.5" />Connected
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-muted-foreground gap-1.5">Not connected</Badge>
                    )}
                  </div>

                  {connectStatus?.square?.connected ? (
                    <div className="flex gap-3 flex-wrap items-center">
                      <p className="text-sm text-muted-foreground flex-1">Location ID: <code className="text-xs bg-muted px-1.5 py-0.5 rounded">{connectStatus.square.locationId}</code></p>
                      <Button size="sm" variant="outline" className="rounded-xl border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => disconnectSquare()} disabled={isDisconnectingSquare} data-testid="button-disconnect-square">
                        {isDisconnectingSquare ? <Loader2 className="w-4 h-4 animate-spin" /> : "Disconnect"}
                      </Button>
                    </div>
                  ) : squareFormVisible ? (
                    <div className="space-y-3">
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Square Access Token</p>
                        <Input
                          type="password"
                          placeholder="EAAAl..."
                          value={squareForm.accessToken}
                          onChange={e => setSquareForm(f => ({ ...f, accessToken: e.target.value }))}
                          className="rounded-xl font-mono text-sm"
                          data-testid="input-square-access-token"
                        />
                        <p className="text-xs text-muted-foreground">Found in your Square Developer Dashboard → Applications → Credentials</p>
                      </div>
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Location ID</p>
                        <Input
                          placeholder="LG4FSQW8ZK06V"
                          value={squareForm.locationId}
                          onChange={e => setSquareForm(f => ({ ...f, locationId: e.target.value }))}
                          className="rounded-xl font-mono text-sm"
                          data-testid="input-square-location-id"
                        />
                        <p className="text-xs text-muted-foreground">Found in Square Dashboard → Locations</p>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" className="rounded-xl" onClick={() => saveSquare(squareForm)} disabled={isSavingSquare || !squareForm.accessToken || !squareForm.locationId} data-testid="button-save-square">
                          {isSavingSquare ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Verifying...</> : "Save & Connect"}
                        </Button>
                        <Button size="sm" variant="outline" className="rounded-xl" onClick={() => { setSquareFormVisible(false); setSquareForm({ accessToken: "", locationId: "" }); }}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <Button variant="outline" className="rounded-xl gap-2" onClick={() => setSquareFormVisible(true)} data-testid="button-connect-square">
                      <DollarSign className="w-4 h-4" />Connect Square Account
                    </Button>
                  )}
                </div>

                <p className="text-xs text-muted-foreground">When a vendor pays for a space at your event, funds go directly to your connected payment account. VendorGrid does not collect a fee on Pro vendor registrations.</p>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

function ReferralGiftCard() {
  const { data, isLoading } = useReferralCode();
  const { mutate: createCode, isPending } = useCreateReferralCode();
  const [codeInput, setCodeInput] = useState("");
  const [copied, setCopied] = useState(false);
  const code = data?.code;
  const shareLink = code ? `${window.location.origin}/upgrade?ref=${code}` : "";
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(shareLink); } catch { /* clipboard unavailable — the link below is still selectable */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Gift className="w-5 h-5 text-primary" />Gift Pro to friends</CardTitle>
        <CardDescription>Share your personal gift code — friends get 44 days free (14-day trial + 1 free month) when they sign up for Pro. When a friend's first payment goes through, you get a free month of Pro. No limit.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
        ) : code ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <span className="px-4 py-2 rounded-xl bg-primary/10 border border-primary/20 font-mono text-lg font-bold tracking-wider">{code}</span>
              <Button variant="outline" size="sm" onClick={copyLink} className="rounded-xl" data-testid="button-copy-gift-link">
                {copied ? <><CheckCircle className="w-4 h-4 mr-1 text-green-500" />Copied!</> : <><Copy className="w-4 h-4 mr-1" />Copy share link</>}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground break-all">{shareLink}</p>
            <div className="flex gap-6 text-sm">
              <span><strong>{data?.usesCount ?? 0}</strong> friends signed up</span>
              <span><strong>{data?.rewardsGranted ?? 0}</strong> free months earned</span>
            </div>
          </>
        ) : (
          <div className="flex gap-2 max-w-md">
            <Input
              placeholder="Pick your code, e.g. TROY"
              value={codeInput}
              onChange={e => setCodeInput(e.target.value.toUpperCase())}
              className="rounded-xl font-mono uppercase"
              data-testid="input-gift-code"
            />
            <Button
              onClick={() => createCode(codeInput.trim())}
              disabled={!codeInput.trim() || isPending}
              className="rounded-xl shrink-0"
              data-testid="button-create-gift-code"
            >
              {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Create my code"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
