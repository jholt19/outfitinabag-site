export const accounts = ["acct_1Un0A0D7dkWOv5rY", "acct_1UpfFeD4pKUBxMnK"] as const;
export const orders = {
  A: { charge: 7200, discount: 800, lines: [
    ["oiab-finance-a-one", 0, 1, 4500, 900],
    ["oiab-finance-a-two", 1, 1, 2700, 540],
  ] },
  B: { charge: 6000, discount: 0, lines: [["oiab-finance-b-two", 1, 2, 6000, 1200]] },
} as const;
