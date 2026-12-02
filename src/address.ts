/**
 * Recipient normalisation (ADR 0001). Email Routing passes the local part's
 * case and any `+tag` through unchanged (spike 0001), so the Worker lower-cases
 * the local part and strips the tag itself.
 */
export const normaliseRecipient = (
  to: string,
  mailDomain: string,
): { readonly localPart: string } | undefined => {
  const at = to.lastIndexOf("@");
  if (at <= 0) return undefined;
  const domain = to.slice(at + 1).toLowerCase();
  if (domain !== mailDomain.toLowerCase()) return undefined;
  const local = to.slice(0, at).toLowerCase();
  const plus = local.indexOf("+");
  const localPart = plus === -1 ? local : local.slice(0, plus);
  return localPart.length > 0 ? { localPart } : undefined;
};

/** Local parts we accept at provisioning time: letters, digits, dot, dash. */
export const isValidLocalPart = (localPart: string): boolean =>
  /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/.test(localPart) && !localPart.includes("..");
