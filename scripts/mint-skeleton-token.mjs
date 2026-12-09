#!/usr/bin/env node
// Mints a deploy token for the `skeleton` stage (quickcloud.dev), 4 h by
// default (`--hours`, at most 72). Its permission groups are the `skeleton`
// row of DEPLOY_TOKENS in stages.ts: the full stack, plus DNS Write and Email
// Sending for the test sending subdomain. Run with Sigillo `dev` (MAIL_ZONE_ID,
// CLOUDFLARE_ACCOUNT_ID):
//
//   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <BNQ Agent Inbox> --env ops --raw \
//     | sigillo run -p <BNQ Agent Inbox> --env dev --command 'node scripts/mint-skeleton-token.mjs' \
//     | sigillo secrets set SKELETON_CLOUDFLARE_API_TOKEN -p <BNQ Agent Inbox> --env dev
import { mintStageToken } from "./mint-stage-token.mjs";

mintStageToken("skeleton");
