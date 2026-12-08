/**
 * TypeScript interfaces matching the MedHelpSpace Supabase schema.
 * Replace with `supabase gen types typescript` output once the project is created.
 */

// ── Enums ────────────────────────────────────────────────────────────────────

export type UserRole =
  | "super_admin"
  | "content_admin"
  | "support_admin"
  | "billing_admin"
  | "member";

export type AdminLocale = "pt-BR" | "en";

export type ThemePreference = "light" | "dark" | "system";

export type PageType =
  | "plain-content"
  | "text-lesson"
  | "audio-lesson"
  | "h5p-quiz"
  | "blurb-nav-hub"
  | "navigation-toggle";

export type PageStatus = "publish" | "draft";

export type PageView =
  | "hub"
  | "quiz"
  | "resumos"
  | "formula"
  | "simulados"
  | "flashcards"
  | "audiocards"
  | "memorecards"
  | "revalida-up";

export type NavLayout = "cards" | "list";

// ── Core tables ──────────────────────────────────────────────────────────────

export interface Cohort {
  id: number;
  slug: string;                  // e.g. "revalida-2027-1"
  name: string;                  // e.g. "Revalida 2027.1" — display name
  test_date: string;             // ISO date "YYYY-MM-DD" — internal planning anchor; may be a guess
  date_confirmed: boolean;       // true once the exam board has actually announced test_date
  membership_starts_at: string;  // ISO timestamptz
  membership_ends_at: string;    // ISO timestamptz
}

// A saleable cohort, shaped for the storefront/checkout. Built from the cohorts
// catalog columns (price_cents, is_for_sale, display_order, sale_ends_at) by
// lib/queries/cohort-products.ts.
/** The instalment headline of a product card, ready to render. */
export interface ProductInstallment {
  count: number;
  installmentCents: number;
  /** count × instalment as PagBank charges it (interest included). */
  totalCents: number;
  /** True when the value was typed in the admin instead of read from PagBank. */
  manual: boolean;
  /** The whole headline ("12x de R$ 196,20") and its three parts around the instalment value. */
  headline: string;
  headlineBefore: string;
  headlineValue: string;
  headlineAfter: string;
  /** The line under it ("ou R$ 1.897,00 à vista"). */
  below: string;
  /** Optional third line (e.g. the total with interest); null = none. */
  total: string | null;
}

