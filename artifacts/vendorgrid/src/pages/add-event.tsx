import { useState } from "react";
import { useCreateEvent } from "@/hooks/use-events";
import { useProfile } from "@/hooks/use-profile";
import { useAuth } from "@/hooks/use-auth";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Link, useLocation } from "wouter";
import { CalendarDays, Store, MapPin, Plus, X, Users, Hash, Globe, LayoutGrid, Crown, DollarSign, Key, ClipboardList, Mail, Bell, Image as ImageIcon, Phone, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ImageUpload } from "@/components/image-upload";
import { PendingEventDocumentEditor, uploadEventDocument, type PendingEventDocument } from "@/components/event-document-editor";
import { useToast } from "@/hooks/use-toast";
import { ORGANIZER_EVENT_PATH, organizerAuthPath, organizerTrialPath } from "@/lib/organizer-flow";
import { fromLocalInputValue } from "@/lib/datetime";

const formSchema = z.object({
  title: z.string().min(3, "Title must be at least 3 characters"),
  description: z.string().min(10, "Provide a better description"),
  location: z.string().min(3, "Location is required"),
  areaCode: z.string().optional(),
  date: z.string().refine((val) => !isNaN(Date.parse(val)), "Invalid date"),
  endTime: z.string().optional(),
  vendorSpaces: z.coerce.number().min(0).default(0),
  boothWidth: z.coerce.number().int().positive("Enter a valid width"),
  boothDepth: z.coerce.number().int().positive("Enter a valid depth"),
  spotPrice: z.coerce.number().min(0).default(0),
  contactEmail: z.string().email("Please enter a valid email address").optional().or(z.literal("")),
  eventWebsiteUrl: z.string().optional(),
  category: z.string().optional(),
  registrationCode: z.string().optional(),
  vendorRegistrationType: z.enum(["vendorgrid", "external", "form", "email", "phone"]).optional(),
  vendorRegistrationUrl: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.vendorRegistrationType === "external" && !data.vendorRegistrationUrl?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter your market website URL", path: ["vendorRegistrationUrl"] });
  }
  if (data.vendorRegistrationType === "form" && !data.vendorRegistrationUrl?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter the application form URL", path: ["vendorRegistrationUrl"] });
  }
  if (data.vendorRegistrationType === "email" && !data.vendorRegistrationUrl?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter the email address vendors should contact", path: ["vendorRegistrationUrl"] });
  }
  if (data.vendorRegistrationType === "email" && data.vendorRegistrationUrl?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.vendorRegistrationUrl.trim())) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter a valid email address", path: ["vendorRegistrationUrl"] });
  }
  if (data.vendorRegistrationType === "phone" && !data.vendorRegistrationUrl?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter a phone number vendors can call or text", path: ["vendorRegistrationUrl"] });
  }
  if (data.vendorRegistrationType === "phone" && data.vendorRegistrationUrl?.trim() && !/^[\d\s\-\+\(\)\.ext]+$/i.test(data.vendorRegistrationUrl.trim())) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please enter a valid phone number", path: ["vendorRegistrationUrl"] });
  }
});

type FormValues = z.infer<typeof formSchema>;

