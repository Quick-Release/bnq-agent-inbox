#!/usr/bin/env node
// Mints a deploy token for the `production` stage (bnq.pt), 4 h by default
// (`--hours`, at most 72). Its permission groups are the `production` row of
// DEPLOY_TOKENS in stages.ts: never DNS Write, because bnq.pt also holds
// client-site DNS (ADR 0012), and no Email Sending. Run with the production
// Sigillo env (MAIL_ZONE_ID of bnq.pt, ALERT_EMAIL, CLOUDFLARE_ACCOUNT_ID; not created yet):
//
//   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <BNQ Agent Inbox> --env ops --raw \
//     | sigillo run -p <BNQ Agent Inbox> --env <production env> --command 'node scripts/mint-production-token.mjs' \
//     | sigillo secrets set PRODUCTION_CLOUDFLARE_API_TOKEN -p <BNQ Agent Inbox> --env <production env>
import { mintStageToken } from "./mint-stage-token.mjs";

mintStageToken("production");
