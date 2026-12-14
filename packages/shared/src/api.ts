import type {
  ApplicationStatus,
  ChainOperationKind,
  ChatChannel,
  ContractStatus,
  DisputeOutcome,
  DisputeStatus,
  JobStatus,
  KpiDirection,
  MilestoneStatus,
  ServiceCategory,
  SocialPlatform,
  StartupStage,
  UserRole,
  VerificationStatus,
  WalletCustody,
} from './enums';

/** ISO-8601 timestamp as serialized by the API. */
export type IsoDate = string;

/** One of the startups an account owns, as the account menu lists it. */
export interface OwnStartup {
  id: string;
  companyName: string;
  logoUrl: string | null;
}

export interface User {
  id: string;
  stellarAddress: string;
  /** The role the account acts as now: everything on screen is this role's. */
  role: UserRole;
  /**
   * Every role the account has: one account can be a startup and a
   * specialist. GET /users/me sends it; other answers may not.
   */
  roles?: UserRole[];
  /** The startup the account acts as, among the ones it owns. */
  activeStartupId?: string | null;
  /** Every startup the account owns, oldest first (GET /users/me). */
  startups?: OwnStartup[];
  verificationStatus: VerificationStatus;
  /** Whether the wallet is the user's own or one they use through Pollar. */
  walletCustody: WalletCustody;
  /** Which wallet or login created the address: freighter, google, email... */
  walletProvider: string | null;
  /** Email verified by Pollar during login. Absent for wallet sign-ins. */
  email: string | null;
  /** Version of the Terms and Privacy Policy the user accepted, if any. */
  termsVersion: string | null;
  termsAcceptedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

// ---------------------------------------------------------------------------
// Auth: POST /auth/challenge, POST /auth/login
// ---------------------------------------------------------------------------

export interface ChallengeRequest {
  stellarAddress: string;
}

export interface ChallengeResponse {
  /** Unsigned transaction XDR for the wallet to sign. Never submitted. */
  xdr: string;
  networkPassphrase: string;
}

export type SignUpRole = Exclude<UserRole, 'manager'>;

export interface LoginRequest {
  stellarAddress: string;
  signedXdr: string;
  /** Required on the first login, when the account is created. */
  role?: SignUpRole;
}

/** Sign in with a Pollar session instead of a wallet signature. */
export interface PollarLoginRequest {
  /** Access token the Pollar SDK issued in the browser. */
  accessToken: string;
  /** Required on the first login, when the account is created. */
  role?: SignUpRole;
}

export interface LoginResponse {
  accessToken: string;
  user: User;
  isNewUser: boolean;
}

/** What a wallet still needs before it can take part in an escrow. */
export interface WalletStatus {
  address: string;
  /** Whether the wallet exists on Stellar and trusts USDC. */
  usdc: 'ready' | 'no_account' | 'no_trustline';
  /**
   * XLM the wallet can spend on network fees, or null when the account is not
   * on the network yet. Every escrow step its owner signs pays a small fee.
   */
  xlmForFees: string | null;
  /**
   * USDC the wallet can send right now (its balance minus what open offers
   * lock), with up to 7 decimals. Null when the wallet does not hold USDC yet.
   */
  usdcSpendable: string | null;
}

/** POST /wallet/usdc-payment/prepare */
export interface UsdcPaymentRequest {
  /** The Stellar account (G...) that receives the USDC. */
  destination: string;
  /** Decimal string, more than zero, up to 7 decimals. */
  amount: string;
  /** Text memo, up to 28 bytes. Exchanges use it to tell deposits apart. */
  memo?: string;
}

/** POST /wallet/usdc-payment/submit */
export interface UsdcPaymentResult {
  txHash: string;
  amount: string;
  destination: string;
}

/** One USDC movement in or out of the wallet, GET /wallet/usdc-payments */
export interface UsdcPaymentRecord {
  id: string;
  txHash: string;
  createdAt: IsoDate;
  direction: 'in' | 'out';
  /** Who paid or got paid: an account (G...) or a contract such as an escrow (C...). */
  counterparty: string;
  amount: string;
}

/** Error codes the API returns in the `code` field of a 4xx body. */
export const ApiErrorCode = {
  RoleRequired: 'ROLE_REQUIRED',
  /** A new account must accept the current Terms and Privacy Policy. */
  TermsRequired: 'TERMS_REQUIRED',
  /** The wallet has never been funded, so it does not exist on the network yet. */
  StellarAccountNotFound: 'STELLAR_ACCOUNT_NOT_FOUND',
  /** The wallet has to trust USDC before it can receive or send it. */
  UsdcTrustlineRequired: 'USDC_TRUSTLINE_REQUIRED',
  /** The wallet does not hold enough spendable USDC to fund the escrow. */
  InsufficientUsdc: 'INSUFFICIENT_USDC',
  /**
   * The hired specialist's wallet cannot take USDC yet, so the escrow that
   * pays them cannot be created. It gets ready when they open the contract.
   */
  SpecialistWalletNotReady: 'SPECIALIST_WALLET_NOT_READY',
} as const;
export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

// ---------------------------------------------------------------------------
// Verification: the manual KYC/KYB review every user goes through
// ---------------------------------------------------------------------------

/** What a user submits for review. Company fields only apply to startups. */
export interface VerificationSubmission {
  /** Legal name of the person submitting the request. */
  fullName: string;
  contactEmail: string;
  /** ISO 3166-1 alpha-2 country code. */
  country: string;
  linkedinUrl?: string;
  websiteUrl?: string;
  /** Startups: registered company name. */
  companyName?: string;
  /** Startups: company registration or tax id, when they have one. */
  companyRegistrationId?: string;
  /** Anything else the user wants the manager to know. */
  note?: string;
}

export interface VerificationRequest extends VerificationSubmission {
  id: string;
  userId: string;
  status: Exclude<VerificationStatus, 'not_submitted'>;
  /**
   * The identity check through Didit, when it is on: the status as Didit
   * names it (Not Started, In Progress, Approved, Declined, In Review,
   * Abandoned, Expired) and why it was declined or held for a review.
   */
  kycStatus?: string | null;
  kycReason?: string | null;
  kycCheckedAt?: IsoDate | null;
  reviewNote?: string | null;
  reviewedAt?: IsoDate | null;
  submittedAt: IsoDate;
  /**
   * Turned down because the same person already has another account (or is
   * on Didit's blocklist): there is no trying again (GET /verification/me).
   */
  duplicate?: boolean;
}

/** Whether accounts are activated by an identity check through Didit. */
export interface KycSettings {
  enabled: boolean;
}

/** Where to send the person for their identity check. */
export interface KycSession {
  url: string;
}

/** Manager's decision on a request. A rejection must say why. */
export interface VerificationReview {
  note?: string;
}

// ---------------------------------------------------------------------------
// Profiles: the fixed templates both sides fill in
// ---------------------------------------------------------------------------

export interface StartupProfile {
  id: string;
  userId: string;
  companyName: string;
  oneLiner: string;
  sector: string;
  /** No longer asked: only profiles made before have one. */
  stage?: StartupStage | null;
  lookingFor: string;
  websiteUrl?: string | null;
  /** The company's main social network, with socialUrl. */
  socialPlatform?: SocialPlatform | null;
  socialUrl?: string | null;
  logoUrl?: string | null;
  /** Registered name, when it differs from the trading name. */
  legalName?: string | null;
  /** Role of the person who signs the contracts. */
  contactRole?: string | null;
  languages: string[];
  location?: string | null;
  updatedAt: IsoDate;
}

export interface CaseStudy {
  url: string;
  /** The outcome in one line. */
  result: string;
}

/** A creator's account. The figures are what the creator declares, unverified. */
export interface SocialAccount {
  platform: SocialPlatform;
  url: string;
  followers?: number | null;
  avgViews?: number | null;
  /** When the figures last changed. Set by the API, never sent by the form. */
  statsUpdatedAt?: IsoDate | null;
}

export interface SpecialistProfile {
  id: string;
  userId: string;
  displayName: string;
  headline: string;
  bio: string;
  categories: ServiceCategory[];
  skills: string[];
  /** Past work with its outcome, e.g. { url, result: '+40% followers in 2 months' }. */
  caseStudies: CaseStudy[];
  tools: string[];
  yearsExperience?: number | null;
  languages: string[];
  timezone?: string | null;
  /** Hours a week the specialist can take on. */
  weeklyHours?: number | null;
  /** Rates are in USDC. Serialized as strings to keep decimal precision. */
  hourlyRate?: string | null;
  minProjectBudget?: string | null;
  portfolioUrl?: string | null;
  linkedinUrl?: string | null;
  /** Link to the CV, e.g. a PDF on Google Drive. */
  cvUrl?: string | null;
  avatarUrl?: string | null;
  location?: string | null;
  socialAccounts?: SocialAccount[] | null;
  /** What the creator's content is about, e.g. fintech or gaming. */
  niches?: string[] | null;
  /** Where most of the creator's audience is. */
  audienceCountries?: string[] | null;
  updatedAt: IsoDate;
}

/** GET /profiles/:userId */
export interface PublicProfile {
  userId: string;
  /** On a startup's page: the startup's own id, since an account can own several. */
  startupId?: string;
  role: UserRole;
  /**
   * The wallet shortened (GABC...WXYZ): enough to recognise it, not to look up
   * someone's balance and payments on chain from their name.
   */
  wallet: string;
  memberSince: IsoDate;
  /** Whether the account passed Pocket's identity check through Didit. */
  identityVerified: boolean;
  /**
   * Registered on Pocket's test network and not active on this one yet: the
   * profile shows, but nobody can hire it or be hired until its owner signs
   * in. Its wallet is then empty.
   */
  waiting?: boolean;
  profile: StartupProfile | SpecialistProfile;
}

/** A startup as the directory lists it. */
export interface StartupListing extends StartupProfile {
  /** Jobs it has open right now. */
  openJobs: number;
  /** Registered on the test network and not active here yet (see PublicProfile). */
  waiting?: boolean;
}

/** GET /profiles/startups */
export interface StartupDirectory {
  items: StartupListing[];
  total: number;
  limit: number;
  offset: number;
}

/** A specialist as the directory lists them. */
export interface SpecialistListing extends SpecialistProfile {
  /** Whether they passed Pocket's identity check, which accepting a contract needs. */
  identityVerified: boolean;
  /** Registered on the test network and not active here yet (see PublicProfile). */
  waiting?: boolean;
}

/** GET /profiles/specialists */
export interface SpecialistDirectory {
  items: SpecialistListing[];
  total: number;
  limit: number;
  offset: number;
}

// ---------------------------------------------------------------------------
// Jobs: startups post them, specialists apply
// ---------------------------------------------------------------------------

/** POST /jobs. Budget is in USDC. */
export interface JobInput {
  title: string;
  description: string;
  category: ServiceCategory;
  /** What the startup expects to receive at the end. */
  deliverables: string;
  budget: number;
  /** Calendar date, YYYY-MM-DD. */
  deadline: string;
  /** Rounds of changes the price includes. */
  revisionRounds?: number;
  /** Where the work is published or used, e.g. TikTok, LinkedIn. */
  channel?: string;
  /** Language of the content itself. */
  contentLanguage?: string;
  /** What the startup hands over: script, brand, logo, access. */
  startupProvides?: string;
  /** The payment plan. Each milestone says what it has to meet to be approved. */
  milestones: JobMilestoneInput[];
  /**
   * What the work will be measured on, up to 10. Every delivery reports a
   * result for each one.
   */
  kpis?: JobKpiInput[];
  /**
   * POST /jobs only: save it as a draft that only the startup sees, to post
   * later with POST /jobs/:id/publish. PUT /jobs/:id replaces a draft.
   */
  draft?: boolean;
}

/**
 * Something the work is measured on, e.g. { name: 'Qualified leads',
 * targetValue: 100, direction: 'more_is_better', unit: 'leads' }. Without a
 * target it is only tracked: reported on, never counted as met or missed.
 */
export interface JobKpiInput {
  name: string;
  /** A number to meet, 0 or more. Comes with `direction`. */
  targetValue?: number;
  /** Which way is better. Comes with `targetValue`. */
  direction?: KpiDirection;
  /** Free text, e.g. "50 per month". Only on KPIs from before targets were numbers. */
  target?: string;
  /** e.g. "leads", "%". */
  unit?: string;
}

export interface JobKpi {
  id: string;
  /** Order in which the startup listed it. */
  position: number;
  name: string;
  /** Free text target from before targets were numbers. */
  target: string | null;
  /** The numeric target, as a decimal string, or null when only tracked. */
  targetValue: string | null;
  direction: KpiDirection | null;
  unit: string | null;
}

/**
 * A named set of KPIs a startup saves to reuse when posting jobs.
 * GET /kpi-templates lists the signed-in startup's, POST creates one, PUT
 * /kpi-templates/:id replaces one and DELETE removes it. Up to 20 per startup.
 */
export interface KpiTemplate {
  id: string;
  /** 2 to 80 characters, unique per startup ignoring case. */
  name: string;
  /** 1 to 10, each name once, ignoring case. */
  kpis: JobKpiInput[];
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** POST /kpi-templates, PUT /kpi-templates/:id */
export interface KpiTemplateInput {
  name: string;
  kpis: JobKpiInput[];
}

/** A milestone as the startup posts it with the job. */
export interface JobMilestoneInput {
  title: string;
  description: string;
  acceptanceCriteria: string;
  amount: number;
  /** Calendar date, YYYY-MM-DD. */
  dueDate: string;
}

export interface JobMilestone extends Omit<JobMilestoneInput, 'amount' | 'dueDate'> {
  id: string;
  position: number;
  /** USDC, serialized as a string to keep decimal precision. */
  amount: string;
  dueDate: IsoDate;
}

/** The types a report template can be: PDF, Excel (.xlsx), Word (.docx) or CSV. */
export type ReportFileContentType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'text/csv';

/**
 * The report a startup wants back, as a file the specialist fills in and
 * attaches to each delivery. Described here; its bytes are at
 * GET /jobs/:id/report-template, for the startup, verified specialists and
 * managers. POST (multipart, field "file") attaches or replaces it while the
 * job is open, DELETE removes it.
 */
export interface JobReportTemplate {
  /** The name it was uploaded with, kept to plain characters. */
  fileName: string;
  contentType: ReportFileContentType;
  /** Bytes. */
  size: number;
  uploadedAt: IsoDate;
}

export interface Job {
  id: string;
  /** The account that posted it. */
  startupId: string;
  /** Which of that account's startups it is for; its page is /empresas/<this id>. */
  startupProfileId: string | null;
  title: string;
  description: string;
  category: ServiceCategory;
  deliverables: string;
  /** USDC, serialized as a string to keep decimal precision. */
  budget: string;
  deadline: IsoDate;
  revisionRounds: number;
  channel?: string | null;
  contentLanguage?: string | null;
  startupProvides?: string | null;
  milestones: JobMilestone[];
  /** What the work is measured on. Empty when the startup set none. */
  kpis: JobKpi[];
  /** The report file the specialist fills in, if the startup attached one. */
  reportTemplate: JobReportTemplate | null;
  status: JobStatus;
  /** When it reached the board. Null while it is a draft. */
  publishedAt: IsoDate | null;
  /** When the startup last moved its dates after posting it. Null while they are the posted ones. */
  datesChangedAt: IsoDate | null;
  /** When the startup last changed anything else of it after posting it. Null while it says what it said then. */
  editedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** PUT /jobs/:id/dates: new dates for a posted job, every milestone included. */
export interface JobDatesInput {
  /** Calendar date, YYYY-MM-DD. */
  deadline: string;
  milestones: { id: string; dueDate: string }[];
}

/** A job as listed on the board, with who posted it. */
export interface JobListing extends Job {
  startup: { companyName: string; logoUrl?: string | null } | null;
  applicationCount: number;
  /** Applications nobody has answered yet. Only in a startup's own list. */
  submittedApplications?: number;
}

/** GET /jobs */
export interface JobBoard {
  items: JobListing[];
  total: number;
  limit: number;
  offset: number;
}

/** POST /jobs/:id/applications. Price is in USDC and may differ from the budget. */
export interface ApplicationInput {
  /** How the specialist would do it. */
  approach: string;
  /** A piece of past work close to this job. */
  similarWorkUrl?: string;
  /** What they need from the startup to start. */
  needsFromStartup?: string;
  price: number;
  /** Days from the moment the escrow is funded. */
  estimatedDays: number;
}

export interface Application {
  id: string;
  jobId: string;
  specialistId: string;
  approach: string;
  similarWorkUrl?: string | null;
  needsFromStartup?: string | null;
  /** USDC, serialized as a string to keep decimal precision. */
  price: string;
  estimatedDays: number;
  status: ApplicationStatus;
  decidedAt?: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  /** The terms sent for this application, once the startup made an offer. */
  contract?: { id: string; status: ContractStatus } | null;
}

/** GET /jobs/:id/applications: what the startup sees about each applicant. */
export interface Applicant extends Application {
  specialist: Pick<SpecialistProfile, 'displayName' | 'headline' | 'avatarUrl'> | null;
  /** Whether they passed the identity check. Without it, they pass it to accept an offer. */
  identityVerified: boolean;
  trackRecord: TrackRecordSummary;
}

/** What a specialist finished on Pocket, in counts. Public: no amounts. */
export interface TrackRecordSummary {
  completed: number;
  milestones: { total: number; onTime: number };
  kpis: { withTarget: number; met: number };
}

/** GET /profiles/:userId/track-record. The startup's sector, never its name. */
export interface TrackRecord extends TrackRecordSummary {
  /** A creator's strongest result the startup approved. Absent for everyone else. */
  bestResult?: { result: string; sector: string | null; reportedAt: IsoDate };
  jobs: {
    contractId: string;
    title: string;
    sector: string | null;
    category: ServiceCategory;
    completedAt: IsoDate;
    kpis: { withTarget: number; met: number };
    onTime: boolean;
  }[];
}

/** One of a dashboard's twelve weeks: an amount of USDC, as a decimal string. */
export interface DashboardWeek {
  weekStart: IsoDate;
  amount: string;
}

/** A delivery still to come in a contract under way. */
export interface DashboardUpcoming {
  contractId: string;
  jobTitle: string;
  milestoneTitle: string;
  dueDate: IsoDate;
  amount: string;
}

/**
 * How each milestone's first delivery compared with its date. A delivery made
 * on the day counts as 0, one made the day before as 1, and one a day after the
 * day was over everywhere as -1.
 */
export interface DeliveryTimes {
  /** Milestones delivered so far: the ones this is worked out from. */
  measured: number;
  /** Average days before the date, to one decimal; negative when late. */
  averageDaysEarly: number | null;
}

interface DashboardCounts {
  /** In progress means from the offer until the last payment. */
  contracts: { active: number; completed: number };
  /** Targets judged so far: those with a result the startup approved. */
  kpis: { withTarget: number; met: number };
  milestones: { total: number; done: number; onTime: number; late: number };
  delivery: DeliveryTimes;
  weeks: DashboardWeek[];
  upcoming: DashboardUpcoming[];
}

/** One contract of a startup's dashboard: what it got done against what it set. */
export interface DashboardContract {
  contractId: string;
  jobTitle: string;
  status: ContractStatus;
  specialist: { id: string; displayName: string | null };
  kpis: { withTarget: number; met: number };
  milestones: { total: number; done: number; onTime: number; late: number };
  delivery: DeliveryTimes;
  /** What left its escrow: paid to the specialist plus the fees. */
  spent: string;
}

/** GET /dashboard/startup. Amounts are USDC, as Stellar recorded them. */
export interface StartupDashboard extends DashboardCounts {
  /** What left the startup's escrows: paid to specialists plus the fees. */
  spent: string;
  /** Held right now by the escrows of its contracts. */
  held: string;
  byCategory: { category: ServiceCategory; spent: string }[];
  specialists: {
    id: string;
    displayName: string | null;
    avatarUrl: string | null;
    contracts: number;
    kpis: { withTarget: number; met: number };
  }[];
  /** Every contract that was not cancelled, those under way first. */
  byContract: DashboardContract[];
}

/** GET /dashboard/specialist. Amounts are USDC, after fees. */
export interface SpecialistDashboard extends DashboardCounts {
  /** What reached their wallet. */
  collected: string;
  /** What contracts under way will pay them as each milestone is approved. */
  toCollect: string;
}

/** GET /applications/mine: the specialist's applications with their job. */
export interface MyApplication extends Application {
  job: Pick<
    Job,
    | 'id'
    | 'title'
    | 'category'
    | 'budget'
    | 'deadline'
    | 'status'
    | 'datesChangedAt'
    | 'editedAt'
  >;
}

// ---------------------------------------------------------------------------
// Contracts, milestones and disputes
// ---------------------------------------------------------------------------

/** A transaction the API prepared for the user's wallet to sign. */
export interface PreparedTransaction {
  operationId: string;
  /** Unsigned transaction envelope, base64 XDR. */
  xdr: string;
  networkPassphrase: string;
}

/** POST /contracts: hire an applicant. Amounts are in USDC and add up to their price. */
export interface ContractInput {
  applicationId: string;
  /** USDC. The startup's counteroffer; left out, the applicant's own price. */
  price?: number;
  milestones: {
    title: string;
    description: string;
    amount: number;
    /** Calendar date, YYYY-MM-DD. */
    dueDate: string;
  }[];
}

export interface Contract {
  id: string;
  jobId: string;
  applicationId: string;
  startupId: string;
  specialistId: string;
  /** USDC, serialized as a string. */
  amount: string;
  status: ContractStatus;
  /** Soroban contract id of the escrow, once deployed. */
  escrowId: string | null;
  acceptedAt: IsoDate | null;
  fundedAt: IsoDate | null;
  completedAt: IsoDate | null;
  cancelledAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface Milestone {
  id: string;
  contractId: string;
  /** Zero-based index inside the escrow. */
  position: number;
  title: string;
  description: string;
  /** What it has to meet to be approved, carried over from the job. */
  acceptanceCriteria?: string | null;
  amount: string;
  dueDate: IsoDate;
  status: MilestoneStatus;
  /** Rounds of changes already asked for on this milestone. */
  revisionsUsed: number;
  approvedAt: IsoDate | null;
  paidAt: IsoDate | null;
}

/** POST /milestones/:id/deliveries */
export interface DeliveryInput {
  /** Link to the work. */
  url: string;
  note?: string;
  /** One result for each KPI of the job. Required when the job has KPIs. */
  results?: KpiResultInput[];
}

/**
 * What a delivery reports for one of the job's KPIs. A KPI with a numeric
 * target takes `number`, or `notMeasurable` when it cannot be measured yet; a
 * KPI that is only tracked takes `value`.
 */
export interface KpiResultInput {
  kpiId: string;
  /** Free text, short: "62", "48 of 50". */
  value?: string;
  /** The result of a KPI with a numeric target. */
  number?: number;
  /** A KPI with a numeric target that cannot be measured yet. */
  notMeasurable?: boolean;
  comment?: string;
}

export interface KpiResult {
  id: string;
  deliverableId: string;
  kpiId: string;
  /** As written, or "Todavía no se puede medir". */
  value: string;
  /** The number reported for a KPI with a numeric target, as a decimal string. */
  numericValue: string | null;
  comment: string | null;
}

/**
 * The types a delivery's file can be: a report file, such as the startup's
 * template filled in, or an image. Never SVG.
 */
export type AttachmentContentType =
  ReportFileContentType | 'image/png' | 'image/jpeg' | 'image/webp';

/**
 * The file backing a delivery's report, described. Its bytes are at
 * GET /deliverables/:id/attachment, for the contract's parties and managers.
 */
export interface DeliverableAttachment {
  contentType: AttachmentContentType;
  /** Bytes. */
  size: number;
  uploadedAt: IsoDate;
}

export interface Deliverable {
  id: string;
  milestoneId: string;
  version: number;
  url: string;
  note: string | null;
  /** What the startup asked to change on this version, and when. */
  feedback: string | null;
  /** Null for requests made before Pocket recorded the time. */
  feedbackAt?: IsoDate | null;
  /** The result reported for each KPI of the job, empty when it has none. */
  kpiResults: KpiResult[];
  /** The file backing the report, if the specialist attached one. */
  attachment: DeliverableAttachment | null;
  createdAt: IsoDate;
}

export interface Dispute {
  id: string;
  milestoneId: string;
  openedById: string;
  reason: string;
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  specialistAmount: string | null;
  startupAmount: string | null;
  resolutionNote: string | null;
  resolvedById: string | null;
  resolvedAt: IsoDate | null;
  createdAt: IsoDate;
}

export interface DisputeEvidence {
  id: string;
  disputeId: string;
  authorId: string;
  url: string | null;
  comment: string;
  createdAt: IsoDate;
}

/** A confirmed on-chain step, with its hash for the explorer. */
export interface ChainOperation {
  id: string;
  kind: ChainOperationKind;
  txHash: string;
  amount: string | null;
  milestoneId: string | null;
  confirmedAt: IsoDate | null;
}

/** GET /contracts/mine */
export interface ContractSummary extends Contract {
  job: Pick<Job, 'id' | 'title' | 'category'>;
  milestones: Pick<Milestone, 'id' | 'position' | 'title' | 'amount' | 'status'>[];
}

/** GET /contracts/:id */
export interface ContractDetail extends Contract {
  job: Pick<
    Job,
    | 'id'
    | 'title'
    | 'category'
    | 'deadline'
    | 'status'
    | 'revisionRounds'
    | 'kpis'
    | 'reportTemplate'
  >;
  /** What the specialist asked for: a contract amount other than this is a counteroffer. */
  application: { price: string };
  startup: {
    id: string;
    stellarAddress: string;
    startupProfile: { companyName: string; logoUrl: string | null } | null;
  };
  specialist: {
    id: string;
    stellarAddress: string;
    specialistProfile: { displayName: string; avatarUrl: string | null } | null;
  };
  milestones: (Milestone & { deliverables: Deliverable[]; disputes: Dispute[] })[];
  chainOperations: ChainOperation[];
  /** Each party's contact email, visible once there is a contract. */
  contacts: { startup: string | null; specialist: string | null };
  /** The startup the job is for, whose page is /empresas/<this id>. */
  startupProfileId: string | null;
  /**
   * Dates, descriptions or criteria the startup changed after the specialist
   * accepted and the specialist has not seen yet.
   */
  pendingChanges?: MilestoneChange[] | null;
}

/**
 * One detail the startup changed after the hire. Position -1 is the contract
 * as a whole: its price, or how many milestones it has.
 */
export interface MilestoneChange {
  position: number;
  title: string;
  field:
    | 'dueDate'
    | 'description'
    | 'acceptanceCriteria'
    | 'title'
    | 'amount'
    | 'price'
    | 'milestones';
  /** Dates as AAAA-MM-DD; amounts in USDC; texts as written. */
  before: string | null;
  after: string | null;
  at: IsoDate;
}

/** GET /manager/disputes */
export interface DisputeListItem extends Dispute {
  milestone: {
    id: string;
    title: string;
    amount: string;
    contract: { id: string; job: { title: string } };
  };
}

/** GET /disputes/:id */
export interface DisputeDetail extends Dispute {
  milestone: Milestone & {
    contract: {
      id: string;
      startupId: string;
      specialistId: string;
      /** What the work is measured on, to read each delivery's report. */
      job: Pick<Job, 'kpis'>;
    };
    deliverables: Deliverable[];
  };
  evidence: (DisputeEvidence & { author: { id: string; role: UserRole } })[];
}

/** POST /manager/disputes/:id/resolve */
export interface DisputeResolution {
  outcome: DisputeOutcome;
  /** Split only: USDC the specialist receives. The startup gets the rest. */
  specialistAmount?: number;
  note: string;
}

// ---------------------------------------------------------------------------
// Manager metrics
// ---------------------------------------------------------------------------

/** Window the metrics dashboard looks at: the last 7, 30 or 90 days, or all time. */
export const MetricsPeriod = {
  Week: '7d',
  Month: '30d',
  Quarter: '90d',
  All: 'all',
} as const;
export type MetricsPeriod = (typeof MetricsPeriod)[keyof typeof MetricsPeriod];

/** One week of the 12-week series. Weeks start on Monday, 00:00 UTC. */
export interface MetricsWeek {
  weekStart: IsoDate;
  /** Startups and specialists who signed up that week. */
  newUsers: number;
  jobsPosted: number;
  /** Contracts completed that week (one contract per job). */
  jobsCompleted: number;
  /** USDC that came into escrow: contracts that became active that week. */
  funded: string;
  /** USDC paid to specialists: milestones released plus their dispute shares. */
  released: string;
  /** USDC users sent from Pocket wallets to other Stellar addresses. */
  walletPayments: string;
  /** Pocket's fee on that week's payouts, worked out like `money.pocketFee`. */
  pocketFee: string;
}

/**
 * GET /manager/metrics?period=30d. "In the period" counts happened inside the
 * window; the others are the state right now. USDC amounts are decimal strings.
 */
export interface ManagerMetrics {
  period: MetricsPeriod;
  /** Start of the window, null for all time. */
  since: IsoDate | null;
  generatedAt: IsoDate;
  users: {
    startups: { total: number; newInPeriod: number };
    specialists: { total: number; newInPeriod: number };
    verification: {
      /** Accounts that completed their details, and so were approved, in the period. */
      approved: number;
    };
  };
  marketplace: {
    jobsPosted: number;
    /** Contracts completed in the period. One contract per job, so jobs done. */
    jobsCompleted: number;
    /** Jobs open for applications right now. */
    openJobs: number;
    /** Applications sent in the period, to any job. */
    applications: number;
    /** Applications per job, over the jobs posted in the period. */
    averageApplicationsPerJob: number | null;
    offers: {
      sent: number;
      accepted: number;
      declined: number;
      /**
       * Always null for now: a withdrawn offer is deleted and leaves nothing
       * behind to count.
       */
      withdrawn: number | null;
      /** Offers waiting for the specialist's answer right now. */
      awaitingReply: number;
    };
    /** Median days from posting a job to its first accepted offer. */
    medianDaysToFirstHire: number | null;
  };
  money: {
    /** USDC that came into escrow: contracts that became active in the period. */
    funded: string;
    contractsFunded: number;
    /** Average amount of the contracts funded in the period. */
    averageContract: string | null;
    /** Paid to specialists, before Trustless Work's fee. */
    released: string;
    /** Returned to startups by resolved disputes. */
    refunded: string;
    /** Held right now by the escrows of active contracts. */
    inEscrow: string;
    /**
     * Pocket's fee on every payout in the period: released milestones and
     * both sides of resolved disputes. Each payout is charged its contract's
     * fee (0 before the fee existed, 1% after) and rounded down on its own.
     */
    pocketFee: string;
    /**
     * USDC users sent from their Pocket wallet to other Stellar addresses in
     * the period. Money arriving from outside is not recorded by Pocket.
     */
    walletPayments: string;
    /** How many of those payments there were. */
    walletPaymentCount: number;
  };
  health: {
    openDisputes: number;
    disputesResolved: number;
    /** Milestones of active contracts past their due date and not yet approved. */
    overdueMilestones: number;
    /** Contracts accepted more than 3 days ago and still not funded. */
    staleAwaitingFunding: number;
  };
  /** The last 12 weeks, oldest first, the current week last. */
  weekly: MetricsWeek[];
}

/**
 * How a KPI's result compares with its target in a results report.
 * `not_measured`: it has a numeric target, but the result the startup
 * accepted is not a number yet. `tracked`: it has no numeric target.
 */
export type KpiOutcome = 'met' | 'not_met' | 'not_measured' | 'tracked';

/** A KPI in a results report, with the result the startup accepted last. */
export interface ReportKpi {
  id: string;
  name: string;
  unit: string | null;
  /** Free text target from before targets were numbers. */
  target: string | null;
  targetValue: string | null;
  direction: KpiDirection | null;
  /**
   * The result in the latest delivery the startup approved, or null while
   * none was approved.
   */
  result: {
    value: string;
    numericValue: string | null;
    comment: string | null;
    milestoneTitle: string;
    /** When the startup approved that delivery. */
    approvedAt: IsoDate | null;
  } | null;
  outcome: KpiOutcome;
  /** Result over target in percent, for a "more is better" KPI with both numbers. */
  percent: number | null;
}

/**
 * When a milestone's first delivery came, against the day committed to:
 * before that day ended anywhere on Earth is on time. `upcoming`: not
 * delivered yet, and the day has not ended.
 */
export type MilestoneTiming = 'on_time' | 'late' | 'upcoming';

export interface ReportMilestone {
  id: string;
  position: number;
  title: string;
  amount: string;
  status: MilestoneStatus;
  dueDate: IsoDate;
  firstDeliveredAt: IsoDate | null;
  approvedAt: IsoDate | null;
  paidAt: IsoDate | null;
  timing: MilestoneTiming;
  /** Versions delivered. */
  deliveries: number;
  /** Rounds of changes the startup asked for. */
  changeRounds: number;
  disputed: boolean;
}

/** USDC that left the escrow in one transaction, split as Stellar recorded it. */
export interface PayoutBreakdown {
  specialist: string;
  /** Given back to the startup by a dispute resolution. */
  startup: string;
  pocket: string;
  trustlessWork: string;
  /** Anyone else; always 0 unless something is wrong. */
  other: string;
}

/** A release or a dispute resolution of the contract. */
export interface ReportPayment {
  milestoneId: string;
  milestonePosition: number;
  milestoneTitle: string;
  kind: 'release' | 'resolve';
  txHash: string;
  confirmedAt: IsoDate | null;
  /** What the milestone held in the escrow. */
  amount: string;
  /** Read from the transaction on Stellar; null while it could not be read. */
  breakdown: PayoutBreakdown | null;
}

/**
 * GET /stats: Pocket's traction, read from Stellar, for anyone. Every number
 * comes from the escrows on chain and the platform account's history, so it
 * can be checked on a block explorer. Refreshed every few minutes.
 */
export interface PublicStats {
  network: 'testnet' | 'mainnet';
  /** Pocket's account: every escrow names it, and Pocket's fee is paid to it. */
  platformAddress: string;
  /** Escrows Pocket created, found on chain. */
  escrows: number;
  /** USDC, as decimal strings: what came into the escrows. */
  funded: string;
  /** What left them: milestones paid and disputes resolved, fees included. */
  released: string;
  /** What they hold now. */
  inEscrows: string;
  /** Pocket's fee, as the platform account received it. */
  feesCollected: string;
  /** Wallets that funded an escrow, and wallets hired in one. */
  wallets: { startups: number; specialists: number };
  /** Escrows funded by a startup that had funded one before. */
  repeatHires: number;
  /** Milestones whose money left the escrow, paid or resolved. */
  milestonesReleased: number;
  updatedAt: IsoDate;
}

/** Money of Pocket's escrows, in USDC, as one source has it. */
export interface ChainTotals {
  funded: string;
  released: string;
  inEscrows: string;
  pocketFee: string;
}

/**
 * GET /manager/chain-check: the database against Stellar, escrow by escrow.
 * A difference is either a step still landing or something to look into.
 */
export interface ChainCheck {
  checkedAt: IsoDate;
  escrows: number;
  totals: { database: ChainTotals; chain: ChainTotals };
  differences: { contractId: string; escrowId: string; jobTitle: string; what: string }[];
}

/** A payment of a period report, with the contract it belongs to. */
export interface PeriodPayment extends ReportPayment {
  contractId: string;
  jobTitle: string;
}

/**
 * GET /reports/period?from=YYYY-MM-DD&to=YYYY-MM-DD: what a startup or a
 * specialist did in a period, across their contracts. Both days are included,
 * in UTC; without dates it covers the month so far. GET /reports/period/csv
 * has the payments.
 */
export interface PeriodReport {
  generatedAt: IsoDate;
  from: string;
  to: string;
  party: { id: string; role: 'startup' | 'specialist'; name: string | null };
  /** USDC. */
  money: {
    /** What the contracts funded in the period deposited. */
    deposited: string;
    /** What the milestones paid in the period held: the rest is the split. */
    released: string;
    toSpecialist: string;
    toStartup: string;
    pocketFee: string;
    trustlessWorkFee: string;
    /** False while the split of some payment could not be read from Stellar. */
    verified: boolean;
  };
  /** Targets of the results the startup approved in the period. */
  kpis: { withTarget: number; met: number };
  /** Milestones first delivered in the period. */
  milestones: { delivered: number; onTime: number; late: number };
  delivery: DeliveryTimes;
  /** Contracts with something in the period: a deposit, a delivery, an approval or a payment. */
  contracts: {
    contractId: string;
    jobTitle: string;
    status: ContractStatus;
    /** The specialist for a startup, the startup for a specialist. */
    counterpart: string | null;
    kpis: { withTarget: number; met: number };
    milestonesDelivered: number;
    /** USDC that left its escrow in the period. */
    released: string;
  }[];
  payments: PeriodPayment[];
}

/**
 * GET /contracts/:id/report, for the parties and managers. What the contract
 * achieved: each KPI against its target, each milestone against its date, and
 * every payment as Stellar recorded it. It follows the contract while it runs
 * and is final once the contract is completed. Results are reported by the
 * specialist and accepted by the startup when it approves a delivery; payments
 * are read from the chain. GET /contracts/:id/report.csv has the payments.
 */
export interface ContractReport {
  generatedAt: IsoDate;
  contract: Pick<
    Contract,
    'id' | 'status' | 'amount' | 'escrowId' | 'fundedAt' | 'completedAt' | 'createdAt'
  >;
  job: Pick<Job, 'id' | 'title' | 'category'>;
  startup: { id: string; companyName: string | null };
  specialist: { id: string; displayName: string | null };
  summary: {
    milestones: { total: number; done: number; onTime: number; late: number };
    /** KPIs with a numeric target, and how many of them are met. */
    kpis: { withTarget: number; met: number };
    /** Rounds of changes asked for across every milestone. */
    changeRounds: number;
    disputes: number;
  };
  /** USDC. */
  money: {
    contract: string;
    deposited: string;
    /** Left the escrow: milestones paid or resolved. */
    released: string;
    inEscrow: string;
    toSpecialist: string;
    toStartup: string;
    pocketFee: string;
    trustlessWorkFee: string;
    /** False while the split of some payment could not be read from Stellar. */
    verified: boolean;
  };
  kpis: ReportKpi[];
  milestones: ReportMilestone[];
  payments: ReportPayment[];
}

// ---------------------------------------------------------------------------
// Chat: one per contract, plus a manager's private chats during a dispute
// ---------------------------------------------------------------------------

/** A message as the chat shows it. Never edited or deleted. */
export interface ChatMessage {
  id: string;
  channel: ChatChannel;
  body: string;
  createdAt: IsoDate;
  author: {
    id: string;
    role: UserRole;
    /** The startup's company or the specialist's name; null for a manager. */
    name: string | null;
  };
}

/** One chat the user can see, with its messages, oldest first. */
export interface ChatThread {
  channel: ChatChannel;
  /** Messages after the user last read this chat. */
  unread: number;
  /** Whether the user can write here now. */
  canWrite: boolean;
  messages: ChatMessage[];
}

/** GET /contracts/:id/chat */
export interface ContractChat {
  /** Managers take part only while the contract has a dispute. */
  hasDispute: boolean;
  /**
   * Why nobody can write any more: the contract was paid out or cancelled.
   * Its chats stay to be read. Null while it is under way.
   */
  closed: 'completed' | 'cancelled' | null;
  threads: ChatThread[];
}

/** GET /chat/unread: messages waiting for the user, per contract. */
export interface ChatUnread {
  total: number;
  byContract: Record<string, number>;
}

// --- The admin's view: every contract, user and job, and the system's health ---

/** Why a contract needs a look, as the admin's lists show it. */
export type AdminFlag =
  | 'dispute'
  | 'overdue'
  | 'to_review'
  | 'awaiting_funding'
  | 'unread_payment'
  | 'failed_step';

/** GET /manager/contracts: one row per contract, newest first. Amounts in USDC. */
export interface AdminContractRow {
  id: string;
  jobTitle: string;
  category: ServiceCategory;
  status: ContractStatus;
  startup: { id: string; name: string | null };
  specialist: { id: string; name: string | null };
  escrowId: string | null;
  amount: string;
  deposited: string;
  /** What left the escrow: milestones paid or resolved. */
  released: string;
  inEscrow: string;
  milestones: {
    total: number;
    done: number;
    delivered: number;
    overdue: number;
    disputed: number;
  };
  /** The next date a milestone is due, among those still to deliver. */
  nextDue: IsoDate | null;
  createdAt: IsoDate;
  lastActivityAt: IsoDate;
  flags: AdminFlag[];
}

/** A milestone's flags as its escrow stores them on chain. */
export interface AdminChainMilestone {
  amount: string;
  approved: boolean;
  released: boolean;
  disputed: boolean;
  resolved: boolean;
}

/**
 * GET /manager/contracts/:id/check: one contract against its escrow on chain,
 * milestone by milestone, and each payment against its transaction.
 */
export interface AdminContractCheck {
  checkedAt: IsoDate;
  contractId: string;
  jobTitle: string;
  status: ContractStatus;
  startup: { id: string; name: string | null; address: string };
  specialist: { id: string; name: string | null; address: string };
  escrow: {
    id: string;
    /** False when there is no such contract on chain. */
    found: boolean;
    /** Whether it names one of Pocket's accounts as its platform. */
    ours: boolean;
    /** USDC it holds now. */
    balance: string;
    approver: string | null;
    serviceProvider: string | null;
  } | null;
  money: { amount: string; deposited: string; released: string; inEscrow: string };
  milestones: {
    position: number;
    title: string;
    amount: string;
    status: MilestoneStatus;
    dueDate: IsoDate;
    firstDeliveredAt: IsoDate | null;
    chain: AdminChainMilestone | null;
    matches: boolean;
  }[];
  payments: {
    milestonePosition: number;
    kind: 'release' | 'resolve';
    txHash: string;
    confirmedAt: IsoDate | null;
    /** What the milestone held. */
    amount: string;
    /** What the transaction moved out of the escrow, read from Horizon. Null when it could not be read. */
    onChain: string | null;
    matches: boolean;
  }[];
  /** Every step sent to the network for this contract, oldest first. */
  operations: {
    id: string;
    kind: ChainOperationKind;
    status: 'prepared' | 'confirmed' | 'failed';
    txHash: string;
    milestonePosition: number | null;
    signer: 'startup' | 'specialist' | 'pocket';
    createdAt: IsoDate;
    confirmedAt: IsoDate | null;
    error: string | null;
  }[];
  /** Each difference in words. Empty when the database and the chain agree. */
  differences: string[];
}

/** GET /manager/users: every account, newest first. */
export interface AdminUserRow {
  id: string;
  role: UserRole;
  name: string | null;
  email: string | null;
  verificationStatus: VerificationStatus;
  /** The identity check's status as Didit names it, when there was one. */
  kycStatus: string | null;
  walletCustody: WalletCustody;
  walletProvider: string | null;
  stellarAddress: string;
  createdAt: IsoDate;
  deletedAt: IsoDate | null;
  counts: { jobs: number; applications: number; contracts: number };
}

/** GET /manager/jobs: every job, newest first. */
export interface AdminJobRow {
  id: string;
  title: string;
  category: ServiceCategory;
  status: JobStatus;
  startup: { id: string; name: string | null };
  budget: string;
  /** Applications still waiting for an answer, and all of them. */
  applications: { waiting: number; total: number };
  contract: { id: string; status: ContractStatus } | null;
  createdAt: IsoDate;
}

/** One of Pocket's own accounts on chain, and whether it has what it needs. */
export interface AdminAccount {
  role: 'platform' | 'funding';
  address: string | null;
  /** XLM it holds; null when the address is not set or could not be read. */
  xlm: string | null;
  /** Under this much XLM the monitor raises an alert. */
  minXlm: number;
  /** For the platform account: whether it can receive Pocket's fee in USDC. */
  trustsUsdc: boolean | null;
}

/** GET /manager/overview: the system's health and what needs a look now. */
export interface AdminOverview {
  generatedAt: IsoDate;
  network: 'testnet' | 'mainnet';
  accounts: AdminAccount[];
  attention: {
    flag: AdminFlag;
    contractId: string;
    jobTitle: string;
    /** What exactly, in a few words. */
    detail: string;
    /** Since when, to sort by. */
    since: IsoDate;
  }[];
  counts: {
    contracts: Record<ContractStatus, number>;
    users: {
      startups: number;
      specialists: number;
      managers: number;
      notApproved: number;
    };
    jobs: { open: number; total: number };
  };
}
