// How the phone's keyboard treats the fields of Pair: an address and a token
// are typed as they are, so nothing capitalises, corrects or offers to save
// them, and the address has the keyboard of a URL. The board's token is shown,
// not hidden.

export interface PairKeyboard {
  readonly autoCapitalize: "none";
  readonly autoCorrect: false;
  /** "off": the system does not offer to fill or to save a password. */
  readonly autoComplete: "off";
  readonly keyboardType: "default" | "url";
}

/** The keyboard of the Pair field of `field`. */
export function pairKeyboard(field: "address" | "token"): PairKeyboard {
  return { autoCapitalize: "none", autoCorrect: false, autoComplete: "off", keyboardType: field === "address" ? "url" : "default" };
}
