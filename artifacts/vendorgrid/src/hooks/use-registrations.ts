import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { api } from "@shared/routes";

export function useEventRegistrations(eventId: number) {
  return useQuery({
    queryKey: ["/api/events", eventId, "registrations"],
    queryFn: async () => {
      const res = await fetch(`/api/events/${eventId}/registrations`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!eventId,
  });
}

export function useRegisterVendorSpace(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (data: { spotId?: string; spotName?: string; registrationCode?: string }) => {
      const res = await fetch(`/api/events/${eventId}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.message); }
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      queryClient.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      queryClient.invalidateQueries({ queryKey: [api.events.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/registrations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      if (data.clientSecret) {
        toast({ title: "Space reserved!", description: "Complete payment to confirm your spot." });
      } else {
        toast({ title: "Registered!", description: "You've been registered for this event." });
      }
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
}

export function useUserRegistrations() {
  return useQuery({
    queryKey: ["/api/vendor/registrations"],
    queryFn: async () => {
      const res = await fetch("/api/vendor/registrations", { credentials: "include" });
      if (res.status === 401) return [];
      if (!res.ok) {
        const error = await res.json().catch(() => ({ message: "Failed to load registered markets." }));
        throw new Error(error.message || "Failed to load registered markets.");
      }
      return res.json();
    },
    retry: false,
  });
}

export function useSetManualFeeStatus() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async ({ registrationId, paid }: { registrationId: number; paid: boolean }) => {
      const res = await fetch(`/api/vendor/registrations/${registrationId}/manual-fee-status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ paid }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({ message: "Failed to update fee status." }));
        throw new Error(error.message);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/registrations"] });
      toast({ title: "Fee status updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Could not update fee status", description: error.message, variant: "destructive" });
    },
  });
}

export function useApproveApplication(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (regId: number) => {
      const res = await fetch(`/api/events/${eventId}/registrations/${regId}/approve`, { method: "PATCH", credentials: "include" });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "Failed to approve."); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      queryClient.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      toast({ title: "Application approved!" });
    },
    onError: (e: Error) => toast({ title: "Failed to approve.", description: e.message, variant: "destructive" }),
  });
}

export function useRejectApplication(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (regId: number) => {
      const res = await fetch(`/api/events/${eventId}/registrations/${regId}/reject`, { method: "PATCH", credentials: "include" });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "Failed to decline."); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      queryClient.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      toast({ title: "Application declined." });
    },
    onError: (e: Error) => toast({ title: "Failed to decline.", description: e.message, variant: "destructive" }),
  });
}

export function useDeclareVendingIntent(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/events/${eventId}/declare-intent`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.message); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      toast({ title: "Intent submitted!", description: "The event organizer has been notified and will review your request." });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
}

export function useUnregisterVendorSpace(eventId: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/events/${eventId}/unregister`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({ message: "Failed to unregister" }));
        throw new Error(e.message);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      queryClient.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      queryClient.invalidateQueries({ queryKey: [api.events.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/registrations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor/analytics"] });
      toast({ title: "Unregistered", description: "Your space registration has been canceled." });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
}
