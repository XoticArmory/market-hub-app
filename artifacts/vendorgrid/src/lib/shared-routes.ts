import { z } from "zod";

const _any = z.any();

export const errorSchemas = {
  validation: z.object({ message: z.string(), field: z.string().optional() }),
  notFound: z.object({ message: z.string() }),
  unauthorized: z.object({ message: z.string() }),
};

export const PRO_TIERS = {
  vendor_pro: { label: "VendorGrid Pro", price: 1495, displayPrice: "$14.95" },
} as const;

// Keep in sync with artifacts/api-server/src/shared-routes.ts (the server
// copy). Vendor categories are profile-level (user_profiles.category):
// picked in setup and on the profile, and read by the per-category vendor
// tally on the organizer manage page.
export const VENDOR_CATEGORIES = [
  "Baked Goods & Food",
  "Crafts & Handmade",
  "Jewelry",
  "Art & Photography",
  "Clothing & Accessories",
  "Home & Decor",
  "Health & Beauty",
  "Toys & Games",
  "Plants & Garden",
  "Services",
  "Other",
  "Event Coordinator",
] as const;

// Organizer cost categories for the per-event cost log on the manage page.
// "custom" entries carry a free-text label typed by the organizer.
export const EVENT_COST_CATEGORIES = [
  { value: "space_rental", label: "Event space rental" },
  { value: "marketing", label: "Marketing" },
  { value: "supplies", label: "Supplies" },
  { value: "decorations", label: "Decorations" },
  { value: "custom", label: "Custom" },
] as const;

export const api = {
  profile: {
    get: { method: "GET" as const, path: "/api/profile" as const, responses: { 200: _any } },
    getById: { method: "GET" as const, path: "/api/profile/:userId" as const, responses: { 200: _any } },
    upsert: { method: "POST" as const, path: "/api/profile" as const, input: _any, responses: { 200: _any } },
    completeOnboarding: { method: "POST" as const, path: "/api/profile/onboarding" as const, responses: { 200: _any } },
  },
  events: {
    list: { method: "GET" as const, path: "/api/events" as const, responses: { 200: z.array(_any) } },
    states: { method: "GET" as const, path: "/api/events/states" as const, responses: { 200: z.array(_any) } },
    get: { method: "GET" as const, path: "/api/events/:id" as const, responses: { 200: _any, 404: errorSchemas.notFound } },
    create: { method: "POST" as const, path: "/api/events" as const, input: _any, responses: { 201: _any } },
    delete: { method: "DELETE" as const, path: "/api/events/:id" as const, responses: { 204: z.void() } },
  },
  attendance: {
    setStatus: { method: "POST" as const, path: "/api/events/:eventId/attendance" as const, input: z.object({ status: z.enum(["attending", "interested"]) }), responses: { 200: _any } },
    removeStatus: { method: "DELETE" as const, path: "/api/events/:eventId/attendance" as const, responses: { 204: z.void() } },
  },
  vendorPosts: {
    listByEvent: { method: "GET" as const, path: "/api/events/:eventId/posts" as const, responses: { 200: z.array(_any) } },
    create: { method: "POST" as const, path: "/api/events/:eventId/posts" as const, input: _any, responses: { 201: _any } },
  },
  messages: {
    list: { method: "GET" as const, path: "/api/messages" as const, responses: { 200: z.array(_any) } },
    create: { method: "POST" as const, path: "/api/messages" as const, input: _any, responses: { 201: _any } },
  },
  notifications: {
    list: { method: "GET" as const, path: "/api/notifications" as const, responses: { 200: z.array(_any) } },
    send: { method: "POST" as const, path: "/api/notifications/send" as const, input: z.object({ eventId: z.number().optional(), title: z.string(), message: z.string() }), responses: { 200: _any } },
    markRead: { method: "PATCH" as const, path: "/api/notifications/:id/read" as const, responses: { 200: _any } },
    markAllRead: { method: "POST" as const, path: "/api/notifications/read-all" as const, responses: { 200: _any } },
    unreadCount: { method: "GET" as const, path: "/api/notifications/unread-count" as const, responses: { 200: _any } },
  },
  eventMap: {
    get: { method: "GET" as const, path: "/api/events/:id/map" as const, responses: { 200: _any } },
    save: { method: "PUT" as const, path: "/api/events/:id/map" as const, input: z.object({ mapData: _any }), responses: { 200: _any } },
  },
  vendorRegistrations: {
    listByEvent: { method: "GET" as const, path: "/api/events/:eventId/registrations" as const, responses: { 200: z.array(_any) } },
    create: { method: "POST" as const, path: "/api/events/:eventId/register" as const, input: z.object({ spotId: z.string().optional(), spotName: z.string().optional() }), responses: { 200: _any } },
    setManualFeeStatus: { method: "PATCH" as const, path: "/api/vendor/registrations/:registrationId/manual-fee-status" as const, input: z.object({ paid: z.boolean() }), responses: { 200: _any } },
  },
  admin: {
    getSettings: { method: "GET" as const, path: "/api/admin/settings" as const, responses: { 200: z.array(_any) } },
    upsertSetting: { method: "POST" as const, path: "/api/admin/settings" as const, input: z.object({ key: z.string(), value: z.string() }), responses: { 200: _any } },
    getUsers: { method: "GET" as const, path: "/api/admin/users" as const, responses: { 200: z.array(_any) } },
    setUserAdmin: { method: "POST" as const, path: "/api/admin/users/:userId/admin" as const, input: z.object({ isAdmin: z.boolean() }), responses: { 200: _any } },
    deleteEvent: { method: "DELETE" as const, path: "/api/admin/events/:id" as const, responses: { 204: z.void() } },
    getStats: { method: "GET" as const, path: "/api/admin/stats" as const, responses: { 200: _any } },
    getEvents: { method: "GET" as const, path: "/api/admin/events" as const, responses: { 200: z.array(_any) } },
    getRegistrations: { method: "GET" as const, path: "/api/admin/registrations" as const, responses: { 200: z.array(_any) } },
    getAnalytics: { method: "GET" as const, path: "/api/admin/analytics/:userId" as const, responses: { 200: _any } },
  },
  stripe: {
    subscriptionStatus: { method: "GET" as const, path: "/api/stripe/subscription" as const, responses: { 200: _any } },
    checkout: { method: "POST" as const, path: "/api/stripe/checkout" as const, responses: { 200: z.object({ url: z.string() }) } },
    manageSubscription: { method: "POST" as const, path: "/api/stripe/portal" as const, responses: { 200: z.object({ url: z.string() }) } },
    acceptTerms: { method: "POST" as const, path: "/api/stripe/terms-accept" as const, responses: { 200: _any } },
  },
};

export function buildUrl(path: string, params?: Record<string, string | number>): string {
  let url = path;
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (url.includes(`:${key}`)) url = url.replace(`:${key}`, String(value));
    });
  }
  return url;
}
