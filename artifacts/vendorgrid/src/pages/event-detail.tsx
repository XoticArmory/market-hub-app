import { useParams, Link } from "wouter";
import { useEvent, useCancelEvent } from "@/hooks/use-events";
import { useVendorPosts, useCreateVendorPost, useDeleteVendorPost, useUpdateVendorPostImages } from "@/hooks/use-vendor-posts";
import { useSetAttendance, useRemoveAttendance } from "@/hooks/use-attendance";
import { useAuth } from "@/hooks/use-auth";
import { useProfile } from "@/hooks/use-profile";
import { useAdminPreview } from "@/contexts/admin-preview";
import { useEventRegistrations, useRegisterVendorSpace, useUnregisterVendorSpace, useDeclareVendingIntent } from "@/hooks/use-registrations";
import { useEventMap } from "@/hooks/use-event-map";
import { useClaimStatus, useSubmitClaim } from "@/hooks/use-event-claim";
import { format } from "date-fns";
import { MapPin, Calendar, Clock, Package, User, ArrowLeft, Loader2, Users, CheckCircle, Star, Hash, Map, DollarSign, ShieldCheck, Trash2, PlusCircle, Crown, X, ImageIcon, AlertTriangle, ExternalLink, Key, Copy, Camera, ClipboardList, ThumbsUp, ThumbsDown, Clock3, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Pencil, Mail, Store, Navigation, Phone, Globe, LayoutGrid } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { EventMapEditor } from "@/components/EventMapEditor";
import { EventBannerPlaceholder } from "@/components/event-banner-placeholder";
import { toLocalInputValue, fromLocalInputValue } from "@/lib/datetime";
import { ImageUpload } from "@/components/image-upload";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { api } from "@shared/routes";
import { SavedEventDocumentManager } from "@/components/event-document-editor";

