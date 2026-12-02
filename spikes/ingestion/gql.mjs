#!/usr/bin/env node
// GraphQL Analytics helper (spike 0003): node gql.mjs <query-file.graphql> [vars-json]
import { readFileSync } from "node:fs";
const [file, vars = "{}"] = process.argv.slice(2);
const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify({ query: readFileSync(file, "utf8"), variables: JSON.parse(vars) }),
});
console.log(JSON.stringify(await res.json(), null, 1));
