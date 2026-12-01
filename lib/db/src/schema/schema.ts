import { pgTable, text, serial, timestamp, integer, varchar, boolean, jsonb, numeric, unique, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { users } from "./auth";

export const userProfiles = pgTable("user_profiles", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().unique().references(() => users.id),
  profileType: text("profile_type").notNull().default("general"),
  subscriptionTier: text("subscription_tier").notNull().default("free"),
  areaCode: text("area_code"),
  bio: text("bio"),
  businessName: text("business_name"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  subscriptionStatus: text("subscription_status").default("inactive"),
  websiteUrl: text("website_url"),
  notificationAreaCodes: text("notification_area_codes").array().default([]),
  isAdmin: boolean("is_admin").default(false),
  onboardingComplete: boolean("onboarding_complete").default(false),
  termsAcceptedAt: timestamp("terms_accepted_at"),
  stripeConnectAccountId: text("stripe_connect_account_id"),
  stripeConnectOnboarded: boolean("stripe_connect_onboarded").default(false),
  squareAccessToken: text("square_access_token_connect"),
  squareLocationId: text("square_location_id_connect"),
  phoneNumber: text("phone_number"),
  newEventNotifyMethod: text("new_event_notify_method").default("none"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  location: text("location").notNull(),
  areaCode: text("area_code"),
  date: timestamp("date").notNull(),
  endTime: timestamp("end_time"),
  vendorSpaces: integer("vendor_spaces").default(0),
  vendorSpacesUsed: integer("vendor_spaces_used").default(0),
  boothWidth: integer("booth_width_feet"),
  boothDepth: integer("booth_depth_feet"),
  spotPrice: integer("spot_price_cents").default(0),
  registrationCode: text("registration_code"),
  vendorRegistrationType: text("vendor_registration_type"),
  vendorRegistrationUrl: text("vendor_registration_url"),
  bannerUrl: text("banner_url"),
  category: text("category"),
  contactEmail: text("contact_email"),
  eventWebsiteUrl: text("event_website_url"),
  // Applicant-name visibility (Fix 17): false = applicant names stay
  // private to the organizer (default, including all existing listings);
  // true = names may appear publicly as social proof. Payment statuses
  // are never public regardless of this setting.
  showApplicantsPublic: boolean("show_applicants_public").default(false).notNull(),
  createdBy: varchar("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  canceledAt: timestamp("canceled_at"),
  status: text("status").default("published"),
  scrapedSource: text("scraped_source"),
});

// Ghost markets: events with status 'ghost' are invisible publicly (excluded
// from the board/map/sitemap, detail 404s for non-viewers) but fully
// functional for admins, the owner, and users listed here. Created via the
// standalone SQL file lib/db/0002-ghost-event-access.sql (run once in the
// Supabase SQL editor after merge); the API server is the only accessor.
export const ghostEventAccess = pgTable("ghost_event_access", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id),
  grantedBy: varchar("granted_by").notNull().references(() => users.id),
  grantedAt: timestamp("granted_at").defaultNow(),
}, (t) => [unique("ghost_event_access_event_user_unique").on(t.eventId, t.userId)]);

export const eventDates = pgTable("event_dates", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id),
  date: timestamp("date").notNull(),
  endTime: timestamp("end_time"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const eventAttendance = pgTable("event_attendance", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id),
  userId: varchar("user_id").notNull().references(() => users.id),
  status: text("status").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [unique("event_attendance_event_user_unique").on(t.eventId, t.userId)]);

export const vendorPosts = pgTable("vendor_posts", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  itemsDescription: text("items_description").notNull(),
  imageUrl: text("image_url"),
  imageUrls: text("image_urls").array().default([]),
  isVendorPro: boolean("is_vendor_pro").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  senderId: varchar("sender_id").notNull().references(() => users.id),
  content: text("content").notNull(),
  areaCode: text("area_code"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const adminSettings = pgTable("admin_settings", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id),
  fromUserId: varchar("from_user_id").references(() => users.id),
  type: text("type").notNull().default("event"),
  title: text("title").notNull(),
  message: text("message").notNull(),
  eventId: integer("event_id").references(() => events.id),
  read: boolean("read").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const eventMaps = pgTable("event_maps", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().unique().references(() => events.id),
  mapData: jsonb("map_data").notNull().default("{}"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const vendorRegistrations = pgTable("vendor_registrations", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  spotId: text("spot_id"),
  spotName: text("spot_name"),
  amountCents: integer("amount_cents").default(0),
  feeCents: integer("fee_cents").default(0),
  isPro: boolean("is_pro").default(false),
  status: text("status").notNull().default("pending"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  manualFeePaid: boolean("manual_fee_paid").notNull().default(false),
  manualFeePaidAt: timestamp("manual_fee_paid_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const termsAcceptances = pgTable("terms_acceptances", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id),
  tier: text("tier").notNull(),
  acceptedAt: timestamp("accepted_at").defaultNow(),
});

export const profileViews = pgTable("profile_views", {
  id: serial("id").primaryKey(),
  profileUserId: varchar("profile_user_id").notNull().references(() => users.id),
  viewerUserId: varchar("viewer_user_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const vendorInventory = pgTable("vendor_inventory", {
  id: serial("id").primaryKey(),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  eventId: integer("event_id").references(() => events.id),
  eventTitle: text("event_title"),
  eventDate: timestamp("event_date"),
  itemName: text("item_name").notNull(),
  quantityBrought: integer("quantity_brought").notNull().default(0),
  quantitySold: integer("quantity_sold").notNull().default(0),
  priceCents: integer("price_cents").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const roadmapItems = pgTable("roadmap_items", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  expectedDate: text("expected_date"),
  tiersAffected: text("tiers_affected").array().default([]),
  status: text("status").notNull().default("planned"),
  createdBy: varchar("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const vendorCatalog = pgTable("vendor_catalog", {
  id: serial("id").primaryKey(),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  itemName: text("item_name").notNull(),
  quantity: integer("quantity").notNull().default(0),
  priceCents: integer("price_cents").notNull().default(0),
  costCents: integer("cost_cents").notNull().default(0),
  imageUrl: text("image_url"),
  images: text("images").array().default([]),
  variations: text("variations").array().default([]),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const vendorCatalogAssignments = pgTable("vendor_catalog_assignments", {
  id: serial("id").primaryKey(),
  catalogItemId: integer("catalog_item_id").notNull().references(() => vendorCatalog.id, { onDelete: "cascade" }),
  eventId: integer("event_id").notNull().references(() => events.id),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  quantityAssigned: integer("quantity_assigned").notNull().default(0),
  afterMarketReport: boolean("after_market_report").default(false),
  reportGenerated: boolean("report_generated").default(false),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [unique("vendor_catalog_assignment_unique").on(t.catalogItemId, t.eventId)]);

export const vendorInventorySales = pgTable("vendor_inventory_sales", {
  id: serial("id").primaryKey(),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  catalogItemId: integer("catalog_item_id").notNull().references(() => vendorCatalog.id, { onDelete: "cascade" }),
  eventId: integer("event_id").notNull().references(() => events.id),
  quantitySold: integer("quantity_sold").notNull().default(0),
  soldAt: timestamp("sold_at").defaultNow(),
});

export const eventVendorEntries = pgTable("event_vendor_entries", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id),
  addedBy: varchar("added_by").notNull().references(() => users.id),
  name: text("name").notNull(),
  description: text("description"),
  email: text("email"),
  verificationCode: text("verification_code"),
  matchedUserId: varchar("matched_user_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const vendorItemCogs = pgTable("vendor_item_cogs", {
  id: serial("id").primaryKey(),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  catalogItemId: integer("catalog_item_id").notNull().references(() => vendorCatalog.id, { onDelete: "cascade" }),
  category: text("category").notNull(), // Material | Packaging | Marketing | Production
  amountCents: integer("amount_cents").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [unique("vendor_item_cogs_unique").on(t.vendorId, t.catalogItemId, t.category)]);

export const vendorEventOverhead = pgTable("vendor_event_overhead", {
  id: serial("id").primaryKey(),
  vendorId: varchar("vendor_id").notNull().references(() => users.id),
  eventId: integer("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  boothRentalCents: integer("booth_rental_cents").notNull().default(0),
  travelCents: integer("travel_cents").notNull().default(0),
  lodgingCents: integer("lodging_cents").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [unique("vendor_event_overhead_unique").on(t.vendorId, t.eventId)]);

export const directMessages = pgTable("direct_messages", {
  id: serial("id").primaryKey(),
  senderId: varchar("sender_id").notNull().references(() => users.id),
  recipientId: varchar("recipient_id").notNull().references(() => users.id),
  content: text("content").notNull(),
  read: boolean("read").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const promoCodes = pgTable("promo_codes", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  type: text("type").notNull(), // "discount" | "temp_admin" | "referral"
  discountPercent: integer("discount_percent"), // 1-100, only for discount type
  discountDurationMonths: integer("discount_duration_months"), // null = forever, else months Stripe coupon lasts per subscriber
  applicableTier: text("applicable_tier"), // "event_owner_pro" | "vendor_pro" | null = all tiers
  expiresAt: timestamp("expires_at"),
  maxUses: integer("max_uses"), // null = unlimited
  usesCount: integer("uses_count").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdBy: varchar("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const promoCodeUses = pgTable("promo_code_uses", {
  id: serial("id").primaryKey(),
  promoCodeId: integer("promo_code_id").notNull().references(() => promoCodes.id),
  userId: varchar("user_id").notNull().references(() => users.id),
  tier: text("tier"),
  usedAt: timestamp("used_at").defaultNow().notNull(),
});

// One row per referral reward granted. stripeSubscriptionId is unique so a
// referred subscription can only ever earn its referrer one free month, even
// if Stripe redelivers the invoice.paid webhook.
export const referralRewards = pgTable("referral_rewards", {
  id: serial("id").primaryKey(),
  referralCodeId: integer("referral_code_id").notNull().references(() => promoCodes.id),
  referrerUserId: varchar("referrer_user_id").notNull().references(() => users.id),
  referredUserId: varchar("referred_user_id").notNull().references(() => users.id),
  stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
  amountCents: integer("amount_cents").notNull(),
  grantedAt: timestamp("granted_at").defaultNow().notNull(),
});

// ---- Schemas ----
export const insertUserProfileSchema = createInsertSchema(userProfiles).omit({ id: true, userId: true, createdAt: true, updatedAt: true });
export const insertEventSchema = createInsertSchema(events).omit({ id: true, createdBy: true, createdAt: true, vendorSpacesUsed: true });
export const insertEventDateSchema = createInsertSchema(eventDates).omit({ id: true, createdAt: true });
export const insertEventAttendanceSchema = createInsertSchema(eventAttendance).omit({ id: true, userId: true, createdAt: true });
export const insertVendorPostSchema = createInsertSchema(vendorPosts).omit({ id: true, vendorId: true, createdAt: true });
export const insertMessageSchema = createInsertSchema(messages).omit({ id: true, senderId: true, createdAt: true });
export const insertNotificationSchema = createInsertSchema(notifications).omit({ id: true, createdAt: true });
export const insertVendorRegistrationSchema = createInsertSchema(vendorRegistrations).omit({ id: true, createdAt: true });
export const insertVendorInventorySchema = createInsertSchema(vendorInventory).omit({ id: true, vendorId: true, createdAt: true, updatedAt: true });
export const insertRoadmapItemSchema = createInsertSchema(roadmapItems).omit({ id: true, createdBy: true, createdAt: true, updatedAt: true });
export const insertVendorCatalogSchema = createInsertSchema(vendorCatalog).omit({ id: true, vendorId: true, createdAt: true, updatedAt: true });
export const insertVendorCatalogAssignmentSchema = createInsertSchema(vendorCatalogAssignments).omit({ id: true, vendorId: true, createdAt: true });
export const insertVendorInventorySalesSchema = createInsertSchema(vendorInventorySales).omit({ id: true, soldAt: true });
export type VendorInventorySale = typeof vendorInventorySales.$inferSelect;
export type InsertVendorInventorySale = z.infer<typeof insertVendorInventorySalesSchema>;
export const insertEventVendorEntrySchema = createInsertSchema(eventVendorEntries).omit({ id: true, addedBy: true, createdAt: true });
export const insertPromoCodeSchema = createInsertSchema(promoCodes).omit({ id: true, createdBy: true, usesCount: true, createdAt: true });
export type PromoCode = typeof promoCodes.$inferSelect;

export const insertVendorItemCogsSchema = createInsertSchema(vendorItemCogs).omit({ id: true, vendorId: true, createdAt: true, updatedAt: true });
export const insertVendorEventOverheadSchema = createInsertSchema(vendorEventOverhead).omit({ id: true, vendorId: true, createdAt: true, updatedAt: true });
export type VendorItemCogs = typeof vendorItemCogs.$inferSelect;
export type InsertVendorItemCogs = z.infer<typeof insertVendorItemCogsSchema>;
export type VendorEventOverhead = typeof vendorEventOverhead.$inferSelect;
export type InsertVendorEventOverhead = z.infer<typeof insertVendorEventOverheadSchema>;
export type InsertPromoCode = z.infer<typeof insertPromoCodeSchema>;
export type PromoCodeUse = typeof promoCodeUses.$inferSelect;

// ---- Types ----
export type UserProfile = typeof userProfiles.$inferSelect;
export type InsertUserProfile = z.infer<typeof insertUserProfileSchema>;

export type Event = typeof events.$inferSelect;
export type InsertEvent = z.infer<typeof insertEventSchema>;
export type CreateEventRequest = InsertEvent;

export type EventDate = typeof eventDates.$inferSelect;
export type EventAttendance = typeof eventAttendance.$inferSelect;

export type VendorPost = typeof vendorPosts.$inferSelect;
export type InsertVendorPost = z.infer<typeof insertVendorPostSchema>;
export type CreateVendorPostRequest = InsertVendorPost;

export type Message = typeof messages.$inferSelect;
export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type CreateMessageRequest = InsertMessage;

export type AdminSetting = typeof adminSettings.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type EventMap = typeof eventMaps.$inferSelect;
export type VendorRegistration = typeof vendorRegistrations.$inferSelect;
export type TermsAcceptance = typeof termsAcceptances.$inferSelect;
export type ProfileView = typeof profileViews.$inferSelect;
export type VendorInventoryItem = typeof vendorInventory.$inferSelect;
export type InsertVendorInventory = z.infer<typeof insertVendorInventorySchema>;
export type RoadmapItem = typeof roadmapItems.$inferSelect;
export type InsertRoadmapItem = z.infer<typeof insertRoadmapItemSchema>;
export type VendorCatalogItem = typeof vendorCatalog.$inferSelect;
export type InsertVendorCatalog = z.infer<typeof insertVendorCatalogSchema>;
export type VendorCatalogAssignment = typeof vendorCatalogAssignments.$inferSelect;
export type InsertVendorCatalogAssignment = z.infer<typeof insertVendorCatalogAssignmentSchema>;
export type EventVendorEntry = typeof eventVendorEntries.$inferSelect;
export type InsertEventVendorEntry = z.infer<typeof insertEventVendorEntrySchema>;

// ---- API Contract Types ----
export type EventResponse = Event & {
  creatorName?: string | null;
  creatorTier?: string | null;
  extraDates?: EventDate[];
  attendingCount?: number;
  interestedCount?: number;
  vendorAttendees?: VendorPostResponse[];
  userStatus?: string | null;
  isFeatured?: boolean;
  pinColor?: "admin" | "pro" | "default";
};
export const anonymousEventClicks = pgTable("anonymous_event_clicks", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").references(() => events.id, { onDelete: "set null" }),
  sessionId: text("session_id").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// One row per user per calendar day they opened a page. Powers the admin
// "Returning Users" tracker: a user counts as returning once they have rows
// on at least 2 distinct days. Rows are only written for non-admin users
// (the API route skips admins); admin rows, if any ever appear, are excluded
// by the stats query's join on user_profiles.
export const userPageOpens = pgTable("user_page_opens", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id),
  day: date("day").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [unique("user_page_opens_user_day_unique").on(t.userId, t.day)]);

// One row per accepted PWA "Install App" prompt. Powers the admin
// "App Downloads" tracker. iPhone installs via Share -> Add to Home Screen
// fire no prompt the site can observe, so they cannot be counted here.
export const appInstalls = pgTable("app_installs", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const documents = pgTable("documents", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  fileUrl: text("file_url").notNull(),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull().default(0),
  fileType: text("file_type").notNull(),
  category: text("category"),
  uploadedBy: varchar("uploaded_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const eventDocuments = pgTable("event_documents", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull().default(0),
  fileType: text("file_type").notNull(),
  storagePath: text("storage_path").notNull(),
  visibility: text("visibility").notNull().default("public"),
  uploadedBy: varchar("uploaded_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertDirectMessageSchema = createInsertSchema(directMessages).omit({ id: true, senderId: true, createdAt: true });
export type DirectMessage = typeof directMessages.$inferSelect;
export type InsertDirectMessage = z.infer<typeof insertDirectMessageSchema>;

export const insertDocumentSchema = createInsertSchema(documents).omit({ id: true, createdAt: true });
export type InsertDocument = z.infer<typeof insertDocumentSchema>;
export type Document = typeof documents.$inferSelect;

export const insertEventDocumentSchema = createInsertSchema(eventDocuments).omit({ id: true, createdAt: true });
export type InsertEventDocument = typeof eventDocuments.$inferInsert;
export type EventDocument = typeof eventDocuments.$inferSelect;

// Ownership-claim requests: a signed-in non-owner asks to own a listing.
// An admin reviews each request in Admin → Events and approves (which
// transfers ownership through the existing transfer flow) or rejects.
// Approval is a deliberate admin action — a claim request can never move
// ownership on its own, so a stranger can't take over a listing by
// clicking the button.
export const eventClaimRequests = pgTable("event_claim_requests", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id),
  message: text("message"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow(),
  decidedAt: timestamp("decided_at"),
});

export const insertEventClaimRequestSchema = createInsertSchema(eventClaimRequests).omit({ id: true, createdAt: true, decidedAt: true });
export type InsertEventClaimRequest = z.infer<typeof insertEventClaimRequestSchema>;
export type EventClaimRequest = typeof eventClaimRequests.$inferSelect;

export const userFiles = pgTable("user_files", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id),
  title: text("title").notNull(),
  fileUrl: text("file_url").notNull(),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull().default(0),
  fileType: text("file_type").notNull(),
  storagePath: text("storage_path").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertUserFileSchema = createInsertSchema(userFiles).omit({ id: true, createdAt: true });
export type InsertUserFile = z.infer<typeof insertUserFileSchema>;
export type UserFile = typeof userFiles.$inferSelect;

// Business expenses: what a vendor spends to run the business — materials,
// filament and packaging that go into products (cost of goods sold) as well
// as booth fees, mileage, advertising, supplies and other operating costs.
// The annual report in My File Folder itemizes every expense and adds the
// COGS ones to cost of goods sold.
export const businessExpenses = pgTable("business_expenses", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id),
  category: text("category").notNull(),
  description: text("description").notNull(),
  amountCents: integer("amount_cents").notNull(),
  isCogs: boolean("is_cogs").notNull().default(false),
  expenseDate: timestamp("expense_date").notNull(),
  eventId: integer("event_id").references(() => events.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBusinessExpenseSchema = createInsertSchema(businessExpenses).omit({ id: true, createdAt: true });
export type InsertBusinessExpense = z.infer<typeof insertBusinessExpenseSchema>;
export type BusinessExpense = typeof businessExpenses.$inferSelect;

export type VendorPostResponse = VendorPost & { vendorName?: string | null; vendorAvatar?: string | null };
export type MessageResponse = Message & { senderName?: string | null; senderAvatar?: string | null };
export type UserProfileResponse = UserProfile & { user?: any };

export * from "./auth";
