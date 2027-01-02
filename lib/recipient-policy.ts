const domains = ["example.com", "example.net", "example.org"];

export function reservedRecipient(email: string) {
  const domain = email.trim().toLowerCase().split("@").pop() ?? "";
  return domains.some(value => domain === value || domain.endsWith("." + value));
}

// Filter before applying batch limits so historical fixtures cannot starve real work.
export const excludedRecipients = domains.flatMap(domain =>
  ["@", "."].map(prefix => ({ email: { endsWith: prefix + domain, mode: "insensitive" as const } })));
