/**
 * The stack's stages (ADR 0012). Adding a stage is a row here. The repository
 * is public, so a row holds no ids: each stage's zone id (`MAIL_ZONE_ID`) and
 * alert address (`ALERT_EMAIL`) come from the environment, from the stage's
 * Sigillo env (docs/agents/cloudflare-credentials.md).
 *
 * Plain TypeScript with no imports: `alchemy.run.ts`, the tests and the
 * per-stage token scripts (run by Node, which strips the types) all read it.
 */

interface StageRow {
  /** The domain inboxes live on (`<name>@<mailDomain>`); its zone takes the catch-all. */
  readonly mailDomain: string;
  /** The agent API's custom domain (`/v1`, `/mcp`). */
  readonly agentHostname: string;
  /** Every resource name of the stage starts with it. */
  readonly prefix: string;
  /** Whether the stack onboards `send.<mailDomain>` for self-sent test mail. */
  readonly testSendingSubdomain: boolean;
  /** Deploy only from a clean `main` at a commit whose CI passed (`production-guard.ts`). */
  readonly releaseGuard: boolean;
  /**
   * Whether the stack deploys the Monitors of `alerts.ts` (ADR 0011). The
   * account allows 5 (`ACCOUNT_MONITOR_LIMIT`), shared by every stage, so
   * only production has them (#82, #131). Workers Issues and its notification
   * policy stay on either way.
   */
  readonly monitors: boolean;
  /**
   * Whether the stack points the mail zone's catch-all at the Worker
   * (`stageCatchAll`, ADR 0001). Off on production until the cutover's own PR
   * turns it on: the first deploy can be smoke-tested and destroyed without
   * touching `bnq.pt`'s mail, and turning it off again rolls the cutover's
   * mail step back (#94, #95, #132).
   */
  readonly catchAll: boolean;
  /**
   * The attended inboxes' own addresses (ADR 0019): the only senders the
   * Worker's `STAFF_EMAIL` binding allows. Their domains are onboarded for
   * Email Sending outside the stack. Public contact addresses, never a staff one.
   */
  readonly attendedAddresses: ReadonlyArray<string>;
  /**
   * The attended addresses whose mail an assistant may read once an operator
   * switches it on (ADR 0020). Only the Provider's own; never `privacidade@`.
   * Another organization's address needs a new ADR and a notice first (ADR 0010).
   */
  readonly assistedAddresses: ReadonlyArray<string>;
  /** How long the proof bucket locks a document, and then deletes it: 10 years (ADR 0019), one day on a test stage. */
  readonly privacyProofDays: number;
  /** Banquinha's page for attended mail on this stage; the alerts link to it. */
  readonly staffScreenUrl: string;
}

const STAGES = {
  skeleton: {
    mailDomain: "quickcloud.dev",
    agentHostname: "agent-inbox.quickcloud.dev",
    prefix: "bnq-agent-inbox-skeleton",
    testSendingSubdomain: true,
    releaseGuard: false,
    monitors: false,
    catchAll: true,
    attendedAddresses: ["suporte@cutuc.app", "privacidade@cutuc.app"],
    assistedAddresses: ["suporte@cutuc.app"],
    staffScreenUrl: "https://my.bnq.pt/admin/mail",
    privacyProofDays: 1,
  },
  production: {
    mailDomain: "bnq.pt",
    agentHostname: "agent-inbox.bnq.pt",
    prefix: "bnq-agent-inbox-production",
    testSendingSubdomain: false,
    releaseGuard: true,
    monitors: true,
    catchAll: true,
    attendedAddresses: ["suporte@banquinha.pt", "privacidade@banquinha.pt", "pedidos@banquinha.pt"],
    assistedAddresses: ["suporte@banquinha.pt", "pedidos@banquinha.pt"],
    staffScreenUrl: "https://my.banquinha.pt/admin/mail",
    // Ten calendar years are 3,652 or 3,653 days, by their leap days.
    privacyProofDays: 3653,
  },
} as const satisfies Record<string, StageRow>;

export type StageName = keyof typeof STAGES;

export const STAGE_NAMES = Object.keys(STAGES) as ReadonlyArray<StageName>;

/** A stage's row plus the values the environment supplies. */
export interface StageConfig extends StageRow {
  readonly name: StageName;
  readonly zoneId: string;
  readonly alertEmail: string;
  /**
   * A second alert address on the stage's own mail domain (`ALERT_EMAIL_AGENT`),
   * an inbox an agent reads through the agent API to confirm alert e-mails
   * without asking the operator. Never on a release-guarded stage. It goes
   * quiet exactly when ingestion is down, so `alertEmail` stays the one that
   * matters.
   */
  readonly agentAlertEmail?: string;
}