function normalizeUrl(url: string) {
  if (!url) return url;
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/**
 * Hero subtitle: the date/time/venue/host facts already live in the info
 * chips below, so the hero shows a short description instead. Scan-style
 * listings open with a fact recap ("Title Date, Time Venue: … Hosted by …"):
 * when the first sentence carries a "Venue:" marker, that recap sentence is
 * dropped and the real description follows. Presentation only — the stored
 * description is untouched.
 */
function heroSubtitle(description: string | undefined): string | null {
  if (!description) return null;
  const text = description.trim();
  if (!text) return null;
  const firstBreak = text.search(/\.(\s|$)/);
  if (firstBreak > 0) {
    const first = text.slice(0, firstBreak);
    if (/venue:/i.test(first)) {
      const rest = text.slice(firstBreak + 1).trim();
      return rest || null;
    }
    return first;
  }
  return text;
}

const postSchema = z.object({
  itemsDescription: z.string().min(5, "Please tell us a bit more about what you're bringing."),
  imageUrl: z.string().url("Please enter a valid image URL").optional().or(z.literal("")),
});
type PostFormValues = z.infer<typeof postSchema>;

const editEventSchema = z.object({
  title: z.string().min(3, "Title must be at least 3 characters"),
  description: z.string().min(10, "Description must be at least 10 characters"),
  location: z.string().min(3, "Location required"),
  areaCode: z.string().optional(),
  date: z.string().min(1, "Date required"),
  endTime: z.string().optional(),
  vendorSpaces: z.coerce.number().min(0),
  boothWidth: z.coerce.number().int().positive().optional(),
  boothDepth: z.coerce.number().int().positive().optional(),
  spotPrice: z.coerce.number().min(0),
  vendorRegistrationType: z.string().optional(),
  vendorRegistrationUrl: z.string().optional(),
  registrationCode: z.string().optional(),
  contactEmail: z.string().email("Invalid email").optional().or(z.literal("")),
  eventWebsiteUrl: z.string().optional(),
  category: z.string().optional(),
  showApplicantsPublic: z.boolean().optional(),
});
type EditEventValues = z.infer<typeof editEventSchema>;

function EditEventDialog({ event, open, onOpenChange, onSubmit, isPending, onDocumentsChanged }: {
  event: any;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSubmit: (data: Record<string, any>) => void;
  isPending: boolean;
  onDocumentsChanged: () => void;
}) {
  const form = useForm<EditEventValues>({
    resolver: zodResolver(editEventSchema),
    values: {
      title: event?.title || "",
      description: event?.description || "",
      location: event?.location || "",
      areaCode: event?.areaCode || "",
      date: toLocalInputValue(event?.date),
      endTime: toLocalInputValue(event?.endTime),
      vendorSpaces: event?.vendorSpaces || 0,
      boothWidth: event?.boothWidth || 10,
      boothDepth: event?.boothDepth || 10,
      spotPrice: event?.spotPrice ? event.spotPrice / 100 : 0,
      vendorRegistrationType: event?.vendorRegistrationType || "",
      vendorRegistrationUrl: event?.vendorRegistrationUrl || "",
      registrationCode: event?.registrationCode || "",
      contactEmail: event?.contactEmail || "",
      eventWebsiteUrl: event?.eventWebsiteUrl || "",
      category: event?.category || "",
      showApplicantsPublic: event?.showApplicantsPublic === true,
    },
  });

  // Additional dates mirror the create form's block, kept as local
  // wall-clock strings for the datetime-local inputs. The dialog instance
  // persists across opens, so reset from the event whenever it opens.
  type EditExtraDate = { date: string; endTime: string };
  const toEditExtraDates = (dates: any[] | undefined): EditExtraDate[] =>
    (dates || []).map((d) => ({
      date: toLocalInputValue(d.date),
      endTime: toLocalInputValue(d.endTime),
    }));
  const [extraDates, setExtraDates] = useState<EditExtraDate[]>(() => toEditExtraDates(event?.extraDates));
  const [newExtraDate, setNewExtraDate] = useState("");
  const [newExtraEndTime, setNewExtraEndTime] = useState("");
  const [bannerUrl, setBannerUrl] = useState(event?.bannerUrl || "");
  // Add Date is gated on a valid MAIN start date/time (package item 3):
  // with an empty pending row it adds a copy of the main date.
  const mainDateValue = form.watch("date");
  const mainDateValid = !!mainDateValue && !isNaN(Date.parse(mainDateValue));
  useEffect(() => {
    if (open) {
      setExtraDates(toEditExtraDates(event?.extraDates));
      setNewExtraDate("");
      setNewExtraEndTime("");
      setBannerUrl(event?.bannerUrl || "");
    }
  }, [open, event?.id]);

  function handleSubmit(vals: EditEventValues) {
    onSubmit({
      title: vals.title,
      description: vals.description,
      location: vals.location,
      areaCode: vals.areaCode || null,
      date: fromLocalInputValue(vals.date),
      endTime: vals.endTime ? fromLocalInputValue(vals.endTime) : null,
      vendorSpaces: vals.vendorSpaces,
      boothWidth: vals.boothWidth,
      boothDepth: vals.boothDepth,
      spotPrice: Math.round((vals.spotPrice || 0) * 100),
      vendorRegistrationType: vals.vendorRegistrationType || null,
      vendorRegistrationUrl: vals.vendorRegistrationUrl || null,
      registrationCode: vals.registrationCode || null,
      contactEmail: vals.contactEmail || null,
      eventWebsiteUrl: vals.eventWebsiteUrl || null,
      category: vals.category || null,
      showApplicantsPublic: vals.showApplicantsPublic === true,
      bannerUrl,
      extraDates: extraDates.map((d) => ({
        date: fromLocalInputValue(d.date),
        endTime: d.endTime ? fromLocalInputValue(d.endTime) : "",
      })),
    });
  }

  return (
    <>
      <Button
        size="default"
        variant="outline"
        className="rounded-xl gap-2"
        onClick={() => onOpenChange(true)}
        data-testid="button-edit-event"
      >
        <Pencil className="w-4 h-4" />Edit Event
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-2xl rounded-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-display">Edit Event</DialogTitle>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4 mt-2">
              <FormField control={form.control} name="title" render={({ field }) => (
                <FormItem>
                  <FormLabel>Event Title</FormLabel>
                  <FormControl><Input {...field} data-testid="input-edit-title" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="description" render={({ field }) => (
                <FormItem>
                  <FormLabel>Description</FormLabel>
                  <FormControl><Textarea {...field} rows={4} data-testid="input-edit-description" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <div className="grid grid-cols-2 gap-4">
                <FormField control={form.control} name="location" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Location</FormLabel>
                    <FormControl><Input {...field} data-testid="input-edit-location" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="areaCode" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Area Code</FormLabel>
                    <FormControl><Input {...field} placeholder="e.g. NYC" data-testid="input-edit-areacode" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <FormField control={form.control} name="boothWidth" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Booth Width (ft)</FormLabel>
                    <FormControl><Input type="number" min={1} step={1} {...field} data-testid="input-edit-booth-width" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="boothDepth" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Booth Depth (ft)</FormLabel>
                    <FormControl><Input type="number" min={1} step={1} {...field} data-testid="input-edit-booth-depth" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <FormField control={form.control} name="date" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start Date &amp; Time</FormLabel>
                    <FormControl><Input type="datetime-local" {...field} data-testid="input-edit-date" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="endTime" render={({ field }) => (
                  <FormItem>
                    <FormLabel>End Time <span className="text-muted-foreground font-normal">(optional)</span></FormLabel>
                    <FormControl><Input type="datetime-local" {...field} data-testid="input-edit-endtime" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <FormField control={form.control} name="vendorSpaces" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Vendor Spaces</FormLabel>
                    <FormControl><Input type="number" min={0} {...field} data-testid="input-edit-spaces" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="spotPrice" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Spot Price ($)</FormLabel>
                    <FormControl><Input type="number" min={0} step="0.01" {...field} data-testid="input-edit-price" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <FormField control={form.control} name="vendorRegistrationType" render={({ field }) => (
                <FormItem>
                  <FormLabel>How should vendors register?</FormLabel>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
                    <button
                      type="button"
                      data-testid="option-edit-register-vendorgrid"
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
                      data-testid="option-edit-register-external"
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
                      data-testid="option-edit-register-form"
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
                      data-testid="option-edit-register-email"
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
                      data-testid="option-edit-register-phone"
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
              {form.watch("vendorRegistrationType") === "email" && (
                <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5 text-primary" />Contact Email for Applications</FormLabel>
                    <FormControl><Input {...field} type="email" placeholder="you@yourmarket.com" data-testid="input-edit-regurl" /></FormControl>
                    <p className="text-xs text-muted-foreground">Vendors will be shown this email to contact you directly.</p>
                    <FormMessage />
                  </FormItem>
                )} />
              )}
              {form.watch("vendorRegistrationType") === "phone" && (
                <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5 text-primary" />Contact Phone Number</FormLabel>
                    <FormControl><Input {...field} type="tel" placeholder="(555) 867-5309" data-testid="input-edit-regurl" /></FormControl>
                    <p className="text-xs text-muted-foreground">Vendors will be shown this number to call or text you directly.</p>
                    <FormMessage />
                  </FormItem>
                )} />
              )}
              {(form.watch("vendorRegistrationType") === "external" || form.watch("vendorRegistrationType") === "form") && (
                <FormField control={form.control} name="vendorRegistrationUrl" render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      {form.watch("vendorRegistrationType") === "form" ? <ClipboardList className="w-3.5 h-3.5 text-primary" /> : <Globe className="w-3.5 h-3.5 text-primary" />}
                      {form.watch("vendorRegistrationType") === "form" ? "Application Form URL" : "Market Website / Registration URL"}
                    </FormLabel>
                    <FormControl><Input {...field} placeholder={form.watch("vendorRegistrationType") === "form" ? "https://forms.google.com/..." : "https://yourmarket.com/register"} data-testid="input-edit-regurl" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              )}
              <FormField control={form.control} name="registrationCode" render={({ field }) => (
                <FormItem>
                  <FormLabel>Registration Code</FormLabel>
                  <FormControl><Input {...field} placeholder="Optional code for vendors" data-testid="input-edit-regcode" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="contactEmail" render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5 text-primary" />Contact Email</FormLabel>
                  <FormControl><Input {...field} type="email" placeholder="yourname@email.com" data-testid="input-edit-contact-email" /></FormControl>
                  <p className="text-xs text-muted-foreground">Shown on the event card as an Email organizer button, so anyone can reach you without your address printed on the page.</p>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="eventWebsiteUrl" render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5"><ExternalLink className="w-3.5 h-3.5 text-primary" />Event Website</FormLabel>
                  <FormControl><Input {...field} type="url" placeholder="https://yourevent.com" data-testid="input-edit-event-website" /></FormControl>
                  <p className="text-xs text-muted-foreground">The main link on your event card — shown first when visitors click the website icon.</p>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="category" render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5">Category</FormLabel>
                  <FormControl>
                    <select
                      data-testid="input-edit-category"
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      value={field.value ?? ""}
                      onChange={(e) => field.onChange(e.target.value || undefined)}
                    >
                      <option value="">No category</option>
                      <option value="Farmers Market">Farmers Market</option>
                      <option value="Craft Fair">Craft Fair</option>
                      <option value="Festival">Festival</option>
                      <option value="Pop-up">Pop-up</option>
                      <option value="Flea Market">Flea Market</option>
                    </select>
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Powers the board's category filter. Leave blank to leave the listing uncategorized.</p>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="showApplicantsPublic" render={({ field }) => (
                <FormItem className="flex flex-row items-start gap-3 rounded-2xl border border-border/60 p-4">
                  <FormControl>
                    <input
                      type="checkbox"
                      checked={field.value === true}
                      onChange={(e) => field.onChange(e.target.checked)}
                      data-testid="input-edit-show-applicants-public"
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                    />
                  </FormControl>
                  <div>
                    <FormLabel>Show applicant names publicly</FormLabel>
                    <p className="text-xs text-muted-foreground">Off by default: applicant names stay private to you. When on, confirmed vendors' names appear on the event page as social proof. Payment statuses are never shown publicly.</p>
                  </div>
                  <FormMessage />
                </FormItem>
              )} />
              <div className="space-y-3">
                <label className="text-sm font-semibold flex items-center gap-2"><Calendar className="w-4 h-4 text-primary" />Additional Dates (Optional)</label>
                <div className="flex flex-col gap-2">
                  {extraDates.map((d, i) => (
                    <div key={i} className="flex items-center gap-2 bg-muted/50 rounded-xl px-3 py-2">
                      <Calendar className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-sm font-medium">{d.date ? new Date(d.date).toLocaleString() : ""}</span>
                      {d.endTime && (
                        <>
                          <span className="text-xs text-muted-foreground">→</span>
                          <span className="text-sm text-muted-foreground">{new Date(d.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        </>
                      )}
                      <button type="button" onClick={() => setExtraDates(extraDates.filter((_, j) => j !== i))} aria-label={`Remove additional date ${i + 1}`} className="ml-auto text-muted-foreground hover:text-foreground">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="rounded-xl border border-border/60 bg-muted/30 p-4 space-y-3">
                  <p className="text-xs text-muted-foreground font-medium">Add another day</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="edit-extra-date" className="text-xs text-muted-foreground mb-1 block">Start Date &amp; Time</label>
                      <Input id="edit-extra-date" data-testid="input-edit-extra-date" type="datetime-local" value={newExtraDate} onChange={(e) => setNewExtraDate(e.target.value)} className="h-11 rounded-xl" />
                    </div>
                    <div>
                      <label htmlFor="edit-extra-end-time" className="text-xs text-muted-foreground mb-1 block">End Time <span className="opacity-60">(Optional)</span></label>
                      <Input id="edit-extra-end-time" data-testid="input-edit-extra-end-time" type="datetime-local" value={newExtraEndTime} onChange={(e) => setNewExtraEndTime(e.target.value)} className="h-11 rounded-xl" />
                    </div>
                  </div>
                  <Button type="button" variant="outline" onClick={() => { if (newExtraDate) { setExtraDates([...extraDates, { date: newExtraDate, endTime: newExtraEndTime }]); setNewExtraDate(""); setNewExtraEndTime(""); } else if (mainDateValid) { setExtraDates([...extraDates, { date: mainDateValue, endTime: "" }]); } }} disabled={!mainDateValid} className="rounded-xl h-10 w-full sm:w-auto" data-testid="button-edit-add-date">
                    <PlusCircle className="w-4 h-4 mr-1" /> Add Date
                  </Button>
                  {!mainDateValid && <p className="text-xs text-muted-foreground">Set the main Start Date &amp; Time above to enable Add Date.</p>}
                  {mainDateValid && !newExtraDate && <p className="text-xs text-muted-foreground">Add Date will add the main date as another day, or enter a different date above first.</p>}
                </div>
              </div>
              <div className="space-y-3">
                <label className="text-sm font-semibold flex items-center gap-2"><ImageIcon className="w-4 h-4 text-primary" />Event Banner <span className="text-muted-foreground font-normal text-sm">(Optional)</span></label>
                <p className="text-xs text-muted-foreground -mt-1">Upload a banner image for your event card.</p>
                <ImageUpload value={bannerUrl} onChange={setBannerUrl} data-testid="input-edit-banner" />
              </div>
              <div className="flex gap-3 pt-2">
                <Button type="button" variant="outline" className="flex-1 rounded-xl" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" className="flex-1 rounded-xl" disabled={isPending} data-testid="button-save-event">
                  {isPending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving...</> : "Save Changes"}
                </Button>
              </div>
            </form>
          </Form>
          <SavedEventDocumentManager
            eventId={event.id}
            documents={event.documents || []}
            onChanged={onDocumentsChanged}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function EventDetail() {
  const { id } = useParams();
  const eventId = parseInt(id || "0", 10);
  const { data: event, isLoading: isLoadingEvent } = useEvent(eventId);
  const { data: posts, isLoading: isLoadingPosts } = useVendorPosts(eventId);
  const { mutate: createPost, isPending: isCreating } = useCreateVendorPost(eventId);
  const { mutate: deletePost, isPending: isDeleting } = useDeleteVendorPost(eventId);
  const { mutate: updateImages, isPending: isUpdatingImages } = useUpdateVendorPostImages(eventId);
  const { mutate: setAttendance, isPending: isSettingAttendance } = useSetAttendance(eventId);
  const { mutate: removeAttendance, isPending: isRemoving } = useRemoveAttendance(eventId);
  const { isAuthenticated, user } = useAuth();
  const { data: profileData } = useProfile();
  const { previewTier } = useAdminPreview();
  const { data: registrations } = useEventRegistrations(eventId);
  const { data: mapData } = useEventMap(eventId);
  const { mutate: registerSpace, isPending: isRegistering } = useRegisterVendorSpace(eventId);
  const { mutate: unregisterSpace, isPending: isUnregistering } = useUnregisterVendorSpace(eventId);
  const { mutate: declareIntent, isPending: isDeclaring } = useDeclareVendingIntent(eventId);

  const { mutate: cancelEvent, isPending: isCanceling } = useCancelEvent(eventId);

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [justRegistered, setJustRegistered] = useState(false);
  const [registerDialogOpen, setRegisterDialogOpen] = useState(false);
  const [unregisterDialogOpen, setUnregisterDialogOpen] = useState(false);
  const [unregisterPostDialogOpen, setUnregisterPostDialogOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [addPhotoDialogOpen, setAddPhotoDialogOpen] = useState(false);
  const [applyDialogOpen, setApplyDialogOpen] = useState(false);
  const [intentDialogOpen, setIntentDialogOpen] = useState(false);
  const [claimDialogOpen, setClaimDialogOpen] = useState(false);
  const [claimMessage, setClaimMessage] = useState("");
  const [emailCopyOpen, setEmailCopyOpen] = useState(false);
  const [phoneCopyOpen, setPhoneCopyOpen] = useState(false);
  const [phoneCopied, setPhoneCopied] = useState(false);
  const [emailCopied, setEmailCopied] = useState(false);
  const [addPhotoUrl, setAddPhotoUrl] = useState("");
  const [selectedSpot, setSelectedSpot] = useState<any>(null);
  const [showCodeInput, setShowCodeInput] = useState(false);
  const [registrationCodeInput, setRegistrationCodeInput] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [addVendorOpen, setAddVendorOpen] = useState(false);
  const [addVendorName, setAddVendorName] = useState("");
  const [addVendorDesc, setAddVendorDesc] = useState("");
  const [addVendorEmail, setAddVendorEmail] = useState("");
  const [emailLookup, setEmailLookup] = useState<{ found: boolean; userId?: string; userName?: string } | null>(null);
  const [emailLooking, setEmailLooking] = useState(false);
  const [sendVendorNotif, setSendVendorNotif] = useState(false);
  const [proUserResults, setProUserResults] = useState<{ id: string; name: string; businessName: string | null; zip: string | null }[]>([]);
  const [proUserSearching, setProUserSearching] = useState(false);
  const [selectedProUser, setSelectedProUser] = useState<{ id: string; name: string; businessName: string | null; zip: string | null } | null>(null);
  const [showProDropdown, setShowProDropdown] = useState(false);
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const updateBanner = useMutation({
    mutationFn: async (bannerUrl: string | null) => {
      const res = await fetch(`/api/events/${eventId}/banner`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ bannerUrl }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Failed to update banner");
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      qc.invalidateQueries({ queryKey: [api.events.list.path] });
      toast({ title: "Banner updated!" });
    },
    onError: (e: any) => toast({ title: "Banner update failed", description: e.message, variant: "destructive" }),
  });

  const handleBannerFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Invalid file", description: "Please select an image file.", variant: "destructive" });
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast({ title: "File too large", description: "Max file size is 8 MB.", variant: "destructive" });
      return;
    }
    setBannerUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: formData, credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Upload failed");
      }
      const { url } = await res.json();
      updateBanner.mutate(url);
    } catch (err: any) {
      toast({ title: "Image upload failed", description: err.message, variant: "destructive" });
    } finally {
      setBannerUploading(false);
      if (bannerInputRef.current) bannerInputRef.current.value = "";
    }
  };

  const approveApplication = useMutation({
    mutationFn: (regId: number) =>
      fetch(`/api/events/${eventId}/registrations/${regId}/approve`, { method: "PATCH", credentials: "include" }).then(r => r.json()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      qc.invalidateQueries({ queryKey: ["/api/events/:id", eventId] });
      qc.invalidateQueries({ queryKey: [api.vendorPosts.listByEvent.path, eventId] });
      toast({ title: "Application approved!" });
    },
    onError: () => toast({ title: "Failed to approve.", variant: "destructive" }),
  });

  const rejectApplication = useMutation({
    mutationFn: (regId: number) =>
      fetch(`/api/events/${eventId}/registrations/${regId}/reject`, { method: "PATCH", credentials: "include" }).then(r => r.json()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      toast({ title: "Application declined." });
    },
    onError: () => toast({ title: "Failed to decline.", variant: "destructive" }),
  });

  const updateEvent = useMutation({
    mutationFn: async (data: Record<string, any>) => {
      const res = await fetch(`/api/events/${eventId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.message || "Failed"); }
      return res.json();
    },
    onSuccess: (updatedFields: Record<string, any>) => {
      // Immediately merge the changed fields into the cached event so the card
      // updates synchronously before the background refetch completes.
      const existing = qc.getQueryData<Record<string, any>>([api.events.get.path, eventId]);
      if (existing) {
        qc.setQueryData([api.events.get.path, eventId], { ...existing, ...updatedFields });
      }
      // Also update every matching entry in the events list cache so the home
      // page card reflects the change without waiting for a full list refetch.
      // Guard with Array.isArray: other queries keyed under "/api/events" (e.g.
      // map, attendance) return objects, not arrays — calling .map on them throws.
      qc.setQueriesData<any[]>(
        { queryKey: [api.events.list.path], exact: false },
        (old) => Array.isArray(old) ? old.map((e) => e.id === eventId ? { ...e, ...updatedFields } : e) : old,
      );
      qc.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
      qc.invalidateQueries({ queryKey: [api.events.list.path] });
      setEditDialogOpen(false);
      toast({ title: "Event updated!" });
    },
    onError: (e: any) => toast({ title: e.message || "Failed to update event.", variant: "destructive" }),
  });

  const { data: vendorEntries, isLoading: isLoadingEntries } = useQuery<any[]>({
    queryKey: [`/api/events/${eventId}/vendor-entries`],
    queryFn: async () => {
      const res = await fetch(`/api/events/${eventId}/vendor-entries`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!eventId,
  });

  // Debounced pro user search when typing vendor name
  useEffect(() => {
    if (selectedProUser) return;
    if (addVendorName.trim().length < 2) { setProUserResults([]); setShowProDropdown(false); return; }
    setProUserSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search-pro?q=${encodeURIComponent(addVendorName.trim())}`, { credentials: "include" });
        if (res.ok) {
          const data = await res.json();
          setProUserResults(data);
          setShowProDropdown(data.length > 0);
        }
      } catch {}
      finally { setProUserSearching(false); }
    }, 300);
    return () => clearTimeout(timer);
  }, [addVendorName, selectedProUser]);

  const addVendorEntry = useMutation({
    mutationFn: async (data: { name: string; description?: string; email?: string; matchedUserId?: string; sendNotification?: boolean }) => {
      const res = await fetch(`/api/events/${eventId}/vendor-entries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.message || "Failed"); }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`/api/events/${eventId}/vendor-entries`] });
      setAddVendorOpen(false);
      setAddVendorName(""); setAddVendorDesc(""); setAddVendorEmail("");
      setEmailLookup(null); setSendVendorNotif(false);
      toast({ title: "Vendor added!" });
    },
    onError: (e: any) => toast({ title: e.message || "Failed to add vendor.", variant: "destructive" }),
  });

  const registerVendorByOwner = useMutation({
    mutationFn: async (vendorId: string) => {
      const res = await fetch(`/api/events/${eventId}/vendor-register-by-owner`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ vendorId }),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.message || "Failed"); }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/events", eventId, "registrations"] });
      qc.invalidateQueries({ queryKey: ["/api/vendor/registrations"] });
      // Refresh the Vendors tab so any catalog items the vendor already allocated appear immediately
      qc.invalidateQueries({ queryKey: [api.vendorPosts.listByEvent.path, eventId] });
      setAddVendorOpen(false);
      setAddVendorName(""); setAddVendorDesc(""); setAddVendorEmail("");
      setSelectedProUser(null); setProUserResults([]); setShowProDropdown(false);
      toast({ title: "Vendor registered!", description: "They've been fully registered and notified." });
    },
    onError: (e: any) => toast({ title: e.message || "Failed to register vendor.", variant: "destructive" }),
  });

  const generateReport = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/events/${eventId}/generate-report`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.message || "Failed"); }
      return res.json() as Promise<{ generated: number; skipped: number }>;
    },
    onSuccess: (data) => {
      if (data.generated > 0) {
        const desc = data.generated === 1
          ? "Your report has been saved to My File Folder."
          : `${data.generated} vendor report(s) saved to File Folders.`;
        toast({ title: "Market report saved!", description: desc });
      } else if (data.skipped > 0) {
        toast({ title: "Report already exists", description: "A report for this event is already in your File Folder." });
      } else {
        toast({ title: "No inventory found", description: "No catalog items were assigned to this event.", variant: "destructive" });
      }
    },
    onError: (e: any) => toast({ title: "Failed to generate report", description: e.message, variant: "destructive" }),
  });

  const removeVendorEntry = useMutation({
    mutationFn: async (entryId: number) => {
      const res = await fetch(`/api/events/${eventId}/vendor-entries/${entryId}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) throw new Error("Failed to remove");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`/api/events/${eventId}/vendor-entries`] });
      toast({ title: "Vendor removed." });
    },
    onError: () => toast({ title: "Failed to remove vendor.", variant: "destructive" }),
  });

  const lookupEmail = async (email: string) => {
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setEmailLookup(null); return; }
    setEmailLooking(true);
    try {
      const res = await fetch(`/api/events/${eventId}/vendor-entries/lookup-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email }),
      });
      if (res.ok) setEmailLookup(await res.json());
      else setEmailLookup(null);
    } catch { setEmailLookup(null); }
    finally { setEmailLooking(false); }
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("setup_listing") === "1") {
      setJustRegistered(true);
      setIsDialogOpen(true);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const profile = profileData?.profile;
  const userStatus = event?.userStatus;
  const isVendor = profile?.profileType === "vendor";
  const isEventOwner = profile?.profileType === "event_owner";
  const realIsOwner = event?.createdBy === user?.id;
  // Ownership always reflects who actually created the event — preview tier only changes the tier/status display
  const isOwner = realIsOwner;
  const isVendorPro = ((profile?.subscriptionTier === "vendor_pro" || profile?.subscriptionTier === "event_owner_pro") && profile?.subscriptionStatus === "active") || profile?.isAdmin === true;
  const isAdmin = profile?.isAdmin === true;
  // A claimed/transferred market's owner gets full access to all tools for
  // that event, even on a free account — ownership, not Pro, is the gate.
  const canManageEvent = isAdmin || isOwner;
  // Listing-claim status for signed-in non-owners (drives the Claim button).
  const { data: claimStatus } = useClaimStatus(eventId, isAuthenticated && !isOwner);
  const submitClaim = useSubmitClaim(eventId);
  const hasVendorSpaces = (event?.vendorSpaces || 0) > 0;
  const regType = (event as any)?.vendorRegistrationType as string | null;
  const regUrl = (event as any)?.vendorRegistrationUrl as string | null;
  const isVendorGridReg = regType === 'vendorgrid';
  const isExternalReg = regType === 'external' && !!regUrl;
  const isFormReg = regType === 'form' && !!regUrl;
  const isEmailReg = regType === 'email' && !!regUrl;
  const isPhoneReg = regType === 'phone' && !!regUrl;
  const spotPrice = event?.spotPrice || 0;
  const spotPriceDollars = (spotPrice / 100).toFixed(2);
  const platformFee = isVendorPro ? 0 : Math.round(spotPrice * 0.005);
  const platformFeeDollars = (platformFee / 100).toFixed(2);
  const totalDollars = ((spotPrice + platformFee) / 100).toFixed(2);

  const mapSpots: any[] = (mapData?.mapData as any)?.spots || [];
  const bookedSpotIds = (registrations || []).filter((r: any) => ['paid', 'approved'].includes(r.status)).map((r: any) => r.spotId);
  const availableSpots = mapSpots.filter((s: any) => !bookedSpotIds.includes(s.id));
  const hasEventMap = mapSpots.length > 0;
  const myRegistration = (registrations || []).find((r: any) => r.vendorId === user?.id && r.status !== 'canceled');
  const alreadyRegistered = !!myRegistration;

  const myPost = posts?.find((p: any) => p.vendorId === user?.id);
  const myPostImages: string[] = myPost?.imageUrls || [];
  const maxPhotos = isVendorPro ? 10 : 3;

  const form = useForm<PostFormValues>({
    resolver: zodResolver(postSchema),
    defaultValues: { itemsDescription: "", imageUrl: "" },
  });

  const onSubmit = (data: PostFormValues) => {
    createPost({ itemsDescription: data.itemsDescription, imageUrl: data.imageUrl || undefined }, {
      onSuccess: () => { setIsDialogOpen(false); form.reset(); }
    });
  };

  const handleAttend = () => {
    if (userStatus === "attending") removeAttendance();
    else setAttendance("attending");
  };

  const handleInterested = () => {
    if (userStatus === "interested") removeAttendance();
    else setAttendance("interested");
  };

  const handleAddPhoto = () => {
    if (!addPhotoUrl.trim() || !myPost) return;
    const updated = [...myPostImages, addPhotoUrl.trim()].slice(0, maxPhotos);
    updateImages({ postId: myPost.id, imageUrls: updated }, {
      onSuccess: () => { setAddPhotoDialogOpen(false); setAddPhotoUrl(""); }
    });
  };

  const handleRemovePhoto = (idx: number) => {
    if (!myPost) return;
    const updated = myPostImages.filter((_, i) => i !== idx);
    updateImages({ postId: myPost.id, imageUrls: updated });
  };

  const vendorSpacesLeft = (event?.vendorSpaces || 0) - (event?.vendorSpacesUsed || 0);

  // Primary Apply call to action, surfaced at the top of the page, repeated
  // below the details, and pinned on mobile. It uses only the listing's
  // existing apply channel — no new behavior, just prominence. Logged-out
  // visitors get a working Apply too: direct channels open directly, and
  // VendorGrid-managed registration routes through sign-in.
  const showDirectApplyCta = !isOwner && !event?.canceledAt && (isExternalReg || isFormReg || isEmailReg || isPhoneReg);
  const showAuthApplyCta = !isOwner && !event?.canceledAt && !isAuthenticated && !showDirectApplyCta && (isVendorGridReg || !regType);
  const showRegisterCta = isAuthenticated && !isOwner && !event?.canceledAt && !alreadyRegistered && !myPost && isVendorGridReg && vendorSpacesLeft > 0;
  const renderApplyButton = (className: string, testid: string) => {
    if (showDirectApplyCta) {
      if (isExternalReg || isFormReg) {
        return (
          <Button className={className} onClick={() => window.open(regUrl!, '_blank', 'noopener,noreferrer')} title="Apply on the organizer's site (leaves VendorGrid)" aria-label="Apply on the organizer's site (leaves VendorGrid)" data-testid={testid}>
            <ExternalLink className="w-4 h-4" />Apply now
          </Button>
        );
      }
      if (isEmailReg) {
        return (
          <Button className={className} onClick={() => setEmailCopyOpen(true)} data-testid={testid}>
            <Mail className="w-4 h-4" />Apply now
          </Button>
        );
      }
      return (
        <Button className={className} onClick={() => setPhoneCopyOpen(true)} data-testid={testid}>
          <Phone className="w-4 h-4" />Apply now
        </Button>
      );
    }
    if (showAuthApplyCta) {
      return (
        <Button asChild className={className} data-testid={testid}>
          <a href={`/auth?mode=signup&next=${encodeURIComponent(`/events/${eventId}`)}`}>Apply now</a>
        </Button>
      );
    }
    if (showRegisterCta) {
      return (
        <Button className={className} onClick={() => setRegisterDialogOpen(true)} data-testid={testid}>
          <ShieldCheck className="w-4 h-4" />Apply now
        </Button>
      );
    }
    return null;
  };
  const applyCta = (showDirectApplyCta || showAuthApplyCta || showRegisterCta) ? (
    <span className="flex flex-wrap items-center gap-3">
      {renderApplyButton("rounded-xl gap-2 px-6 h-11 text-base", "button-apply-primary")}
      {(isExternalReg || isFormReg) && (
        <span className="text-xs text-muted-foreground">You&rsquo;ll continue to the organizer&rsquo;s site to apply.</span>
      )}
      {showAuthApplyCta && (
        <span className="text-xs text-muted-foreground">Sign in or create a free account to complete your application.</span>
      )}
    </span>
  ) : null;

  if (isLoadingEvent) {
    return <div className="flex h-[60vh] items-center justify-center"><Loader2 className="w-10 h-10 animate-spin text-primary" /></div>;
  }

  if (!event) {
    return (
      <div className="text-center py-20">
        <h2 className="text-2xl font-bold">Event not found</h2>
        <Link href="/" className="text-primary hover:underline mt-4 inline-block">Return to events</Link>
      </div>
    );
  }

  // schema.org/Event markup for search engines. Built with JSON.stringify
  // from data the page already displays — nothing is invented. Organizer
  // appears only for genuine Pro listings (admin listings show the generic
  // "By Organizer" label, which is not a name). Multi-date events use the
  // main date only. The "<" escape keeps a description from ever breaking
  // out of the script tag; it is still valid JSON.
  const rawBanner = (event as any).bannerUrl as string | undefined;
  const absoluteBanner = rawBanner
    ? (rawBanner.startsWith("http://") || rawBanner.startsWith("https://")
      ? rawBanner
      : `https://www.vendorgrid.net${rawBanner.startsWith("/") ? "" : "/"}${rawBanner}`)
    : undefined;
  const eventJsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: event.title,
    startDate: new Date(event.date).toISOString(),
    ...(event.endTime ? { endDate: new Date(event.endTime).toISOString() } : {}),
    location: {
      "@type": "Place",
      name: event.location,
      ...(event.areaCode
        ? { address: { "@type": "PostalAddress", postalCode: event.areaCode } }
        : {}),
    },
    description: event.description,
    ...(absoluteBanner ? { image: absoluteBanner } : {}),
    url: `https://www.vendorgrid.net/events/${event.id}`,
    ...(event.canceledAt ? { eventStatus: "https://schema.org/EventCancelled" } : {}),
    ...((event as any).pinColor === "pro" && event.creatorName
      ? { organizer: { "@type": "Organization", name: event.creatorName } }
      : {}),
  };

  return (
    <div className="max-w-5xl mx-auto pb-24 md:pb-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(eventJsonLd).replace(/</g, "\\u003c") }}
      />
      <Link href="/" className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground mb-6 transition-colors" data-testid="link-back">
        <ArrowLeft className="w-4 h-4" />Back to events
      </Link>

      {/* Ghost markets are hidden from the public board; only admins, the
          owner, and granted users ever reach this page — say so plainly. */}
      {(event as any).status === 'ghost' && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200" data-testid="banner-ghost-market">
          Ghost market — hidden from the public board. Only admins, the owner, and granted users can see this page.
        </div>
      )}

      {/* Banner file input (hidden) */}
      {canManageEvent && (
        <input
          ref={bannerInputRef}
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={handleBannerFileChange}
          data-testid="input-banner-file"
        />
      )}

      {/* Hero */}
      <div className="bg-card rounded-3xl overflow-hidden border border-border/50 shadow-lg mb-8">
        <div className="h-48 md:h-64 bg-muted relative">
          {(event as any).bannerUrl ? (
            <img
              src={(event as any).bannerUrl}
              alt={event.title}
              className="w-full h-full object-cover"
            />
          ) : (
            <EventBannerPlaceholder className="h-full w-full" showWordmark={false} />
          )}
          {canManageEvent && (
            <button
              onClick={() => bannerInputRef.current?.click()}
              disabled={bannerUploading || updateBanner.isPending}
              className="absolute top-3 right-3 z-10 flex items-center gap-1.5 bg-black/60 hover:bg-black/80 text-white text-xs font-medium px-3 py-1.5 rounded-lg transition-opacity backdrop-blur disabled:opacity-50"
              data-testid="button-change-banner"
            >
              {bannerUploading || updateBanner.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Camera className="w-3.5 h-3.5" />
              )}
              {bannerUploading ? "Uploading…" : "Change banner"}
            </button>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
          <div className="absolute bottom-6 left-6 md:left-10 text-white">
            {event.isFeatured && (
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/90 text-xs font-semibold text-white mb-2 w-fit">
                <Star className="w-3 h-3" />Featured
              </div>
            )}
            {(event as any).category && (
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/20 text-xs font-semibold text-white mb-2 w-fit backdrop-blur" data-testid="badge-event-category">
                {(event as any).category}
              </div>
            )}
            <h1 className="text-3xl md:text-5xl font-display font-bold mb-2">{event.title}</h1>
            {(() => {
              const subtitle = heroSubtitle(event.description);
              return subtitle ? (
                <p className="text-white/80 max-w-2xl line-clamp-2">{subtitle}</p>
              ) : null;
            })()}
          </div>
        </div>

        <div className="p-6 md:p-10 bg-card">
          {event.canceledAt && (
            <div className="flex items-center gap-3 mb-6 p-4 bg-destructive/10 border border-destructive/30 rounded-2xl text-destructive">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <div>
                <p className="font-bold">This event has been canceled</p>
                <p className="text-sm opacity-80">All attendees and registered vendors have been notified.</p>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-6 text-muted-foreground mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><Calendar className="w-5 h-5" /></div>
              <div><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Date</p><p className="font-medium text-foreground">{format(new Date(event.date), 'MMMM do, yyyy')}</p></div>
            </div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><Clock className="w-5 h-5" /></div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Time</p>
                <p className="font-medium text-foreground">
                  {format(new Date(event.date), 'h:mm a')}
                  {(event as any).endTime && <> – {format(new Date((event as any).endTime), 'h:mm a')}</>}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><MapPin className="w-5 h-5" /></div>
              <div className="flex-1">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Location</p>
                <div className="flex items-center gap-2">
                  <p className="font-medium text-foreground">{event.location}</p>
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(event.location)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 p-1 rounded-md text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                    aria-label={`Get directions to ${event.location} on Google Maps`}
                    title="Get directions on Google Maps"
                    data-testid="link-event-detail-maps"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            </div>
            {event.areaCode && (
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><Hash className="w-5 h-5" /></div>
                <div><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Area</p><p className="font-medium text-foreground">{event.areaCode}</p></div>
              </div>
            )}
            {hasVendorSpaces && (
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><Package className="w-5 h-5" /></div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Vendor Spaces</p>
                  <p className="font-medium text-foreground" data-testid="vendor-spaces-count">{event.vendorSpacesUsed || 0}/{event.vendorSpaces} used · <span className={vendorSpacesLeft > 0 ? "text-green-600" : "text-destructive"}>{vendorSpacesLeft} available</span></p>
                </div>
              </div>
            )}
            {hasVendorSpaces && spotPrice > 0 && (
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><DollarSign className="w-5 h-5" /></div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Spot Price</p>
                  <p className="font-medium text-foreground">${spotPriceDollars} per space</p>
                </div>
              </div>
            )}
            {event.boothWidth && event.boothDepth && (
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary"><LayoutGrid className="w-5 h-5" /></div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Booth Size</p>
                  <p className="font-medium text-foreground">{event.boothWidth} × {event.boothDepth} ft</p>
                </div>
              </div>
            )}
          </div>

          {/* Primary Apply call to action — the page's main action, not attendance */}
          {applyCta && (
            <div className="flex flex-wrap items-center gap-3 mb-6" data-testid="section-apply-primary">
              {applyCta}
            </div>
          )}

          {/* Description / Details & Guidelines */}
          {event.description && (() => {
            const THRESHOLD = 280;
            const isLong = event.description.length > THRESHOLD;
            const displayed = isLong && !descExpanded
              ? event.description.slice(0, THRESHOLD).trimEnd() + "…"
              : event.description;
            return (
              <div className="mb-6 p-4 rounded-2xl bg-muted/30 border border-border/50">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Details &amp; Guidelines</p>
                <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap" data-testid="text-event-description">
                  {displayed}
                </p>
                {isLong && (
                  <button
                    className="mt-2 flex items-center gap-1 text-xs font-semibold text-primary hover:text-primary/80 transition-colors"
                    onClick={() => setDescExpanded(v => !v)}
                    data-testid="button-toggle-description"
                  >
                    {descExpanded ? (
                      <><ChevronUp className="w-3.5 h-3.5" />Show less</>
                    ) : (
                      <><ChevronDown className="w-3.5 h-3.5" />Read more</>
                    )}
                  </button>
                )}
              </div>
            );
          })()}

          {/* Apply again below the details, so readers don't have to scroll back up */}
          {applyCta && (
            <div className="flex flex-wrap items-center gap-3 mb-6" data-testid="section-apply-repeat">
              {applyCta}
            </div>
          )}

          {/* Owner-only: Registration Code display */}
          {canManageEvent && (event as any).registrationCode && (
            <div className="mt-4 p-4 rounded-2xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800">
              <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300 mb-2 flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5" />Offline Registration Code
              </p>
              <div className="flex items-center gap-3">
                <code className="flex-1 font-mono font-bold text-lg text-amber-900 dark:text-amber-100 tracking-widest">{(event as any).registrationCode}</code>
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl border-amber-300 text-amber-700 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-300"
                  data-testid="button-copy-registration-code"
                  onClick={() => {
                    navigator.clipboard.writeText((event as any).registrationCode);
                    setCodeCopied(true);
                    setTimeout(() => setCodeCopied(false), 2000);
                  }}
                >
                  {codeCopied ? <><CheckCircle className="w-3.5 h-3.5 mr-1" />Copied!</> : <><Copy className="w-3.5 h-3.5 mr-1" />Copy</>}
                </Button>
              </div>
              <p className="text-xs text-amber-700/70 dark:text-amber-300/70 mt-2">Share with vendors who paid outside VendorGrid. They enter this code to register for free.</p>
            </div>
          )}

          {(event.extraDates || []).length > 0 && (
            <div className="mb-6">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Additional Dates</p>
              <div className="flex flex-wrap gap-2">
                {(event.extraDates || []).map((d: any) => (
                  <Badge key={d.id} variant="secondary" className="text-sm">
                    {format(new Date(d.date), 'MMM d, yyyy h:mm a')}
                    {d.endTime && <> – {format(new Date(d.endTime), 'h:mm a')}</>}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-4 mb-6">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Users className="w-4 h-4 text-primary" />
              <span><strong className="text-foreground">{event.attendingCount || 0}</strong> attending</span>
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Star className="w-4 h-4 text-amber-500" />
              <span><strong className="text-foreground">{event.interestedCount || 0}</strong> interested</span>
            </div>
            {event.creatorName && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <User className="w-4 h-4" />
                {/* Names appear only on Pro-listed events; admin-listed
                    events (including VendorGrid's own scan listings) show
                    the role, not the account's personal name. */}
                <span>By <strong className="text-foreground">{(event as any).pinColor === "pro" ? event.creatorName : "Organizer"}</strong></span>
                {(event as any).creatorWebsiteUrl && (
                  <a
                    href={normalizeUrl((event as any).creatorWebsiteUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1 rounded-lg hover:text-primary hover:bg-primary/10 transition-colors"
                    aria-label={(event as any).pinColor === "pro" ? `Visit ${event.creatorName}'s website` : "Visit organizer's website"}
                    title="Visit organizer's website"
                    data-testid="link-creator-website-detail"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                {event.isFeatured && <Badge className="text-xs bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-300"><Star className="w-3 h-3 mr-1" />Featured</Badge>}
              </div>
            )}
            {(event as any).contactEmail && (
              <a
                href={`mailto:${(event as any).contactEmail}`}
                className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary transition-colors"
                title="Email organizer"
                data-testid="link-contact-email-detail"
              >
                <Mail className="w-4 h-4 text-primary" />
                {/* Address stays in the mailto link, not printed on the
                    page (Fix 15): visitors reach the organizer through
                    this button instead of reading the raw address. */}
                <span>Email organizer</span>
              </a>
            )}
            {/* Email registration contact — shown when contactEmail isn't already the same address */}
            {regType === 'email' && regUrl && regUrl !== (event as any).contactEmail && (
              <a
                href={`mailto:${regUrl}`}
                className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary transition-colors"
                title="Apply via email"
                data-testid="link-reg-email-detail"
              >
                <Mail className="w-4 h-4 text-primary" />
                <span>Apply via email</span>
              </a>
            )}
            {/* Phone registration contact */}
            {regType === 'phone' && regUrl && (
              <a
                href={`tel:${regUrl.replace(/\s/g, '')}`}
                className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary transition-colors"
                title="Apply via phone"
                data-testid="link-reg-phone-detail"
              >
                <Phone className="w-4 h-4 text-primary" />
                <span>Apply via phone</span>
              </a>
            )}
          </div>

          {isAuthenticated ? (
            <div className="flex flex-wrap gap-3">
              <Button
                data-testid="button-attending"
                variant={userStatus === "attending" ? "default" : "outline"}
                className={`rounded-xl gap-2 ${userStatus === "attending" ? "bg-green-600 border-green-600 text-white" : ""}`}
                onClick={handleAttend}
                disabled={isSettingAttendance || isRemoving}
              >
                <CheckCircle className="w-4 h-4" />
                {userStatus === "attending" ? "Attending" : "Mark Attending"}
              </Button>
              <Button
                data-testid="button-interested"
                variant={userStatus === "interested" ? "default" : "outline"}
                className={`rounded-xl gap-2 ${userStatus === "interested" ? "bg-amber-500 border-amber-500 text-white" : ""}`}
                onClick={handleInterested}
                disabled={isSettingAttendance || isRemoving}
              >
                <Star className="w-4 h-4" />
                {userStatus === "interested" ? "Interested" : "Mark Interested"}
              </Button>

              {/* Apply button — direct-registration types, available to ALL users (free, pro, logged-out) */}
              {!isOwner && !event.canceledAt && (isExternalReg || isFormReg || isEmailReg || isPhoneReg) && (
                isExternalReg ? (
                  <>
                    <Button
                      size="default"
                      className="rounded-xl gap-2"
                      onClick={() => window.open(regUrl!, '_blank', 'noopener,noreferrer')}
                      title="Apply on the organizer's site (leaves VendorGrid)"
                      aria-label="Apply on the organizer's site (leaves VendorGrid)"
                      data-testid="button-apply-external"
                    >
                      <ExternalLink className="w-4 h-4" />Apply
                    </Button>
                    <p className="text-xs text-muted-foreground">You&rsquo;ll continue to the organizer&rsquo;s site to apply &mdash; VendorGrid doesn&rsquo;t manage this application.</p>
                  </>
                ) : isFormReg ? (
                  <>
                    <Button
                      size="default"
                      className="rounded-xl gap-2"
                      onClick={() => window.open(regUrl!, '_blank', 'noopener,noreferrer')}
                      title="Apply on the organizer's site (leaves VendorGrid)"
                      aria-label="Apply on the organizer's site (leaves VendorGrid)"
                      data-testid="button-apply-form"
                    >
                      <ExternalLink className="w-4 h-4" />Apply
                    </Button>
                    <p className="text-xs text-muted-foreground">You&rsquo;ll continue to the organizer&rsquo;s site to apply &mdash; VendorGrid doesn&rsquo;t manage this application.</p>
                  </>
                ) : isEmailReg ? (
                  <Button
                    size="default"
                    className="rounded-xl gap-2"
                    onClick={() => setEmailCopyOpen(true)}
                    data-testid="button-apply-email"
                  >
                    <Mail className="w-4 h-4" />Apply
                  </Button>
                ) : isPhoneReg ? (
                  <Button
                    size="default"
                    className="rounded-xl gap-2"
                    onClick={() => setPhoneCopyOpen(true)}
                    data-testid="button-apply-phone"
                  >
                    <Phone className="w-4 h-4" />Apply
                  </Button>
                ) : null
              )}

              {/* Vendor Registration — VendorGrid-managed, any signed-in account */}
              {isAuthenticated && !isOwner && !event.canceledAt && !alreadyRegistered && !myPost && isVendorGridReg && (
                vendorSpacesLeft > 0 ? (
                  <Button
                    size="default"
                    className="rounded-xl gap-2"
                    onClick={() => setRegisterDialogOpen(true)}
                    data-testid="button-vendor-registration"
                  >
                    <ShieldCheck className="w-4 h-4" />Vendor Registration
                  </Button>
                ) : (
                  <Button size="default" variant="outline" disabled className="rounded-xl gap-2 opacity-60" data-testid="button-no-spaces-left">
                    <ShieldCheck className="w-4 h-4" />No Spaces Left
                  </Button>
                )
              )}

              {/* Fallback: no registration type set */}
              {isAuthenticated && !isOwner && !event.canceledAt && !alreadyRegistered && !myPost && !isVendorGridReg && !isExternalReg && !isFormReg && !isEmailReg && !isPhoneReg && (
                <Button
                  size="default"
                  className="rounded-xl gap-2"
                  onClick={() => setIsDialogOpen(true)}
                  data-testid="button-vendor-registration-fallback"
                >
                  <Package className="w-4 h-4" />Vendor Registration
                </Button>
              )}

              {/* Claim this listing — signed-in non-owners only. The request
                  goes to an admin for review; ownership is never moved
                  instantly. A pending request shows as a badge instead. */}
              {!isOwner && !event.canceledAt && (
                claimStatus?.hasPendingClaim ? (
                  <Badge variant="outline" className="gap-1.5 text-amber-600 border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5" data-testid="badge-claim-pending">
                    <Clock3 className="w-3.5 h-3.5" />Claim Requested — Pending Review
                  </Badge>
                ) : (
                  <Button
                    size="default"
                    variant="outline"
                    className="rounded-xl gap-2"
                    onClick={() => setClaimDialogOpen(true)}
                    data-testid="button-claim-listing"
                  >
                    <ShieldCheck className="w-4 h-4" />Claim this listing
                  </Button>
                )
              )}

              {/* I'm Vending Here — all authenticated non-owners, when not already registered */}
              {!isOwner && !event.canceledAt && !alreadyRegistered && !myPost && (
                <Button
                  size="default"
                  variant="outline"
                  className="rounded-xl gap-2 border-primary/40 text-primary hover:bg-primary/10"
                  onClick={() => setIntentDialogOpen(true)}
                  data-testid="button-im-vending-here"
                >
                  <Store className="w-4 h-4" />I'm Vending Here
                </Button>
              )}

              {/* Vending intent status badges */}
              {!isOwner && myRegistration?.status === 'intent_pending' && (
                <Badge variant="outline" className="gap-1.5 text-amber-600 border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5" data-testid="badge-intent-pending">
                  <Clock3 className="w-3.5 h-3.5" />Intent Pending Approval
                </Badge>
              )}
              {!isOwner && myRegistration?.status === 'approved' && myRegistration?.isPro === false && (
                <Badge variant="outline" className="gap-1.5 text-green-600 border-green-300 bg-green-50 dark:bg-green-950/30 px-3 py-1.5" data-testid="badge-intent-approved">
                  <CheckCircle className="w-3.5 h-3.5" />Listed as Vendor
                </Badge>
              )}
              {!isOwner && myRegistration?.status === 'approved' && myRegistration?.isPro === true && (
                <Badge variant="outline" className="gap-1.5 text-green-600 border-green-300 bg-green-50 dark:bg-green-950/30 px-3 py-1.5" data-testid="badge-intent-approved-pro">
                  <CheckCircle className="w-3.5 h-3.5" />Intent Approved
                </Badge>
              )}
              {!isOwner && myRegistration?.status === 'rejected' && (
                <Badge variant="outline" className="gap-1.5 text-red-600 border-red-300 bg-red-50 dark:bg-red-950/30 px-3 py-1.5" data-testid="badge-intent-rejected">
                  <X className="w-3.5 h-3.5" />Intent Declined
                </Badge>
              )}

              {/* Application status badges for form-based events */}
              {isAuthenticated && !isOwner && isFormReg && myRegistration?.status === 'awaiting_approval' && (
                <Badge variant="outline" className="gap-1.5 text-amber-600 border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5" data-testid="badge-application-pending">
                  <Clock3 className="w-3.5 h-3.5" />Application Pending
                </Badge>
              )}
              {isAuthenticated && !isOwner && isFormReg && myRegistration?.status === 'approved' && (
                <Badge variant="outline" className="gap-1.5 text-green-600 border-green-300 bg-green-50 dark:bg-green-950/30 px-3 py-1.5" data-testid="badge-application-approved">
                  <CheckCircle className="w-3.5 h-3.5" />Application Approved
                </Badge>
              )}
              {isAuthenticated && !isOwner && isFormReg && myRegistration?.status === 'rejected' && (
                <Badge variant="outline" className="gap-1.5 text-red-600 border-red-300 bg-red-50 dark:bg-red-950/30 px-3 py-1.5" data-testid="badge-application-rejected">
                  <X className="w-3.5 h-3.5" />Application Not Approved
                </Badge>
              )}

              {/* Cancel Event — event owner pro only */}
              {canManageEvent && !event.canceledAt && (
                <EditEventDialog
                  event={event}
                  open={editDialogOpen}
                  onOpenChange={setEditDialogOpen}
                  onSubmit={(data) => updateEvent.mutate(data)}
                  isPending={updateEvent.isPending}
                  onDocumentsChanged={() => {
                    qc.invalidateQueries({ queryKey: [api.events.get.path, eventId] });
                    qc.invalidateQueries({ queryKey: ["/api/vendor/registrations"] });
                  }}
                />
              )}

              {canManageEvent && !event.canceledAt && (
                <Dialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                  <DialogTrigger asChild>
                    <Button size="default" variant="outline" className="rounded-xl gap-2 border-destructive/50 text-destructive hover:bg-destructive/10 ml-auto" data-testid="button-cancel-event">
                      <AlertTriangle className="w-4 h-4" />Cancel Event
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="sm:max-w-md rounded-2xl">
                    <DialogHeader>
                      <DialogTitle className="text-xl font-display">Cancel This Event?</DialogTitle>
                    </DialogHeader>
                    <p className="text-muted-foreground text-sm mt-1">Push notifications will be sent to all attending vendors and users. Continue?</p>
                    <div className="flex gap-3 mt-4">
                      <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setCancelDialogOpen(false)}>No</Button>
                      <Button
                        variant="destructive"
                        className="flex-1 rounded-xl"
                        disabled={isCanceling}
                        onClick={() => { cancelEvent(undefined, { onSuccess: () => setCancelDialogOpen(false) }); }}
                        data-testid="button-confirm-cancel-event"
                      >
                        {isCanceling ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Canceling...</> : "Yes, Cancel Event"}
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
              )}

              {/* Claim this listing — confirm + optional note for the admin */}
              <Dialog open={claimDialogOpen} onOpenChange={setClaimDialogOpen}>
                <DialogContent className="sm:max-w-md rounded-2xl">
                  <DialogHeader>
                    <DialogTitle className="text-xl font-display">Claim this listing</DialogTitle>
                  </DialogHeader>
                  <p className="text-muted-foreground text-sm mt-1">
                    Is <span className="font-medium text-foreground">{event.title}</span> your market? Send a claim request and we&rsquo;ll review it — once we&rsquo;ve confirmed you&rsquo;re the organizer, ownership moves to your account so you can edit the details and manage vendor applications.
                  </p>
                  <Textarea
                    placeholder="Anything that helps us confirm you're the organizer? (optional — e.g. your role, or a link to the event's own page)"
                    className="min-h-[80px] rounded-xl resize-none mt-4"
                    value={claimMessage}
                    onChange={(e) => setClaimMessage(e.target.value)}
                    maxLength={500}
                    data-testid="input-claim-message"
                  />
                  <div className="flex gap-3 mt-4">
                    <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setClaimDialogOpen(false)}>Cancel</Button>
                    <Button
                      className="flex-1 rounded-xl"
                      disabled={submitClaim.isPending}
                      onClick={() => submitClaim.mutate(claimMessage || undefined, { onSuccess: () => { setClaimDialogOpen(false); setClaimMessage(""); } })}
                      data-testid="button-submit-claim"
                    >
                      {submitClaim.isPending ? "Sending..." : "Send claim request"}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>

              {/* Generate Market Day Report — event owner or Pro users after event ends */}
              {isAuthenticated && (isOwner || isVendorPro || isAdmin) && new Date(event.date) < new Date() && (
                <Button
                  size="default"
                  variant="outline"
                  className="rounded-xl gap-2"
                  onClick={() => generateReport.mutate()}
                  disabled={generateReport.isPending}
                  data-testid="button-generate-report"
                >
                  {generateReport.isPending ? (
                    <><Loader2 className="w-4 h-4 animate-spin" />Generating...</>
                  ) : (
                    <><ClipboardList className="w-4 h-4" />Generate Market Report</>
                  )}
                </Button>
              )}

              {/* ===== VENDOR MANAGEMENT (Pro vendors / admins) ===== */}
              {(isVendorPro || isAdmin) && !isOwner && (
                <>
                  {/* Remove Listing — when vendor has a listing */}
                  {myPost && (
                    <>
                      <Button
                        size="default"
                        variant="outline"
                        className="rounded-xl gap-2 border-destructive/50 text-destructive hover:bg-destructive/10"
                        onClick={() => setUnregisterPostDialogOpen(true)}
                        disabled={isDeleting}
                        data-testid="button-unregister-post"
                      >
                        <X className="w-4 h-4" />Remove Listing
                      </Button>
                      <Dialog open={unregisterPostDialogOpen} onOpenChange={setUnregisterPostDialogOpen}>
                        <DialogContent className="sm:max-w-md rounded-2xl">
                          <DialogHeader><DialogTitle className="text-xl font-display flex items-center gap-2"><AlertTriangle className="w-5 h-5 text-destructive" />Remove your vendor listing?</DialogTitle></DialogHeader>
                          <p className="text-muted-foreground text-sm">This will remove your vendor listing from this event. You can re-register anytime.</p>
                          <div className="flex gap-3 mt-2">
                            <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setUnregisterPostDialogOpen(false)}>Keep Listing</Button>
                            <Button
                              variant="destructive"
                              className="flex-1 rounded-xl"
                              disabled={isDeleting}
                              onClick={() => deletePost(myPost.id, { onSuccess: () => setUnregisterPostDialogOpen(false) })}
                              data-testid="button-confirm-unregister-post"
                            >
                              {isDeleting ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Removing...</> : "Yes, Remove"}
                            </Button>
                          </div>
                        </DialogContent>
                      </Dialog>
                    </>
                  )}

                  {/* Cancel Space — when vendor has a space registration */}
                  {alreadyRegistered && (
                    <>
                      <Button
                        size="default"
                        variant="outline"
                        className="rounded-xl gap-2 border-destructive/50 text-destructive hover:bg-destructive/10"
                        onClick={() => setUnregisterDialogOpen(true)}
                        disabled={isUnregistering}
                        data-testid="button-unregister-space"
                      >
                        <X className="w-4 h-4" />Cancel Space
                      </Button>
                      <Dialog open={unregisterDialogOpen} onOpenChange={setUnregisterDialogOpen}>
                        <DialogContent className="sm:max-w-md rounded-2xl">
                          <DialogHeader><DialogTitle className="text-xl font-display flex items-center gap-2"><AlertTriangle className="w-5 h-5 text-destructive" />Cancel space registration?</DialogTitle></DialogHeader>
                          <p className="text-muted-foreground text-sm">This will cancel your vendor space registration. Refunds (if applicable) are handled by the event organizer.</p>
                          <div className="flex gap-3 mt-2">
                            <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setUnregisterDialogOpen(false)}>Keep My Space</Button>
                            <Button
                              variant="destructive"
                              className="flex-1 rounded-xl"
                              disabled={isUnregistering}
                              onClick={() => unregisterSpace(undefined, { onSuccess: () => setUnregisterDialogOpen(false) })}
                              data-testid="button-confirm-unregister-space"
                            >
                              {isUnregistering ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Canceling...</> : "Yes, Cancel"}
                            </Button>
                          </div>
                        </DialogContent>
                      </Dialog>
                    </>
                  )}

                  {/* Set Up Your Listing — space registered but no listing yet */}
                  {alreadyRegistered && !myPost && (
                    <Button
                      size="default"
                      variant="outline"
                      className="rounded-xl gap-2"
                      onClick={() => setIsDialogOpen(true)}
                      data-testid="button-setup-listing"
                    >
                      <Package className="w-4 h-4" />Set Up Your Listing
                    </Button>
                  )}

                  {/* Space Registration Dialog (VendorGrid) */}
                  <Dialog open={registerDialogOpen} onOpenChange={(open) => { setRegisterDialogOpen(open); if (!open) { setShowCodeInput(false); setRegistrationCodeInput(""); setSelectedSpot(null); } }}>
                    <DialogContent className="sm:max-w-md rounded-2xl">
                      <DialogHeader>
                        <DialogTitle className="text-2xl font-display">Vendor Registration</DialogTitle>
                      </DialogHeader>
                      <div className="space-y-4 mt-2">
                        {spotPrice > 0 ? (
                          <div className="p-4 bg-muted/50 rounded-xl space-y-2 text-sm">
                            <div className="flex justify-between"><span>Space fee:</span><strong>${spotPriceDollars}</strong></div>
                            {!isVendorPro && platformFee > 0 && (
                              <div className="flex justify-between"><span>Platform fee (0.5%):</span><strong>${platformFeeDollars}</strong></div>
                            )}
                            <div className="flex justify-between font-bold border-t border-border/50 pt-2"><span>Total due:</span><strong>${totalDollars}</strong></div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 p-3 rounded-xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-sm text-green-700 dark:text-green-300">
                            <CheckCircle className="w-4 h-4 shrink-0" />Free space registration
                          </div>
                        )}

                        {hasEventMap && availableSpots.length > 0 && (
                          <div>
                            <label className="text-sm font-semibold mb-2 block">Choose a spot</label>
                            <div className="grid grid-cols-3 gap-2 max-h-40 overflow-y-auto">
                              {availableSpots.map((spot: any) => (
                                <button
                                  key={spot.id}
                                  onClick={() => setSelectedSpot(spot)}
                                  className={`p-2 text-xs rounded-xl border-2 transition-all ${selectedSpot?.id === spot.id ? 'border-primary bg-primary/10 font-bold' : 'border-border hover:border-primary/50'}`}
                                  data-testid={`spot-${spot.id}`}
                                >
                                  {spot.name}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        {!hasEventMap && (
                          <p className="text-sm text-muted-foreground">You'll be assigned a space by the event organizer after registering.</p>
                        )}

                        {/* Code entry for vendors who paid the organizer directly */}
                        {spotPrice > 0 && (
                          <div>
                            <button
                              type="button"
                              className="text-xs text-primary hover:underline flex items-center gap-1"
                              data-testid="button-toggle-code-input"
                              onClick={() => { setShowCodeInput(v => !v); setRegistrationCodeInput(""); }}
                            >
                              <Key className="w-3 h-3" />
                              {showCodeInput ? "Never mind, I'll pay online" : "I have a registration code"}
                            </button>
                            {showCodeInput && (
                              <div className="mt-2">
                                <Input
                                  data-testid="input-vendor-registration-code"
                                  placeholder="Enter code provided by organizer"
                                  className="rounded-xl uppercase tracking-widest font-mono"
                                  value={registrationCodeInput}
                                  onChange={e => setRegistrationCodeInput(e.target.value.toUpperCase())}
                                />
                              </div>
                            )}
                          </div>
                        )}

                        <Button
                          className="w-full h-12 rounded-xl"
                          disabled={isRegistering || (hasEventMap && availableSpots.length > 0 && !selectedSpot)}
                          onClick={() => {
                            const code = showCodeInput && registrationCodeInput.trim() ? registrationCodeInput.trim() : undefined;
                            registerSpace({ spotId: selectedSpot?.id, spotName: selectedSpot?.name, registrationCode: code }, {
                              onSuccess: (data: any) => {
                                setRegisterDialogOpen(false);
                                setSelectedSpot(null);
                                setShowCodeInput(false);
                                setRegistrationCodeInput("");
                                if (data?.checkoutUrl) {
                                  window.location.href = data.checkoutUrl;
                                } else {
                                  setJustRegistered(true);
                                  setIsDialogOpen(true);
                                }
                              }
                            });
                          }}
                          data-testid="button-confirm-registration"
                        >
                          {isRegistering ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Registering...</> : (spotPrice > 0 && !(showCodeInput && registrationCodeInput.trim())) ? "Reserve & Pay" : "Register"}
                        </Button>
                      </div>
                    </DialogContent>
                  </Dialog>

                  {/* Listing form dialog (controlled) */}
                  <Dialog open={isDialogOpen} onOpenChange={(open) => { setIsDialogOpen(open); if (!open) setJustRegistered(false); }}>
                    <DialogContent className="sm:max-w-md rounded-2xl">
                      <DialogHeader><DialogTitle className="text-2xl font-display">{justRegistered ? "Space Reserved!" : "Set Up Your Vendor Listing"}</DialogTitle></DialogHeader>
                      {justRegistered && (
                        <div className="flex items-start gap-3 p-3 rounded-xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-sm text-green-700 dark:text-green-300">
                          <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                          <span>Your space is confirmed! Now let the community know what you're bringing.</span>
                        </div>
                      )}
                      <Form {...form}>
                        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 mt-4">
                          <FormField control={form.control} name="itemsDescription" render={({ field }) => (
                            <FormItem>
                              <FormLabel>Tell the community about your items</FormLabel>
                              <FormControl><Textarea placeholder="I'll be bringing handcrafted ceramic mugs..." className="min-h-[120px] rounded-xl resize-none" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                          <FormField control={form.control} name="imageUrl" render={({ field }) => (
                            <FormItem>
                              <FormLabel>Photo URL <span className="text-muted-foreground font-normal">(Optional — you can add more photos after posting)</span></FormLabel>
                              <FormControl><Input placeholder="https://..." className="rounded-xl" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                          <Button type="submit" className="w-full h-12 rounded-xl" disabled={isCreating} data-testid="button-submit-post">
                            {isCreating ? "Posting..." : "Share with Community"}
                          </Button>
                        </form>
                      </Form>
                    </DialogContent>
                  </Dialog>
                </>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              {applyCta}
              {!event.canceledAt && (
                <Button asChild variant="outline" className="rounded-xl gap-2" title="Sign in to claim this listing" data-testid="button-claim-listing-login">
                  <a href="/auth"><ShieldCheck className="w-4 h-4" />Claim this listing</a>
                </Button>
              )}
              <Button asChild variant="outline" className="rounded-xl" data-testid="button-login-to-attend">
                <a href="/auth">Login to mark attendance</a>
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Sticky Apply bar — mobile only, so the main action is always in reach */}
      {(showDirectApplyCta || showAuthApplyCta || showRegisterCta) && (
        <div className="fixed bottom-0 inset-x-0 z-40 border-t border-border bg-background/95 backdrop-blur px-4 py-3 md:hidden" data-testid="bar-apply-sticky">
          {renderApplyButton("w-full rounded-xl gap-2 h-11", "button-apply-sticky")}
        </div>
      )}

      {(event as any).documents?.length > 0 && (
        <section className="bg-card rounded-2xl border border-border/60 p-5 md:p-6 mb-8 shadow-sm">
          <h2 className="font-display font-semibold text-xl flex items-center gap-2 mb-4">
            <FileText className="w-5 h-5 text-primary" />Event Documents
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {(event as any).documents.map((document: any) => (
              <a
                key={document.id}
                href={document.downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-3 rounded-xl border border-border/60 p-4 hover:border-primary/50 hover:bg-primary/5 transition-colors"
              >
                <FileText className="w-5 h-5 text-primary shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold text-sm truncate">{document.title || document.fileName}</p>
                  <p className="text-xs text-muted-foreground truncate">{document.fileName}</p>
                </div>
              </a>
            ))}
          </div>
        </section>
      )}

      {/* Content Tabs */}
      <Tabs defaultValue="vendors" className="space-y-6">
        <TabsList className="bg-muted/50 p-1 rounded-xl h-12 flex-wrap gap-1">
          <TabsTrigger value="vendors" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            Vendors <Badge variant="secondary" className="ml-2 text-xs">{posts?.length || 0}</Badge>
          </TabsTrigger>
          <TabsTrigger value="gallery" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm">Gallery</TabsTrigger>
          {(hasVendorSpaces || (canManageEvent && (registrations || []).some((r: any) => r.status === 'intent_pending'))) && (
            <TabsTrigger value="spaces" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Package className="w-4 h-4 mr-1.5" />Vendor Spaces
              {/* Spots taken, not a payment signal: the badge counts
                  confirmed (paid or approved) spaces. */}
              <Badge variant="secondary" className="ml-2 text-xs">{(registrations || []).filter((r: any) => r.status === 'paid' || r.status === 'approved').length}</Badge>
            </TabsTrigger>
          )}
          {hasEventMap && (
            <TabsTrigger value="map" className="rounded-lg px-5 h-10 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Map className="w-4 h-4 mr-1.5" />Layout Map
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="vendors" className="mt-0">
          {/* Add Vendor button — event owners only */}
          {canManageEvent && (
            <div className="flex justify-end mb-4">
              <Button
                size="sm"
                className="rounded-xl gap-2 bg-gradient-to-r from-primary to-amber-500"
                onClick={() => setAddVendorOpen(true)}
                data-testid="button-add-vendor"
              >
                <PlusCircle className="w-4 h-4" />Add Vendor
              </Button>
            </div>
          )}

          {/* Add Vendor Dialog */}
          <Dialog open={addVendorOpen} onOpenChange={(v) => {
            setAddVendorOpen(v);
            if (!v) {
              setAddVendorName(""); setAddVendorDesc(""); setAddVendorEmail("");
              setEmailLookup(null); setSendVendorNotif(false);
              setSelectedProUser(null); setProUserResults([]); setShowProDropdown(false);
            }
          }}>
            <DialogContent className="sm:max-w-md rounded-2xl">
              <DialogHeader>
                <DialogTitle className="text-xl font-display">Add a Vendor</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 mt-2">
                {/* Vendor Name with pro-user autocomplete */}
                <div>
                  <label className="text-sm font-semibold text-foreground mb-1.5 block">Vendor Name <span className="text-destructive">*</span></label>
                  {selectedProUser ? (
                    <div className="flex items-center gap-3 p-3 rounded-xl border-2 border-primary bg-primary/5">
                      <div className="w-9 h-9 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
                        <Crown className="w-4 h-4 text-primary" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm text-foreground">{selectedProUser.businessName || selectedProUser.name}</p>
                        <p className="text-xs text-muted-foreground">{selectedProUser.name}{selectedProUser.zip ? ` · ${selectedProUser.zip}` : ""}</p>
                      </div>
                      <button
                        onClick={() => { setSelectedProUser(null); setAddVendorName(""); setProUserResults([]); }}
                        className="text-muted-foreground hover:text-destructive transition-colors shrink-0"
                        aria-label={`Remove selected vendor ${selectedProUser.businessName || selectedProUser.name}`}
                        title="Remove selected vendor"
                        data-testid="button-clear-pro-user"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Input
                        value={addVendorName}
                        onChange={e => { setAddVendorName(e.target.value); setShowProDropdown(false); }}
                        placeholder="e.g. Sunshine Candle Co."
                        data-testid="input-vendor-name"
                        autoComplete="off"
                      />
                      {proUserSearching && (
                        <div className="absolute right-3 top-1/2 -translate-y-1/2">
                          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                        </div>
                      )}
                      {showProDropdown && proUserResults.length > 0 && (
                        <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover border border-border rounded-xl shadow-lg overflow-hidden">
                          <p className="text-[10px] font-semibold text-muted-foreground px-3 pt-2 pb-1 uppercase tracking-wide">Pro Members</p>
                          {proUserResults.map(u => (
                            <button
                              key={u.id}
                              className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-muted/60 transition-colors text-left"
                              onClick={() => {
                                setSelectedProUser(u);
                                setAddVendorName(u.businessName || u.name);
                                setShowProDropdown(false);
                              }}
                              data-testid={`pro-user-option-${u.id}`}
                            >
                              <div className="w-8 h-8 rounded-lg bg-primary/15 flex items-center justify-center shrink-0">
                                <Crown className="w-3.5 h-3.5 text-primary" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-foreground truncate">{u.businessName || u.name}</p>
                                <p className="text-xs text-muted-foreground">{u.name}{u.zip ? ` · ${u.zip}` : ""}</p>
                              </div>
                              <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-primary/40 text-primary shrink-0">Pro</Badge>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* If a pro user is selected, show registration info instead of the manual fields */}
                {selectedProUser ? (
                  <div className="p-3 rounded-xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
                    <p className="text-sm font-medium text-green-800 dark:text-green-300 flex items-center gap-1.5">
                      <CheckCircle className="w-4 h-4 shrink-0" />Full vendor registration
                    </p>
                    <p className="text-xs text-green-700 dark:text-green-400 mt-1">
                      This will register them as a vendor on this event — they'll be able to post items and photos immediately, and will receive a notification.
                    </p>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="text-sm font-semibold text-foreground mb-1.5 block">Description <span className="text-xs text-muted-foreground font-normal">(optional)</span></label>
                      <Textarea
                        value={addVendorDesc}
                        onChange={e => setAddVendorDesc(e.target.value)}
                        placeholder="What will this vendor be selling?"
                        rows={2}
                        data-testid="input-vendor-desc"
                      />
                    </div>
                    <div>
                      <label className="text-sm font-semibold text-foreground mb-1.5 block">Email <span className="text-xs text-muted-foreground font-normal">(optional)</span></label>
                      <Input
                        type="email"
                        value={addVendorEmail}
                        onChange={e => { setAddVendorEmail(e.target.value); setEmailLookup(null); setSendVendorNotif(false); }}
                        onBlur={e => lookupEmail(e.target.value)}
                        placeholder="vendor@example.com"
                        data-testid="input-vendor-email"
                      />
                      {emailLooking && <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />Looking up email…</p>}
                      {emailLookup?.found && (
                        <div className="mt-3 p-3 rounded-xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
                          <p className="text-sm font-medium text-green-800 dark:text-green-300 flex items-center gap-1.5">
                            <CheckCircle className="w-4 h-4 shrink-0" />Registered user: <span className="font-bold">{emailLookup.userName}</span>
                          </p>
                          <p className="text-xs text-green-700 dark:text-green-400 mt-2 mb-2">Send them a push notification with a verification code?</p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => setSendVendorNotif(true)}
                              className={`flex-1 text-xs font-semibold py-1.5 rounded-lg border transition-colors ${sendVendorNotif ? 'bg-green-600 text-white border-green-600' : 'bg-white dark:bg-gray-800 border-green-300 dark:border-green-700 text-green-700 dark:text-green-300 hover:bg-green-50 dark:hover:bg-green-900/30'}`}
                              data-testid="button-send-notif-yes"
                            >Yes, send code</button>
                            <button
                              onClick={() => setSendVendorNotif(false)}
                              className={`flex-1 text-xs font-semibold py-1.5 rounded-lg border transition-colors ${!sendVendorNotif ? 'bg-gray-200 dark:bg-gray-700 text-foreground border-gray-300 dark:border-gray-600' : 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-600 text-muted-foreground hover:bg-gray-50'}`}
                              data-testid="button-send-notif-no"
                            >No thanks</button>
                          </div>
                        </div>
                      )}
                      {emailLookup && !emailLookup.found && addVendorEmail.trim() && (
                        <p className="text-xs text-muted-foreground mt-1">No registered user found for this email.</p>
                      )}
                    </div>
                  </>
                )}

                <div className="flex gap-3 pt-1">
                  <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setAddVendorOpen(false)}>Cancel</Button>
                  <Button
                    className="flex-1 rounded-xl bg-gradient-to-r from-primary to-amber-500"
                    disabled={!addVendorName.trim() || addVendorEntry.isPending || registerVendorByOwner.isPending}
                    onClick={() => {
                      if (selectedProUser) {
                        registerVendorByOwner.mutate(selectedProUser.id);
                      } else {
                        addVendorEntry.mutate({
                          name: addVendorName,
                          description: addVendorDesc || undefined,
                          email: addVendorEmail || undefined,
                          matchedUserId: emailLookup?.found ? emailLookup.userId : undefined,
                          sendNotification: sendVendorNotif,
                        });
                      }
                    }}
                    data-testid="button-confirm-add-vendor"
                  >
                    {(addVendorEntry.isPending || registerVendorByOwner.isPending)
                      ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Adding…</>
                      : selectedProUser ? "Register Vendor" : "Add Vendor"
                    }
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          {isLoadingPosts || isLoadingEntries ? (
            <div className="py-12 flex justify-center"><Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /></div>
          ) : (posts?.length === 0 && (!vendorEntries || vendorEntries.length === 0)) ? (
            <div className="bg-card border border-dashed border-border rounded-2xl p-12 text-center">
              <Package className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
              <h3 className="text-lg font-medium mb-2">No vendors listed yet</h3>
              <p className="text-muted-foreground">Be the first to share what you're bringing!</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Owner-added vendor entries */}
              {(vendorEntries || []).map((entry: any) => (
                <div key={`entry-${entry.id}`} className="bg-card p-5 rounded-2xl border border-border/50 shadow-sm relative" data-testid={`vendor-entry-${entry.id}`}>
                  <div className="flex items-start gap-3">
                    <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-amber-100 to-orange-100 dark:from-amber-900/30 dark:to-orange-900/30 flex items-center justify-center shrink-0 border border-amber-200 dark:border-amber-800">
                      <Store className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-semibold text-foreground">{entry.name}</h4>
                        <Badge variant="outline" className="text-[10px] px-2 py-0 border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400">Added by owner</Badge>
                      </div>
                      {entry.description && <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{entry.description}</p>}
                      {canManageEvent && entry.email && (
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1"><Mail className="w-3 h-3" />{entry.email}</p>
                      )}
                      {canManageEvent && entry.verificationCode && (
                        <p className="text-xs mt-1 font-mono bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded text-amber-800 dark:text-amber-300 inline-flex items-center gap-1">
                          <Key className="w-3 h-3" />Code: {entry.verificationCode}
                        </p>
                      )}
                    </div>
                    {canManageEvent && (
                      <button
                        onClick={() => removeVendorEntry.mutate(entry.id)}
                        disabled={removeVendorEntry.isPending}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0"
                        aria-label={`Remove vendor ${entry.name}`}
                        title="Remove vendor"
                        data-testid={`button-remove-entry-${entry.id}`}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {posts?.map((post: any) => {
                const isMyPost = post.vendorId === user?.id;
                const postImages: string[] = post.imageUrls || [];
                const allImages: string[] = [
                  ...(post.imageUrl ? [post.imageUrl] : []),
                  ...postImages.filter((u: string) => u !== post.imageUrl),
                ];
                return (
                  <div key={post.id} className="bg-card p-6 rounded-2xl border border-border/50 shadow-sm hover:shadow-md transition-shadow relative" data-testid={`vendor-post-${post.id}`}>
                    {/* Pro badge */}
                    {post.isVendorPro && (
                      <div className="absolute top-4 right-4">
                        <Badge className="bg-gradient-to-r from-blue-500 to-cyan-500 text-white text-xs gap-1 border-0">
                          <Crown className="w-3 h-3" />Vendor Pro
                        </Badge>
                      </div>
                    )}
                    <div className="flex items-center gap-4 mb-4">
                      <Avatar className="w-12 h-12 border-2 border-primary/10">
                        <AvatarImage src={post.vendorAvatar || ""} />
                        <AvatarFallback className="bg-secondary text-secondary-foreground"><User className="w-5 h-5" /></AvatarFallback>
                      </Avatar>
                      <div>
                        <div className="flex items-center gap-2 pr-20">
                          <h4 className="font-semibold text-foreground text-lg">{post.vendorName || "Anonymous Vendor"}</h4>
                          {(post as any).vendorWebsiteUrl && (
                            <a
                              href={normalizeUrl((post as any).vendorWebsiteUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shrink-0"
                              aria-label={`Visit ${post.vendorName || "vendor"}'s website`}
                              title="Visit vendor's website"
                              data-testid={`link-vendor-website-${post.id}`}
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                        {post.createdAt && <p className="text-xs text-muted-foreground">{format(new Date(post.createdAt), 'MMM d, h:mm a')}</p>}
                      </div>
                    </div>

                    {/* Images grid */}
                    {allImages.length > 0 && (
                      <div className={`mb-4 grid gap-2 ${allImages.length === 1 ? 'grid-cols-1' : allImages.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                        {allImages.map((imgUrl, idx) => (
                          <div key={idx} className="relative rounded-xl overflow-hidden aspect-square group">
                            <button
                              className="w-full h-full block focus:outline-none"
                              onClick={() => setLightbox({ images: allImages, index: idx })}
                              aria-label={`View photo ${idx + 1} from ${post.vendorName || "vendor"} full size`}
                              title="View full size"
                            >
                              <img src={imgUrl} alt={`Vendor photo ${idx + 1}`} className="w-full h-full object-cover transition-transform group-hover:scale-105" />
                            </button>
                            {isMyPost && (
                              <button
                                onClick={() => handleRemovePhoto(postImages.indexOf(imgUrl))}
                                className="absolute top-1 right-1 w-6 h-6 bg-black/70 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 transition-opacity z-10"
                                aria-label={`Remove photo ${idx + 1} from ${post.vendorName || "vendor"}`}
                                title="Remove photo"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {post.itemsDescription && (
                      <div className="bg-muted/50 p-4 rounded-xl text-foreground text-sm leading-relaxed">{post.itemsDescription}</div>
                    )}

                    {/* Catalog-assigned items */}
                    {(post as any).catalogAssignments?.length > 0 && (
                      <div className="mt-3">
                        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Products Available</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(() => {
                            const productImages: string[] = (post as any).catalogAssignments
                              .map((a: any) => a.item?.imageUrl)
                              .filter(Boolean);
                            return (post as any).catalogAssignments.map((a: any, aIdx: number) => {
                              const imgIndex = productImages.indexOf(a.item?.imageUrl);
                              return (
                                <div key={a.id} className="flex items-center gap-3 p-3 bg-background border border-border/40 rounded-xl" data-testid={`catalog-assignment-${a.id}`}>
                                  {a.item?.imageUrl ? (
                                    <button
                                      className="w-10 h-10 rounded-lg overflow-hidden shrink-0 focus:outline-none focus:ring-2 focus:ring-primary hover:opacity-80 transition-opacity"
                                      onClick={() => setLightbox({ images: productImages, index: imgIndex >= 0 ? imgIndex : 0 })}
                                      aria-label={`View ${a.item.itemName} photo full size`}
                                      title="View full size"
                                    >
                                      <img src={a.item.imageUrl} alt={a.item.itemName} className="w-full h-full object-cover" />
                                    </button>
                                  ) : (
                                    <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center shrink-0">
                                      <Package className="w-4 h-4 text-muted-foreground" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <p className="font-medium text-sm truncate">{a.item?.itemName}</p>
                                    <p className="text-xs text-muted-foreground">
                                      ${(a.item?.priceCents / 100).toFixed(2)} · Qty: {a.quantityAssigned}
                                    </p>
                                  </div>
                                </div>
                              );
                            });
                          })()}
                        </div>
                      </div>
                    )}

                    {/* Photo management for own post */}
                    {isMyPost && (
                      <div className="mt-4 flex items-center gap-2">
                        {allImages.length < maxPhotos && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="rounded-xl gap-1.5 h-8 text-xs"
                            onClick={() => setAddPhotoDialogOpen(true)}
                            data-testid="button-add-photo"
                          >
                            <PlusCircle className="w-3.5 h-3.5" />Add Photo
                          </Button>
                        )}
                        <span className="text-xs text-muted-foreground">{allImages.length}/{maxPhotos} photos</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="gallery" className="mt-0">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {(() => {
              const galleryItems = posts?.flatMap((post: any) => {
                const postImages: string[] = post.imageUrls || [];
                const allImages: string[] = [
                  ...(post.imageUrl ? [post.imageUrl] : []),
                  ...postImages.filter((u: string) => u !== post.imageUrl),
                ];
                return allImages.map((imgUrl, idx) => ({ imgUrl, post, idx }));
              }) ?? [];
              const allGalleryUrls = galleryItems.map((g: any) => g.imgUrl);
              return galleryItems.map(({ imgUrl, post, idx }: any) => (
                <button
                  key={`gallery-${post.id}-${idx}`}
                  className="group relative aspect-square rounded-2xl overflow-hidden border border-border/50 bg-muted focus:outline-none w-full"
                  onClick={() => setLightbox({ images: allGalleryUrls, index: allGalleryUrls.indexOf(imgUrl) })}
                  aria-label={`View photo ${idx + 1} from ${post.vendorName || "vendor"} full size`}
                  title="View full size"
                >
                  <img src={imgUrl} alt={post.vendorName || "Vendor item"} className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-end p-4">
                    <p className="text-white text-sm font-medium line-clamp-1">{post.vendorName}</p>
                    <p className="text-white/80 text-xs line-clamp-2 mt-1">{post.itemsDescription}</p>
                  </div>
                </button>
              ));
            })()}
            {(!posts || posts.flatMap((p: any) => {
              const imgs: string[] = p.imageUrls || [];
              return [p.imageUrl, ...imgs].filter(Boolean);
            }).length === 0) && (
              <div className="col-span-full py-20 text-center bg-card border border-dashed border-border rounded-2xl">
                <ImageIcon className="w-10 h-10 mx-auto mb-3 opacity-40 text-muted-foreground" />
                <p className="text-muted-foreground">No item photos shared yet.</p>
              </div>
            )}
          </div>
        </TabsContent>

        {(hasVendorSpaces || (canManageEvent && (registrations || []).some((r: any) => r.status === 'intent_pending'))) && (
          <TabsContent value="spaces" className="mt-0">
            <div className="space-y-6">
              {/* Pending Requests — vending intents + form applications */}
              {canManageEvent && (registrations || []).some((r: any) => r.status === 'awaiting_approval' || r.status === 'intent_pending') && (
                <div>
                  <h3 className="text-base font-semibold mb-3 flex items-center gap-2">
                    <Clock3 className="w-4 h-4 text-amber-500" />Pending Requests
                    <Badge variant="secondary" className="text-xs">{(registrations || []).filter((r: any) => r.status === 'awaiting_approval' || r.status === 'intent_pending').length}</Badge>
                  </h3>
                  <div className="space-y-3">
                    {(registrations || []).filter((r: any) => r.status === 'awaiting_approval' || r.status === 'intent_pending').map((r: any) => (
                      <div key={r.id} className="flex items-center gap-4 p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-2xl" data-testid={`application-${r.id}`}>
                        <Avatar className="w-10 h-10"><AvatarImage src={r.vendorAvatar || ""} /><AvatarFallback><User className="w-4 h-4" /></AvatarFallback></Avatar>
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold truncate">{r.vendorName || "Vendor"}</p>
                          <div className="flex items-center gap-2 mt-0.5">
                            {r.status === 'intent_pending' ? (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-primary/40 text-primary gap-1"><Store className="w-2.5 h-2.5" />Vending Intent</Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-400/60 text-amber-600 gap-1"><ClipboardList className="w-2.5 h-2.5" />Application</Badge>
                            )}
                            {r.isPro && <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-blue-300 text-blue-600 gap-1"><Crown className="w-2.5 h-2.5" />Pro</Badge>}
                            <p className="text-xs text-muted-foreground">{format(new Date(r.createdAt), 'MMM d, h:mm a')}</p>
                          </div>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <Button
                            size="sm"
                            variant="outline"
                            className="rounded-xl gap-1.5 h-8 text-xs border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                            onClick={() => rejectApplication.mutate(r.id)}
                            disabled={rejectApplication.isPending}
                            data-testid={`button-reject-${r.id}`}
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />Decline
                          </Button>
                          <Button
                            size="sm"
                            className="rounded-xl gap-1.5 h-8 text-xs bg-green-600 hover:bg-green-700"
                            onClick={() => approveApplication.mutate(r.id)}
                            disabled={approveApplication.isPending}
                            data-testid={`button-approve-${r.id}`}
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />Approve
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Confirmed registrations — applicant privacy (Fix 17):
                  names render only for the organizer/admin or when the
                  organizer opted into public applicant names; amounts
                  and payment-status badges never render for other viewers. */}
              <div>
                {canManageEvent && isFormReg && <h3 className="text-base font-semibold mb-3">Confirmed Vendors</h3>}
                {(registrations || []).filter((r: any) => r.status !== 'awaiting_approval' && r.status !== 'intent_pending').length === 0 ? (
                  <div className="text-center py-12 bg-card rounded-2xl border border-dashed">
                    <Package className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p className="text-muted-foreground">No vendors registered yet.</p>
                  </div>
                ) : !(canManageEvent || (event as any).showApplicantsPublic === true) ? (
                  <div className="text-center py-12 bg-card rounded-2xl border border-dashed">
                    <Package className="w-10 h-10 mx-auto mb-3 opacity-40" />
                    <p className="text-muted-foreground">{(registrations || []).filter((r: any) => r.status !== 'awaiting_approval' && r.status !== 'intent_pending').length} vendors registered. Applicant names are private to the organizer.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(registrations || []).filter((r: any) => r.status !== 'awaiting_approval' && r.status !== 'intent_pending').map((r: any) => (
                      <div key={r.id} className="flex items-center gap-4 p-4 bg-card rounded-2xl border border-border/50 shadow-sm" data-testid={`registration-${r.id}`}>
                        <Avatar className="w-10 h-10"><AvatarImage src={r.vendorAvatar || ""} /><AvatarFallback><User className="w-4 h-4" /></AvatarFallback></Avatar>
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold truncate">{r.vendorName || "Vendor"}</p>
                          {r.spotName && <p className="text-sm text-muted-foreground">Spot: {r.spotName}</p>}
                        </div>
                        {canManageEvent && (
                          <>
                            <div className="text-right shrink-0">
                              {r.amountCents > 0 && <p className="text-sm font-medium">${(r.amountCents / 100).toFixed(2)}</p>}
                            </div>
                            <Badge
                              variant={r.status === 'paid' || r.status === 'approved' ? 'default' : r.status === 'rejected' ? 'destructive' : r.status === 'canceled' ? 'destructive' : 'outline'}
                              className={r.status === 'paid' || r.status === 'approved' ? 'bg-green-500' : ''}
                            >
                              {r.status === 'paid' ? 'Paid' : r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Declined' : r.status === 'canceled' ? 'Canceled' : r.status}
                            </Badge>
                          </>
                        )}
                        {r.isPro && <Badge variant="outline" className="text-blue-600 border-blue-300 text-xs gap-1"><Crown className="w-3 h-3" />Pro</Badge>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </TabsContent>
        )}

        {hasEventMap && (
          <TabsContent value="map" className="mt-0">
            <div className="bg-card rounded-2xl border border-border/50 p-6">
              <h3 className="font-bold text-lg mb-4">Vendor Layout Map</h3>
              <EventMapEditor eventId={eventId} readOnly={true} registrations={registrations || []} />
            </div>
          </TabsContent>
        )}
      </Tabs>

      {/* I'm Vending Here — confirmation dialog */}
      <Dialog open={intentDialogOpen} onOpenChange={setIntentDialogOpen}>
        <DialogContent className="sm:max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-display flex items-center gap-2">
              <Store className="w-5 h-5 text-primary" />I'm Vending Here
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-1">
            <p className="text-sm text-muted-foreground">
              Let <strong>{event.title}</strong>'s organizer know you plan to vend at this event. They'll be notified and can approve your listing.
            </p>
            {(profile?.businessName || user?.name) && (
              <div className="flex items-center gap-3 bg-muted/60 rounded-xl px-4 py-3">
                <Store className="w-4 h-4 text-muted-foreground shrink-0" />
                <div>
                  <p className="text-xs text-muted-foreground">You'll appear as</p>
                  <p className="text-sm font-semibold">{profile?.businessName || user?.name}</p>
                </div>
              </div>
            )}
            <div className="flex gap-3 pt-1">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setIntentDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                className="flex-1 rounded-xl gap-2"
                disabled={isDeclaring}
                onClick={() => { declareIntent(); setIntentDialogOpen(false); }}
                data-testid="button-confirm-intent"
              >
                {isDeclaring ? <Loader2 className="w-4 h-4 animate-spin" /> : <Store className="w-4 h-4" />}
                Confirm
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Register via Email — copy prompt dialog */}
      <Dialog open={emailCopyOpen} onOpenChange={(o) => { setEmailCopyOpen(o); if (!o) setEmailCopied(false); }}>
        <DialogContent className="sm:max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-display flex items-center gap-2">
              <Mail className="w-5 h-5 text-primary" />Register via Email
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-1">
            <p className="text-sm text-muted-foreground">
              This event accepts vendor applications by email. Copy the address below and send your application directly to the organizer.
            </p>
            <div className="flex items-center gap-2 bg-muted rounded-xl px-4 py-3">
              <Mail className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="flex-1 text-sm font-medium break-all select-all" data-testid="text-owner-email">{regUrl}</span>
              <button
                type="button"
                data-testid="button-copy-email"
                className="shrink-0 p-1.5 rounded-lg hover:bg-background transition-colors"
                aria-label={emailCopied ? "Email address copied" : "Copy email address"}
                onClick={() => {
                  if (regUrl) {
                    navigator.clipboard.writeText(regUrl).then(() => {
                      setEmailCopied(true);
                      setTimeout(() => setEmailCopied(false), 2500);
                    });
                  }
                }}
              >
                {emailCopied ? <CheckCircle className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
              </button>
            </div>
            {emailCopied && (
              <p className="text-xs text-green-600 text-center font-medium" data-testid="text-email-copied">Email address copied!</p>
            )}
            <Button
              className="w-full rounded-xl gap-2"
              onClick={() => {
                if (regUrl) {
                  navigator.clipboard.writeText(regUrl).then(() => {
                    setEmailCopied(true);
                    setTimeout(() => setEmailCopied(false), 2500);
                  });
                }
              }}
              data-testid="button-copy-email-main"
            >
              <Copy className="w-4 h-4" />{emailCopied ? "Copied!" : "Copy Email Address"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Phone Registration Dialog */}
      <Dialog open={phoneCopyOpen} onOpenChange={(o) => { setPhoneCopyOpen(o); if (!o) setPhoneCopied(false); }}>
        <DialogContent className="sm:max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-display flex items-center gap-2">
              <Phone className="w-5 h-5 text-primary" />Register via Phone
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-1">
            <p className="text-sm text-muted-foreground">
              This event accepts vendor applications by phone. Call or text the number below to apply for a space.
            </p>
            <div className="flex items-center gap-2 bg-muted rounded-xl px-4 py-3">
              <Phone className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="flex-1 text-sm font-medium select-all" data-testid="text-owner-phone">{regUrl}</span>
              <button
                type="button"
                data-testid="button-copy-phone"
                className="shrink-0 p-1.5 rounded-lg hover:bg-background transition-colors"
                aria-label={phoneCopied ? "Phone number copied" : "Copy phone number"}
                onClick={() => {
                  if (regUrl) {
                    navigator.clipboard.writeText(regUrl).then(() => {
                      setPhoneCopied(true);
                      setTimeout(() => setPhoneCopied(false), 2500);
                    });
                  }
                }}
              >
                {phoneCopied ? <CheckCircle className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
              </button>
            </div>
            {phoneCopied && (
              <p className="text-xs text-green-600 text-center font-medium">Phone number copied!</p>
            )}
            <div className="flex gap-2">
              <Button
                className="flex-1 rounded-xl gap-2"
                onClick={() => { if (regUrl) window.location.href = `tel:${regUrl.replace(/\s/g, '')}`; }}
                data-testid="button-call-phone"
              >
                <Phone className="w-4 h-4" />Call
              </Button>
              <Button
                variant="outline"
                className="flex-1 rounded-xl gap-2"
                onClick={() => { if (regUrl) window.location.href = `sms:${regUrl.replace(/\s/g, '')}`; }}
                data-testid="button-text-phone"
              >
                <Copy className="w-4 h-4" />Text
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Apply for Space Dialog (form-based events) */}
      <Dialog open={applyDialogOpen} onOpenChange={setApplyDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-display flex items-center gap-2">
              <ClipboardList className="w-5 h-5 text-primary" />Apply for a Vendor Space
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-1">
            <div className="bg-muted/60 rounded-xl p-4 space-y-2">
              <p className="text-sm font-medium">Step 1 — Complete the application form</p>
              <p className="text-sm text-muted-foreground">The event organizer requires all vendors to fill out an application form before registering.</p>
              <Button
                variant="outline"
                className="w-full rounded-xl gap-2 mt-1"
                onClick={() => window.open(regUrl!, '_blank')}
                data-testid="button-open-application-form"
              >
                <ExternalLink className="w-4 h-4" />Open Application Form
              </Button>
            </div>
            <div className="bg-muted/60 rounded-xl p-4 space-y-2">
              <p className="text-sm font-medium">Step 2 — Submit your application on VendorGrid</p>
              <p className="text-sm text-muted-foreground">Once you've completed the form, click below. The event owner will review and approve your application.</p>
            </div>
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setApplyDialogOpen(false)}>Cancel</Button>
              <Button
                className="flex-1 rounded-xl gap-2"
                onClick={() => registerSpace({}, { onSuccess: () => { setApplyDialogOpen(false); } })}
                disabled={isRegistering}
                data-testid="button-submit-application"
              >
                {isRegistering ? <><Loader2 className="w-4 h-4 animate-spin" />Submitting...</> : <><CheckCircle className="w-4 h-4" />I've Completed the Form</>}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Image Lightbox */}
      {lightbox && (
        <Dialog open onOpenChange={() => setLightbox(null)}>
          <DialogContent className="max-w-screen-lg w-full p-0 bg-black/95 border-0 rounded-2xl overflow-hidden" aria-label="Image viewer">
            <button
              onClick={() => setLightbox(null)}
              className="absolute top-3 right-3 z-50 w-9 h-9 rounded-full bg-black/60 flex items-center justify-center text-white hover:bg-black/80 transition-colors"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
            {/* Prev */}
            {lightbox.images.length > 1 && (
              <button
                onClick={() => setLightbox(lb => lb && { ...lb, index: (lb.index - 1 + lb.images.length) % lb.images.length })}
                className="absolute left-3 top-1/2 -translate-y-1/2 z-50 w-10 h-10 rounded-full bg-black/60 flex items-center justify-center text-white hover:bg-black/80 transition-colors"
                aria-label="Previous photo"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
            )}
            {/* Next */}
            {lightbox.images.length > 1 && (
              <button
                onClick={() => setLightbox(lb => lb && { ...lb, index: (lb.index + 1) % lb.images.length })}
                className="absolute right-3 top-1/2 -translate-y-1/2 z-50 w-10 h-10 rounded-full bg-black/60 flex items-center justify-center text-white hover:bg-black/80 transition-colors"
                aria-label="Next photo"
              >
                <ChevronRight className="w-6 h-6" />
              </button>
            )}
            <img
              src={lightbox.images[lightbox.index]}
              alt={`Photo ${lightbox.index + 1} of ${lightbox.images.length}`}
              className="w-full max-h-[85vh] object-contain"
            />
            {lightbox.images.length > 1 && (
              <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-1.5">
                {lightbox.images.map((_, i) => (
                  <button
                    key={i}
                    onClick={() => setLightbox(lb => lb && { ...lb, index: i })}
                    className={`w-2 h-2 rounded-full transition-colors ${i === lightbox.index ? 'bg-white' : 'bg-white/40 hover:bg-white/70'}`}
                    aria-label={`Go to photo ${i + 1}`}
                  />
                ))}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}

      {/* Add Photo Dialog */}
      <Dialog open={addPhotoDialogOpen} onOpenChange={open => { setAddPhotoDialogOpen(open); if (!open) setAddPhotoUrl(""); }}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader><DialogTitle className="text-xl font-display">Add a Photo</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{allImages_count()} of {maxPhotos} photos used.</p>
          <div className="space-y-3 mt-2">
            <ImageUpload
              value={addPhotoUrl}
              onChange={setAddPhotoUrl}
              data-testid="input-photo-url"
            />
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => { setAddPhotoDialogOpen(false); setAddPhotoUrl(""); }}>Cancel</Button>
              <Button
                className="flex-1 rounded-xl"
                disabled={!addPhotoUrl.trim() || isUpdatingImages}
                onClick={handleAddPhoto}
                data-testid="button-confirm-add-photo"
              >
                {isUpdatingImages ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving...</> : "Add Photo"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );

  function allImages_count() {
    if (!myPost) return 0;
    const postImages: string[] = myPost.imageUrls || [];
    const all: string[] = [...(myPost.imageUrl ? [myPost.imageUrl] : []), ...postImages.filter((u: string) => u !== myPost.imageUrl)];
    return all.length;
  }
}
