export const noticeCopy = {
  shipping: "A shipment is on its way.",
  delivery: "A shipment has been delivered.",
  approvedReturn: (deadline: string) =>
    `We approved your OutfitInABag return request.\n\nBefore packing your item, open Shipments and returns in your account and follow the instructions for this return.\n\nShip before ${deadline}.`,
  refund: "Your refund was processed.",
  vendor: "Welcome to OutfitInABag! We approved your vendor application.\n\nSign in and open your Vendor Dashboard to review your profile, add outfits and manage inventory.",
};

export function approvalSubject(message: string) {
  if (message.startsWith("We approved your OutfitInABag return request.")) return "Your OutfitInABag return instructions";
  if (message.startsWith(noticeCopy.vendor)) return "Welcome to OutfitInABag as a vendor";
}

export function noticeText(message: string) {
  if (approvalSubject(message)) return message + "\n\nThe OutfitInABag team";
  return message + "\n\nOpen your OutfitInABag account for details.";
}
