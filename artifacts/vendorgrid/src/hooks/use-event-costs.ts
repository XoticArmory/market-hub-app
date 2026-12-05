import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

export interface EventCost {
  id: number;
  eventId: number;
  category: string;
  customLabel: string | null;
  amountCents: number;
  createdBy: string;
  createdAt: string;
}

export interface EventCostsResponse {
  costs: EventCost[];
  // True when the event_costs table doesn't exist yet (the 0005 SQL hasn't
  // been run). The page shows an honest "unavailable" state instead of
  // erroring; nothing else on the page depends on costs.
  unavailable: boolean;
}

export function useEventCosts(eventId: number) {
  return useQuery<EventCostsResponse>({
    queryKey: ["/api/events", eventId, "costs"],
    queryFn: async () => {
      const res = await fetch(`/api/events/${eventId}/costs`, { credentials: "include" });
      if (!res.ok) {
        // Fail safe: a missing table or a server error never breaks the
        // manage page — the costs section renders its unavailable state.
        return { costs: [], unavailable: true };
      }
      return res.json();
    },
    enabled: !!eventId,
    retry: false,
  });
}

export function useAddEventCost(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (data: { category: string; customLabel?: string; amountCents: number }) => {
      const res = await fetch(`/api/events/${eventId}/costs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "Failed to save the cost."); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "costs"] });
      toast({ title: "Cost saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save cost", description: e.message, variant: "destructive" }),
  });
}

export function useDeleteEventCost(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (costId: number) => {
      const res = await fetch(`/api/events/${eventId}/costs/${costId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "Failed to delete the cost."); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "costs"] });
      toast({ title: "Cost removed" });
    },
    onError: (e: Error) => toast({ title: "Could not remove cost", description: e.message, variant: "destructive" }),
  });
}
