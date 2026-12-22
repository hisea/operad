/**
 * The types the Native Shell app shares with its logic: the saved server
 * choice, the app's standing with its server, the page the menu bar opens,
 * what a person gives to pair, and a readable message for an error.
 */

/** Which server the app uses: this computer's, or another one paired by its address. */
export type Choice = { readonly kind: "local" } | { readonly kind: "remote"; readonly address: string };

/** Where the app stands with its server. */
export type ServerState =
  | { readonly state: "running"; readonly kind: "local" | "remote"; readonly url: string }
  /** No token for the server, or the server refused it: pair again. */
  | {
      readonly state: "unpaired";
      readonly address?: string;
      readonly message?: string;
      /** The saved address is one plain HTTP is refused for: nothing was sent, and the token is kept. */
      readonly plainHttp?: true;
    }
  | { readonly state: "failed"; readonly message: string };

/** A page the menu bar asks the app to show. */
export type OpenTarget = { readonly page: "inbox" } | { readonly page: "settings" } | { readonly page: "chat"; readonly chat: string };

/** What a person gives to pair with another server. */
export interface PairInput {
  /** The pairing link `operad pair` shows (`operad://pair?url=…&token=…`). */
  readonly link?: string;
  readonly address?: string;
  readonly token?: string;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
