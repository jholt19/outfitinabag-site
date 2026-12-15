type Identity = {
  primaryEmailAddressId: string | null;
  emailAddresses: {
    id: string;
    emailAddress: string;
    verification: { status: string } | null;
  }[];
};

export function verifiedPrimaryEmail(user: Identity | null) {
  const address = user?.emailAddresses.find(
    (email) => email.id === user.primaryEmailAddressId
  );
  return address?.verification?.status === "verified"
    ? address.emailAddress.trim().toLowerCase()
    : null;
}

export function isAdminIdentity(user: Identity | null, allowlist = "") {
  const email = verifiedPrimaryEmail(user);
  return email !== null && allowlist.split(",").some(
    (entry) => entry.trim().toLowerCase() === email
  );
}

export const approvedVendorStatus = { equals: "approved", mode: "insensitive" } as const;

export function claimableVendor(vendorId: string, verifiedEmail: string) {
  return {
    id: vendorId,
    email: { equals: verifiedEmail, mode: "insensitive" as const },
    clerkUserId: null,
    status: approvedVendorStatus,
  };
}

export function ownedVendor(userId: string, vendorId?: string) {
  return { clerkUserId: userId, status: approvedVendorStatus, ...(vendorId === undefined ? {} : { id: vendorId }) };
}

export function ownedOrder(userId: string, orderId?: string) {
  return { clerkUserId: userId, ...(orderId === undefined ? {} : { id: orderId }) };
}