/**
 * Permission groups of a stage's deploy token, minted per deploy for hours
 * (ADR 0012) by `scripts/mint-<stage>-token.mjs`: account groups on the
 * account, zone groups on the stage's mail zone only.
 */
export interface DeployTokenPermissions {
  readonly account: ReadonlyArray<string>;
  readonly zone: ReadonlyArray<string>;
}

const DEPLOY_TOKENS = {
  // What the 2026-12-08 agent API deploy used (docs/features/14-infrastructure.md).
  // DNS Write and Email Sending are for `send.quickcloud.dev`; Secrets Store
  // Write copies the DNS-read token before a first deploy.
  skeleton: {
    account: [
      "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write",
      "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write",
      "Secrets Store Read", "Secrets Store Write", "Email Sending Read", "Email Sending Write",
      "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read", "Account Analytics Read",
      // The alerts (ADR 0011): Monitors and the Issues policy (Notifications);
      // the Issues automation is a Workers Observability write (first deploy, 2026-12-09).
      "Notifications Write", "Workers Observability Write",
    ],
    zone: [
      "Zone Read", "DNS Read", "DNS Write", "Email Routing Rules Read", "Email Routing Rules Write",
      "Zone Settings Read", "Zone Settings Write", "Workers Routes Read", "Workers Routes Write",
    ],
  },
  // `bnq.pt` also holds client-site DNS: never DNS Write (ADR 0012). No
  // sending subdomain, so no Email Sending; Email Routing itself is switched
  // on outside the stack (ADR 0003), so no Zone Settings Write; the stack only
  // looks the DNS-read token up; Cloudflare also requires Secrets Store Write
  // to authorize its Worker binding (observed first production deploy, 2026-12-11). Cloudflare's API lists
  // Workers Scripts Write as enough to attach the custom domain; if the first
  // deploy shows otherwise, attach `agent-inbox.bnq.pt` once outside the stack
  // (docs/features/14-infrastructure.md) rather than widening this list.
  production: {
    account: [
      "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write",
      "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write",
      "Secrets Store Read", "Secrets Store Write", "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read",
      "Account Analytics Read", "Notifications Write", "Workers Observability Write",
    ],
    zone: [
      "Zone Read", "DNS Read", "Email Routing Rules Read", "Email Routing Rules Write",
      "Zone Settings Read", "Workers Routes Read", "Workers Routes Write",
    ],
  },
} as const satisfies Record<StageName, DeployTokenPermissions>;

/** The addresses the stage's Worker may send people's answers from (ADR 0019). */
export const attendedAddressesOf = (stage: StageName): ReadonlyArray<string> => STAGES[stage].attendedAddresses;

export const assistedAddressesOf = (stage: StageName): ReadonlyArray<string> => STAGES[stage].assistedAddresses;

/** Every stage's mail domain and agent hostname: hosts a feed URL may never name (ADR 0016). */
export const STAGE_HOSTNAMES: ReadonlyArray<string> = Object.values(STAGES).flatMap((row) => [row.mailDomain, row.agentHostname]);

export const deployTokenPermissions = (stage: StageName): DeployTokenPermissions => DEPLOY_TOKENS[stage];

const isStageName = (stage: string): stage is StageName => (STAGE_NAMES as ReadonlyArray<string>).includes(stage);

/** The stage's configuration; throws for a stage not in the table or an environment value that is missing. */
export const resolveStage = (stage: string, env: Readonly<Record<string, string | undefined>>): StageConfig => {
  if (!isStageName(stage)) throw new Error(`Refusing to deploy stage '${stage}'; allowed: ${STAGE_NAMES.join(", ")}`);
  const row: StageRow = STAGES[stage];
  const zoneId = env.MAIL_ZONE_ID ?? "";
  if (zoneId === "") throw new Error(`Set MAIL_ZONE_ID to the zone id of ${row.mailDomain}`);
  const alertEmail = env.ALERT_EMAIL ?? "";
  if (alertEmail === "") throw new Error(`Set ALERT_EMAIL to the ${stage} stage's alert address`);
  const agentAlertEmail = env.ALERT_EMAIL_AGENT ?? "";
  if (agentAlertEmail === "") return { name: stage, ...row, zoneId, alertEmail };
  if (row.releaseGuard) throw new Error(`Unset ALERT_EMAIL_AGENT: the ${stage} stage e-mails alerts only to ALERT_EMAIL`);
  if (!agentAlertEmail.endsWith(`@${row.mailDomain}`)) {
    throw new Error(`ALERT_EMAIL_AGENT must be an inbox on ${row.mailDomain}, which an agent can read`);
  }
  return { name: stage, ...row, zoneId, alertEmail, agentAlertEmail };
};