export default function AddEvent() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const { data: profileData, isLoading: profileLoading } = useProfile();
  const profile = profileData?.profile;
  const { mutateAsync: createEvent, isPending } = useCreateEvent();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [extraDates, setExtraDates] = useState<{ date: string; endTime: string }[]>([]);
  const [newDate, setNewDate] = useState("");
  const [newEndTime, setNewEndTime] = useState("");
  const [bannerUrl, setBannerUrl] = useState("");
  const [notifyMessage, setNotifyMessage] = useState("");
  const [eventDocuments, setEventDocuments] = useState<PendingEventDocument[]>([]);

  const isEventOwnerPro = profile?.isAdmin === true || ((profile?.subscriptionTier === "vendor_pro" || profile?.subscriptionTier === "event_owner_pro") && profile?.subscriptionStatus === "active");

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: "",
      description: "",
      location: "",
      areaCode: profile?.areaCode || "",
      date: "",
      endTime: "",
      vendorSpaces: 0,
      boothWidth: 10,
      boothDepth: 10,
      spotPrice: 0,
      contactEmail: "",
      eventWebsiteUrl: "",
      category: "",
      registrationCode: "",
      vendorRegistrationType: undefined,
      vendorRegistrationUrl: "",
    },
  });

  const registrationType = form.watch("vendorRegistrationType");

  const onSubmit = async (data: FormValues) => {
    let event: any;
    try {
      // A fully-filled pending Additional Dates row counts even if "Add Date"
      // was never clicked: the row lives in local state (newDate/newEndTime),
      // not in extraDates, so it would otherwise be silently dropped on
      // publish. An empty pending row is ignored; a partially-filled one
      // still blocks submit via the datetime-local input's native validation
      // before this handler runs. Time conversion is unchanged: the pending
      // row goes through the same fromLocalInputValue mapping as committed
      // rows.
      const pendingExtraDate = newDate ? [{ date: newDate, endTime: newEndTime }] : [];
      const allExtraDates = [...extraDates, ...pendingExtraDate];
      event = await createEvent({
        ...data,
        date: new Date(data.date),
        endTime: data.endTime ? fromLocalInputValue(data.endTime) : undefined,
        spotPrice: Math.round((data.spotPrice || 0) * 100),
        bannerUrl: bannerUrl || undefined,
        // Convert additional dates to ISO in the browser (local parse), the
        // same as the main date: sending raw wall-clock strings lets the
        // server parse them as UTC and shifts the listing by the offset.
        extraDates: allExtraDates.map((d) => ({
          date: fromLocalInputValue(d.date),
          endTime: d.endTime ? fromLocalInputValue(d.endTime) : "",
        })),
        notifyMessage: notifyMessage.trim() || undefined,
      });
    } catch {
      return;
    }
    try {
      await Promise.all(eventDocuments.map((document) => uploadEventDocument(event.id, document)));
      setLocation(`/events/${event.id}`);
    } catch (error: any) {
      toast({
        title: "Event created, but documents need attention",
        description: error.message || "One or more documents could not be uploaded. Add them from Edit Event.",
        variant: "destructive",
      });
      setLocation(`/events/${event.id}`);
    }
  };

  // Add Date is gated on a valid MAIN start date/time (package item 3):
  // with an empty pending row it adds a copy of the main date.
  const mainDateValue = form.watch("date");
  const mainDateValid = !!mainDateValue && !isNaN(Date.parse(mainDateValue));

  const addExtraDate = () => {
    if (newDate) {
      setExtraDates([...extraDates, { date: newDate, endTime: newEndTime }]);
      setNewDate("");
      setNewEndTime("");
    } else if (mainDateValid) {
      setExtraDates([...extraDates, { date: mainDateValue, endTime: "" }]);
    }
  };

  // Never flash a login or Pro gate while auth/subscription state is still
  // resolving — show a neutral skeleton until both settle, then decide.
  if (authLoading || profileLoading) {
    return (
      <div className="max-w-md mx-auto mt-20 text-center bg-card p-12 rounded-3xl border border-border shadow-lg">
        <Loader2 className="w-12 h-12 text-primary mx-auto mb-6 animate-spin" />
        <p className="text-muted-foreground">Checking your account...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto mt-20 text-center bg-card p-12 rounded-3xl border border-border shadow-lg">
        <Store className="w-16 h-16 text-primary mx-auto mb-6" />
        <h2 className="text-3xl font-display font-bold mb-4">Post your event on VendorGrid</h2>
        <p className="text-muted-foreground mb-6">Create an account or sign in to begin your event listing. We'll bring you back to your organizer setup.</p>
        <Button asChild size="lg" className="rounded-xl px-8 h-14 w-full"><Link href={organizerAuthPath(ORGANIZER_EVENT_PATH)}>Create an account</Link></Button>
        <Link href={organizerAuthPath(ORGANIZER_EVENT_PATH, "login")} className="block mt-4 text-primary font-medium">Already have an account? Sign in</Link>
        <Link href="/organizers" className="block mt-4 text-muted-foreground text-sm underline">See what organizers get</Link>
      </div>
    );
  }

  if (!isEventOwnerPro) {
    return (
      <div className="max-w-md mx-auto mt-20 text-center bg-card p-12 rounded-3xl border border-border shadow-lg">
        <Crown className="w-16 h-16 text-amber-500 mx-auto mb-6" />
        <h2 className="text-3xl font-display font-bold mb-3">VendorGrid Pro Required</h2>
        <p className="text-muted-foreground mb-8">Hosting market events requires a VendorGrid Pro subscription. Upgrade to start listing your events on VendorGrid.</p>
        <Button asChild size="lg" className="rounded-xl px-8 h-14 w-full bg-gradient-to-r from-amber-500 to-primary" data-testid="button-upgrade-to-host">
          <Link href={organizerTrialPath()}>Start 14-day free trial</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-10">
        <h1 className="text-4xl font-display font-bold text-foreground mb-3">Host a Market</h1>
        <p className="text-lg text-muted-foreground">Add a new pop-up, craft fair, or farmers market to the community board.</p>
      </div>

      <div className="bg-card rounded-3xl p-8 shadow-xl border border-border/50 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-primary/5 rounded-full blur-3xl -mr-32 -mt-32 pointer-events-none" />
        
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-8 relative z-10">
            <FormField control={form.control} name="title" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold">Event Name</FormLabel>
                <FormControl><Input data-testid="input-event-title" placeholder="e.g. Downtown Summer Maker's Market" className="h-14 rounded-xl text-base" {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <FormField control={form.control} name="date" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2"><CalendarDays className="w-4 h-4 text-primary" />Start Date & Time</FormLabel>
                  <FormControl><Input data-testid="input-event-date" type="datetime-local" className="h-14 rounded-xl text-base" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />

              <div>
                <label htmlFor="event-end-time" className="text-base font-semibold flex items-center gap-2 mb-2"><CalendarDays className="w-4 h-4 text-muted-foreground" />End Time <span className="text-muted-foreground font-normal text-sm">(Optional)</span></label>
                <Input
                  id="event-end-time"
                  data-testid="input-event-end-time"
                  type="datetime-local"
                  value={(form.watch as any)("endTime") || ""}
                  onChange={e => (form.setValue as any)("endTime", e.target.value)}
                  className="h-14 rounded-xl text-base"
                />
              </div>
            </div>

            <FormField control={form.control} name="location" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold flex items-center gap-2"><MapPin className="w-4 h-4 text-primary" />Location</FormLabel>
                <FormControl><Input data-testid="input-event-location" placeholder="e.g. City Central Park" className="h-14 rounded-xl text-base" {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <FormField control={form.control} name="areaCode" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2"><Hash className="w-4 h-4 text-primary" />Area Code / ZIP</FormLabel>
                  <FormControl><Input data-testid="input-event-area-code" placeholder="e.g. 90210" className="h-14 rounded-xl text-base" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />

              <FormField control={form.control} name="vendorSpaces" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2"><Users className="w-4 h-4 text-primary" />Vendor Spaces Available</FormLabel>
                  <FormControl><Input data-testid="input-vendor-spaces" type="number" min="0" placeholder="e.g. 25" className="h-14 rounded-xl text-base" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            {/* Contact Email — available to all event owners */}
            <FormField control={form.control} name="contactEmail" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold flex items-center gap-2">
                  <Mail className="w-4 h-4 text-primary" />Contact Email <span className="text-muted-foreground font-normal">(Optional)</span>
                </FormLabel>
                <FormControl>
                  <Input
                    data-testid="input-contact-email"
                    type="email"
                    placeholder="yourname@email.com"
                    className="h-14 rounded-xl text-base"
                    {...field}
                  />
                </FormControl>
                <p className="text-xs text-muted-foreground">Shown on your event card so anyone can email you directly with questions.</p>
                <FormMessage />
              </FormItem>
            )} />

            {/* Event Website — available to all event owners */}
            <FormField control={form.control} name="eventWebsiteUrl" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold flex items-center gap-2">
                  <Globe className="w-4 h-4 text-primary" />Event Website <span className="text-muted-foreground font-normal">(Optional)</span>
                </FormLabel>
                <FormControl>
                  <Input
                    data-testid="input-event-website-url"
                    type="url"
                    placeholder="https://yourevent.com"
                    className="h-14 rounded-xl text-base"
                    {...field}
                  />
                </FormControl>
                <p className="text-xs text-muted-foreground">The main link shown on your event card for visitors to learn more about your event.</p>
                <FormMessage />
              </FormItem>
            )} />

            {/* Category — optional, powers the board's category filter */}
            <FormField control={form.control} name="category" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold">Category <span className="text-muted-foreground font-normal">(Optional)</span></FormLabel>
                <FormControl>
                  <select
                    data-testid="input-event-category"
                    className="flex h-14 w-full rounded-xl border border-input bg-background px-3 text-base"
                    value={field.value ?? ""}
                    onChange={(e) => field.onChange(e.target.value || undefined)}
                  >
                    <option value="">Choose a category (optional)</option>
                    <option value="Farmers Market">Farmers Market</option>
                    <option value="Craft Fair">Craft Fair</option>
                    <option value="Festival">Festival</option>
                    <option value="Pop-up">Pop-up</option>
                    <option value="Flea Market">Flea Market</option>
                  </select>
                </FormControl>
                <p className="text-xs text-muted-foreground">Helps vendors find your event with the board's category filter.</p>
                <FormMessage />
              </FormItem>
            )} />

            {/* Vendor Registration Method — Event Owner Pro only */}
            {isEventOwnerPro && (
              <FormField control={form.control} name="vendorRegistrationType" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    <Users className="w-4 h-4 text-primary" />
                    How should vendors register?
                  </FormLabel>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
                    <button
                      type="button"
                      data-testid="option-register-vendorgrid"
                      onClick={() => { field.onChange("vendorgrid"); form.setValue("vendorRegistrationUrl", ""); }}
                      className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${field.value === "vendorgrid" ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 bg-background"}`}
                    >
                      <div className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${field.value === "vendorgrid" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <LayoutGrid className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-sm text-foreground">Register through VendorGrid</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Vendors sign up directly on this platform</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="option-register-external"
                      onClick={() => field.onChange("external")}
                      className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${field.value === "external" ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 bg-background"}`}
                    >
                      <div className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${field.value === "external" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <Globe className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-sm text-foreground">Link to market website</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Send vendors to your own registration page</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="option-register-form"
                      onClick={() => field.onChange("form")}
                      className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${field.value === "form" ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 bg-background"}`}
                    >
                      <div className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${field.value === "form" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <ClipboardList className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-sm text-foreground">Application form + approval</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Vendors apply via your form and await your approval</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="option-register-email"
                      onClick={() => { field.onChange("email"); form.setValue("vendorRegistrationUrl", ""); }}
                      className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${field.value === "email" ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 bg-background"}`}
                    >
                      <div className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${field.value === "email" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <Mail className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-sm text-foreground">Register via email</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Vendors email you directly to apply for a space</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="option-register-phone"
                      onClick={() => { field.onChange("phone"); form.setValue("vendorRegistrationUrl", ""); }}
                      className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${field.value === "phone" ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 bg-background"}`}
                    >
                      <div className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${field.value === "phone" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <Phone className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-sm text-foreground">Register via phone</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Vendors call or text you to claim a spot</p>
                      </div>
                    </button>
                  </div>
                  <FormMessage />
                </FormItem>
              )} />
            )}

            <div className="rounded-2xl border border-border bg-muted/20 p-5 space-y-4">
              <div>
                <p className="text-base font-semibold flex items-center gap-2">
                  <LayoutGrid className="w-4 h-4 text-primary" />Booth Size &amp; Price
                </p>
                <p className="text-xs text-muted-foreground mt-1">Set the standard booth footprint and price vendors can expect.</p>
              </div>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 items-end">
                <FormField control={form.control} name="boothWidth" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Width (ft)</FormLabel>
                    <FormControl><Input data-testid="input-booth-width" type="number" min="1" step="1" className="h-12 rounded-xl" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <span className="pb-3 text-lg font-semibold text-muted-foreground">×</span>
                <FormField control={form.control} name="boothDepth" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Depth (ft)</FormLabel>
                    <FormControl><Input data-testid="input-booth-depth" type="number" min="1" step="1" className="h-12 rounded-xl" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <FormField control={form.control} name="spotPrice" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    <DollarSign className="w-4 h-4 text-primary" />Price per Booth
                  </FormLabel>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground font-medium">$</span>
                    <FormControl>
                      <Input
                        data-testid="input-spot-price"
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        className="h-14 rounded-xl text-base pl-8"
                        {...field}
                      />
                    </FormControl>
                  </div>
                  <p className="text-xs text-muted-foreground">Set to 0 for a free booth. VendorGrid collects this amount only for VendorGrid registrations.</p>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            {/* Registration Code — only if "vendorgrid" chosen */}
            {isEventOwnerPro && registrationType === "vendorgrid" && (
              <FormField control={form.control} name="registrationCode" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    <Key className="w-4 h-4 text-primary" />Offline Registration Code <span className="text-muted-foreground font-normal">(Optional)</span>
                  </FormLabel>
                  <FormControl>
                    <Input
                      data-testid="input-registration-code"
                      placeholder="e.g. MARKET2026"
                      className="h-14 rounded-xl text-base uppercase"
                      {...field}
                      onChange={e => field.onChange(e.target.value.toUpperCase())}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Share this code with vendors who paid outside VendorGrid so they can register for free.</p>
                  <FormMessage />
                </FormItem>
              )} />
            )}

            {/* Registration URL — shown for "external" or "form" */}
            {isEventOwnerPro && registrationType === "email" && (
              <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    <Mail className="w-4 h-4 text-primary" />Contact Email for Applications
                  </FormLabel>
                  <FormControl>
                    <Input
                      data-testid="input-registration-email"
                      type="email"
                      placeholder="you@yourmarket.com"
                      className="h-14 rounded-xl text-base"
                      {...field}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Vendors will be shown this email to contact you directly. It will be displayed as a copy-to-clipboard prompt.</p>
                  <FormMessage />
                </FormItem>
              )} />
            )}

            {isEventOwnerPro && registrationType === "phone" && (
              <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    <Phone className="w-4 h-4 text-primary" />Contact Phone Number
                  </FormLabel>
                  <FormControl>
                    <Input
                      data-testid="input-registration-phone"
                      type="tel"
                      placeholder="(555) 867-5309"
                      className="h-14 rounded-xl text-base"
                      {...field}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Vendors will be shown this number to call or text you directly to claim a spot.</p>
                  <FormMessage />
                </FormItem>
              )} />
            )}

            {isEventOwnerPro && (registrationType === "external" || registrationType === "form") && (
              <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold flex items-center gap-2">
                    {registrationType === "form" ? <ClipboardList className="w-4 h-4 text-primary" /> : <Globe className="w-4 h-4 text-primary" />}
                    {registrationType === "form" ? "Application Form URL" : "Market Website / Registration URL"}
                  </FormLabel>
                  <FormControl>
                    <Input
                      data-testid="input-registration-url"
                      placeholder={registrationType === "form" ? "https://forms.google.com/..." : "https://yourmarket.com/register"}
                      className="h-14 rounded-xl text-base"
                      {...field}
                    />
                  </FormControl>
                  {registrationType === "form" && (
                    <p className="text-xs text-muted-foreground">Vendors will be linked to this form before submitting their application on VendorGrid.</p>
                  )}
                  <FormMessage />
                </FormItem>
              )} />
            )}

            {/* Extra Dates */}
            <div className="space-y-3">
              <label className="text-base font-semibold flex items-center gap-2"><CalendarDays className="w-4 h-4 text-primary" />Additional Dates (Optional)</label>
              <div className="flex flex-col gap-2 mb-2">
                {extraDates.map((d, i) => (
                  <div key={i} className="flex items-center gap-2 bg-muted/50 rounded-xl px-3 py-2">
                    <CalendarDays className="w-4 h-4 text-muted-foreground shrink-0" />
                    <span className="text-sm font-medium">{new Date(d.date).toLocaleString()}</span>
                    {d.endTime && (
                      <>
                        <span className="text-xs text-muted-foreground">→</span>
                        <span className="text-sm text-muted-foreground">{new Date(d.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      </>
                    )}
                    <button type="button" onClick={() => setExtraDates(extraDates.filter((_, j) => j !== i))} aria-label={`Remove additional date ${new Date(d.date).toLocaleDateString()}`} className="ml-auto text-muted-foreground hover:text-foreground">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="rounded-xl border border-border/60 bg-muted/30 p-4 space-y-3">
                <p className="text-xs text-muted-foreground font-medium">Add another day</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="extra-date" className="text-xs text-muted-foreground mb-1 block">Start Date &amp; Time</label>
                    <Input
                      id="extra-date"
                      data-testid="input-extra-date"
                      type="datetime-local"
                      value={newDate}
                      onChange={e => setNewDate(e.target.value)}
                      className="h-11 rounded-xl"
                    />
                  </div>
                  <div>
                    <label htmlFor="extra-end-time" className="text-xs text-muted-foreground mb-1 block">End Time <span className="opacity-60">(Optional)</span></label>
                    <Input
                      id="extra-end-time"
                      data-testid="input-extra-end-time"
                      type="datetime-local"
                      value={newEndTime}
                      onChange={e => setNewEndTime(e.target.value)}
                      className="h-11 rounded-xl"
                    />
                  </div>
                </div>
                <Button type="button" variant="outline" onClick={addExtraDate} disabled={!mainDateValid} aria-describedby={!mainDateValid ? "add-date-hint" : undefined} className="rounded-xl h-10 w-full sm:w-auto" data-testid="button-add-date">
                  <Plus className="w-4 h-4 mr-1" /> Add Date
                </Button>
                {!mainDateValid && <p id="add-date-hint" className="text-xs text-muted-foreground">Set the main Start Date &amp; Time above to enable Add Date.</p>}
                {mainDateValid && !newDate && <p className="text-xs text-muted-foreground">Add Date will add the main date as another day, or enter a different date above first.</p>}
              </div>
            </div>

            {/* Event Banner */}
            <div className="space-y-3">
              <label className="text-base font-semibold flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-primary" />Event Banner <span className="text-muted-foreground font-normal text-sm">(Optional)</span>
              </label>
              <p className="text-xs text-muted-foreground -mt-1">Upload a banner image for your event card. You can also change this later from the event page.</p>
              <ImageUpload
                value={bannerUrl}
                onChange={setBannerUrl}
                data-testid="input-event-banner"
              />
            </div>

            <PendingEventDocumentEditor documents={eventDocuments} onChange={setEventDocuments} />

            <FormField control={form.control} name="description" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base font-semibold">Details & Guidelines</FormLabel>
                <FormControl>
                  <Textarea data-testid="input-event-description" placeholder="Tell vendors what to expect, setup times, or parking instructions..." className="min-h-[160px] rounded-xl text-base resize-none" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )} />

            {/* Area notification announcement */}
            <div className="rounded-2xl border border-border bg-muted/40 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-primary" />
                <span className="text-base font-semibold">Notify Area Subscribers</span>
                <span className="text-xs text-muted-foreground font-normal ml-1">(Optional)</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Users in your event's area code who opted in for new event alerts will receive an in-app notification with this message. Leave blank to skip.
              </p>
              <div>
                <Textarea
                  data-testid="input-notify-message"
                  placeholder={`e.g. Exciting new market launching in ${form.watch("areaCode") || "your area"} — come discover amazing local vendors!`}
                  value={notifyMessage}
                  onChange={e => setNotifyMessage(e.target.value.slice(0, 160))}
                  className="rounded-xl text-sm resize-none"
                  rows={3}
                />
                <p className="text-xs text-muted-foreground text-right mt-1">{notifyMessage.length}/160</p>
              </div>
            </div>

            <Button type="submit" className="w-full h-14 text-lg font-semibold rounded-xl bg-gradient-to-r from-primary to-amber-500 shadow-lg" disabled={isPending} data-testid="button-publish-event">
              {isPending ? "Creating Event..." : "Publish Event"}
            </Button>
          </form>
        </Form>
      </div>
    </div>
  );
}
