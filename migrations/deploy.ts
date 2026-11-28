import * as anchor from "@coral-xyz/anchor";

module.exports = async function (provider: anchor.AnchorProvider) {
  anchor.setProvider(provider);

  // The program has no global initialization; merchants register with their chosen mint.
  anchor.workspace.MerchantSettlement;
};