export interface CohortProduct {
  // The TURMA of the first (or only) edition: orders.cohort_id and the membership are keyed on it.
  id: number;
  slug: string;
  name: string;
  // The catalog row (revalida_products) this purchase is recorded under. Absent only in mock mode.
  productId?: number | null;
  productKind?: "revalida" | "revalida_plus" | "medhelp_60d";
  // MedHelp 60D independente only: the commercial moment at the time this was read (lib/catalog/medhelp60-moment.ts).
  // accessScheduled = the buyer waits for the opening ("Acesso programado"); false = immediate access.
  medhelp60?: { moment: "pre_venda" | "lancamento" | "regular"; accessScheduled: boolean } | null;
  // EFFECTIVE price — the promo/sale price when a sale is on, otherwise the base
  // price. This is what the whole payment path charges and what shows as the big
  // number, so a sale needs no logic change downstream.
  priceCents: number;
  priceLabel: string;       // formatted effective price, e.g. "R$ 2.990"
  // When a sale is on, these carry the original (pre-sale) base price so the card
  // can strike it through and show the savings. All null when not on sale.
  compareAtPriceCents: number | null;  // original base price, e.g. 399000
  compareAtPriceLabel: string | null;  // formatted original, e.g. "R$ 3.990"
  isOnSale: boolean;
  discountPercent: number | null;      // rounded % off, for the "-25%" badge
  savingsLabel: string | null;         // "Economize R$ 1.000"
  // Campaign name shown on the price while the sale is on ("BLACK FRIDAY"); null = a plain
  // sale (struck price + "−25%"), or no sale.
  saleBadgeLabel: string | null;
  saleEndsAt: string | null;           // EXCLUSIVE end of the sale window (ISO), null = open-ended
  // ── Set only when the store reads the PRODUCT catalog (site_settings.catalog_source = 'produtos') ──
  // The regular price, also when the product hides the struck-through price (compareAtPriceCents null).
  regularPriceCents?: number;
  // The discount as worded by the campaign ("30% OFF"); null when the product hides the percentage.
  discountText?: string | null;
  campaignNote?: string | null;
  tagline?: string | null;
  // The product's own commercial texts (Karina 2026-11-29). Empty = the card's shared / computed text.
  description?: string | null;
  accessText?: string | null;      // "Acesso até a data da prova de 2027.2"
  sixtyDayLines?: string[];        // MedHelp 60D line(s) written for this product; [] = the computed line
  priceNote?: string | null;       // complementary text under the price
  ctaText?: string | null;         // buy-button text
  // The instalment as the HEADLINE of the price block ("12x de R$ 196,20", the price right below).
  // Null/absent = the price leads, as always: the product is not set to 'parcelado', or no instalment
  // value is known for the price in force (never a guessed number). lib/catalog/installments-shared.ts.
  installment?: ProductInstallment | null;
  // How many instalments the product's headline names (set whenever it is 'parcelado', value known or not):
  // the checkout shows that same plan from its own live PagBank ladder.
  headlineInstallments?: number | null;
  // The turma(s) contracted. `id`/`slug`/`name` above are the PRODUCT's (id = the first turma's id).
  firstEdition?: { cohortId: number; slug: string; name: string };
  secondEdition?: { cohortId: number; slug: string; name: string } | null;
  displayOrder: number;
  // testDate/unlock60dDate are the internal planning anchors — they exist even when
  // date_confirmed is false so downstream scheduling keeps working. Display code must
  // check dateConfirmed before rendering either as a countdown/date to a student.
  testDate: string | null;       // ISO date of the exam (cohorts.test_date); drives the countdown
  unlock60dDate: string | null;  // ISO date MedHelp 60D unlocks for this cohort (cohort_module_access)
  dateConfirmed: boolean;        // true once the exam board has actually announced testDate
}

export interface UserCohortMembership {
  user_id: string;               // auth.users.id (UUID)
  cohort_id: number;
  joined_at: string;             // ISO timestamptz
}

export interface ContentModule {
  id: number;
  slug: string;                  // e.g. "medhelp-60d"
  name: string;                  // e.g. "MedHelp 60D" — display name
  description: string | null;
  unlock_offset_days: number;    // days before test_date to unlock
}

export interface CohortModuleAccess {
  cohort_id: number;
  content_module_id: number;
  unlock_date: string;           // ISO date "YYYY-MM-DD"; trigger-maintained
}

export interface Specialty {
  id: number;
  slug: string;                  // e.g. "cardiologia"
  name: string;                  // e.g. "Cardiologia"
  emoji: string;                 // e.g. "🫀"
  display_order: number;
}

export interface Track {
  id: number;
  slug: string;                  // "medvoice" | "audiocards" | "flashcards"
  name: string;
}

// ── Content tables ───────────────────────────────────────────────────────────

export interface Page {
  id: number;                    // same as WP post_id
  slug: string;
  title: string;
  type: PageType;
  status: PageStatus;
  parent_id: number | null;
  specialty_id: number | null;
  view: PageView | null;
  track_id: number | null;
  content_module_id: number | null;
  notes: string | null;
  wp_created_at: string;
  wp_modified_at: string;
}

export interface Lesson {
  id: number;
  page_id: number;
  position: number;
  title: string;
  body_html: string | null;
  audio_url: string | null;
  created_at: string;
}

export interface QuizQuestion {
  id: number;
  page_id: number;
  position: number;
  question: string;              // HTML — includes exam source ref in <h3>
  answers: QuizAnswer[];         // JSONB
  media_url: string | null;
  created_at: string;
}

export interface QuizAnswer {
  text: string;
  correct: boolean;
  feedback: string | null;
}

