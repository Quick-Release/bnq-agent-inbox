// Mints a stage's deploy token (ADR 0012) through scripts/mint-token.mjs, with
// the permission groups listed for the stage in stages.ts and zone groups on
// the stage's mail zone (MAIL_ZONE_ID) only. Called by scripts/mint-<stage>-token.mjs;
// extra arguments (for example `--hours 2`) go to mint-token.mjs. The token
// manager comes on stdin; the new token's value goes to stdout, its id to stderr.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deployTokenPermissions } from "../stages.ts";

export const mintStageToken = (stage) => {
  const zone = process.env.MAIL_ZONE_ID;
  if (!zone) { console.error(`Set MAIL_ZONE_ID to the ${stage} stage's zone id (docs/agents/cloudflare-credentials.md)`); process.exit(1); }
  const { account, zone: zoneGroups } = deployTokenPermissions(stage);
  const args = [
    fileURLToPath(new URL("./mint-token.mjs", import.meta.url)),
    "--name", `${stage} deploy`,
    ...account.flatMap((group) => ["--account", group]),
    "--zone", zone,
    ...zoneGroups.flatMap((group) => ["--zone-group", group]),
    ...process.argv.slice(2),
  ];
  const { status } = spawnSync(process.execPath, args, { stdio: "inherit" });
  process.exit(status ?? 1);
};
