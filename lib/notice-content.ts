export const noticeCopy = {
  shipping: "A shipment is on its way.",
  delivery: "A shipment has been delivered.",
  approvedReturn: (deadline: string) => `Your return was approved. Ship it before ${deadline}. View instructions in your account.`,
  refund: "Your refund was processed.",
  vendor: "Your OutfitInABag vendor account has been approved. Open your dashboard to manage your bundles and inventory.",
};

export function noticeText(message: string) {
  return message + "\n\nOpen your OutfitInABag account for details.";
}