export interface FlashcardItem {
  id: number;
  page_id: number;
  group_position: number;        // slide index within CoursePresentation
  group_label: string | null;
  position: number;              // card index within the slide
  h5p_sub_id: string | null;
  text: string;                  // front / prompt
  answer: string;                // back / answer
  image_url: string | null;
  tip: string | null;
  created_at: string;
}

export interface PresentationSlide {
  id: number;
  page_id: number;
  position: number;
  layout: "text" | "image" | "text_with_image";
  content_html: string | null;
  image_url: string | null;
  caption: string | null;
  notes: string | null;
  created_at: string;
}

export interface NavItem {
  id: number;
  source_page_id: number;
  target_page_id: number | null;
  position: number;
  label: string;
  icon: string | null;
  group_label: string | null;
  layout: NavLayout;
}

export interface NavItemWithSlug extends NavItem {
  target_slug: string | null;
  target_view: PageView | null;
  target_track_id: number | null;
}

// ── User / auth ──────────────────────────────────────────────────────────────

export interface User {
  id: string;                    // auth.users.id (UUID); mirrors profiles.id
  email: string;
  display_name: string | null;   // profiles.display_name (was full_name)
  role: UserRole;
  theme_preference: ThemePreference;
  admin_locale: AdminLocale;
  created_at: string;
  updated_at: string;
  // Onboarding walkthrough state (schema-patch-onboarding.sql). Optional so
  // existing User literals (e.g. mock data) stay valid; absent === brand new.
  onboarding_dismissed?: string[] | null;
  onboarding_seen_at?: string | null;
}

/** Alias: User and Profile refer to the same profiles table row. */
export type Profile = User;

// ── Composite / view types used in the frontend ─────────────────────────────

export interface PageWithSpecialty extends Page {
  specialty: Specialty | null;
  track: Track | null;
}

export interface CohortWithModule extends Cohort {
  module_access: CohortModuleAccess[];
}

export interface UserWithCohort extends User {
  cohorts: Cohort[];
  active_cohort: Cohort | null;
}

/** Alias for UserWithCohort */
export type ProfileWithCohort = UserWithCohort;

// ── Notifications ────────────────────────────────────────────────────────────

export type AnnouncementPriority = "normal" | "urgent";
export type AnnouncementStatus = "draft" | "published" | "scheduled";

export interface AnnouncementCategory {
  id: number;
  slug: string;
  label: string;
  color: string;
  sort_order: number;
  created_at: string;
}

export interface Announcement {
  id: number;
  title: string;
  body_html: string | null;
  category_id: number;
  priority: AnnouncementPriority;
  status: AnnouncementStatus;
  pinned: boolean;
  // Welcome message: pinned to the top of each member's strip until they dismiss it.
  is_welcome: boolean;
  publish_at: string;
  cohort_id: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AnnouncementRead {
  announcement_id: number;
  user_id: string;
  read_at: string;
}

export interface AnnouncementDismissal {
  announcement_id: number;
  user_id: string;
  dismissed_at: string;
}

export interface AnnouncementWithCategory extends Announcement {
  category: AnnouncementCategory;
  is_read: boolean;
  // Per-user dismissal of a welcome message (always false for non-welcome rows).
  is_dismissed: boolean;
}

// ── Orders / payments ────────────────────────────────────────────────────────

export type OrderStatus = "pending" | "paid" | "cancelled" | "declined" | "refunded";
export type OrderPaymentMethod = "pix" | "credit_card";

export interface Order {
  id: string;                     // UUID
  user_id: string;
  cohort_id: number;
  pagbank_charge_id: string | null;
  amount_cents: number;       // actually charged (interest-inclusive for installments)
  base_amount_cents: number;  // cohort product price before interest
  interest_cents: number;     // buyer-paid installment interest (0 for PIX / 1x)
  currency: string;
  payment_method: OrderPaymentMethod;
  status: OrderStatus;
  pix_qr_text: string | null;
  pix_qr_image_url: string | null;
  pix_expires_at: string | null;
  cc_installments: number | null;
  cc_brand: string | null;
  pagbank_response: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardData {
  user: UserWithCohort;
  specialties: Specialty[];
  module_access: CohortModuleAccess[];
  study_days: number;
}
