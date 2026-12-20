// The settings page's Tailnet section (boards SettingsTailnet*): the paired
// computer's tailnet node as the server reports it. The switch shows the
// server's setting, never a wish: a change is asked of the server, the section
// waits for its answer, and a refused change leaves the setting as it was with
// the server's own line. The login link is only opened, never kept.
import type { ChangeEvent, OperadClient, TailnetStatus } from "../api/operad-api";
import { Answers, CoalescedRead, type Change, type ReadClock } from "./changes";
import { messageOf, type ServerState } from "./host";
import { httpsLink } from "./links";
import { cleanLine, cleanName } from "./untrusted";
import { WORDS } from "./words";

/** What the section keeps of an answer: the setting and the state, and never the login link. */
export interface TailnetSetting {
  readonly enabled: boolean;
  readonly state: TailnetStatus["state"];
  readonly hostname?: string;
  readonly address?: string;
  readonly note?: string;
}

/** What the section draws. */
export interface TailnetView {
  /** The server has the routes and answered: the section is listed. */
  readonly available: boolean;
  /** The server's setting; undefined until it answered. */
  readonly setting: TailnetSetting | undefined;
  /** A change is on its way: the switch and the buttons take no press. */
  readonly busy: boolean;
  /** The server's line for the change it refused, as it came. */
  readonly refusal: string | undefined;
}

/** The part of the client the section uses. */
export type TailnetClient = Pick<OperadClient, "readTailnetSettings" | "writeTailnetSettings" | "logOutTailnet">;

/** What an answer of the server leaves in the section: only the fields the section shows. */
export function settingOf(status: TailnetStatus): TailnetSetting {
  return {
    enabled: status.enabled,
    state: status.state,
    ...(status.hostname === undefined ? {} : { hostname: status.hostname }),
    ...(status.address === undefined ? {} : { address: status.address }),
    ...(status.note === undefined ? {} : { note: status.note }),
  };
}

/** The rows under the switch, by state. */
export type TailnetRows =
  | { readonly kind: "off" }
  | { readonly kind: "login" }
  | { readonly kind: "running"; readonly name: string | undefined; readonly address: string | undefined }
  | { readonly kind: "stopped"; readonly note: string | undefined };

/** Which rows stand under the switch: none when the node is off, else by the node's state. */
export function rowsOf(setting: TailnetSetting): TailnetRows {
  if (!setting.enabled) return { kind: "off" };
  if (setting.state === "needs login") return { kind: "login" };
  if (setting.state === "running") {
    const name = setting.hostname === undefined ? "" : cleanName(setting.hostname);
    const address = setting.address === undefined ? "" : cleanName(setting.address);
    return { kind: "running", name: name === "" ? undefined : name, address: address === "" ? undefined : address };
  }
  const note = setting.note === undefined ? "" : cleanLine(setting.note);
  return { kind: "stopped", note: note === "" ? undefined : note };
}

/** The caption's computer: "This computer" when the paired server runs here, else the address the app shows for it elsewhere. */
export function computerOf(state: ServerState | undefined): string {
  return state?.state === "running" && state.kind === "remote" ? state.url : WORDS.thisComputer;
}

/** True when the change may be the tailnet login appearing, going away, or a reconnect after which anything may have changed. */
export function touchesLogin(change: Change): boolean {
  return change.reconnected || change.events.some((event: ChangeEvent) => event.type === "login");
}

/** The section's state for the server in use. */
export class TailnetNode {
  private view: TailnetView = { available: false, setting: undefined, busy: false, refusal: undefined };
  private readonly answers = new Answers();

  constructor(
    private readonly client: TailnetClient,
    private readonly onChange: (view: TailnetView) => void,
  ) {}

  current(): TailnetView {
    return this.view;
  }

  private set(next: Partial<TailnetView>): void {
    this.view = { ...this.view, ...next };
    this.onChange(this.view);
  }

  /** Reads the setting. A server without the routes, or one that does not answer, leaves the section unlisted while nothing was read. */
  async read(): Promise<void> {
    const ticket = this.answers.ticket();
    try {
      const status = await this.client.readTailnetSettings();
      // While a change is on its way its own answer is the one to show.
      if (!this.view.busy && this.answers.accept(ticket)) this.set({ available: true, setting: settingOf(status) });
    } catch {
      if (!this.view.busy && this.answers.accept(ticket) && this.view.setting === undefined) this.set({ available: false });
    }
  }

  /** Asks the server to turn the node on or off. */
  change(enabled: boolean): Promise<void> {
    return this.ask(() => this.client.writeTailnetSettings({ enabled }));
  }

  /** Asks the server to log the node out. */
  logOut(): Promise<void> {
    return this.ask(() => this.client.logOutTailnet());
  }

  private async ask(send: () => Promise<TailnetStatus>): Promise<void> {
    if (this.view.busy || this.view.setting === undefined) return;
    this.set({ busy: true, refusal: undefined });
    const ticket = this.answers.ticket();
    try {
      const status = await send();
      if (this.answers.accept(ticket)) this.set({ setting: settingOf(status) });
      this.set({ busy: false });
    } catch (error) {
      // The setting stays as the server has it; the server's line is shown as it came.
      this.set({ busy: false, refusal: cleanLine(messageOf(error)) });
    }
  }

  /**
   * Opens the login page: the link is read from the server now and handed to `open`
   * at once, only when it is https. It is not kept, shown or written anywhere.
   */
  async logIn(open: (url: string) => void): Promise<boolean> {
    let status: TailnetStatus;
    try {
      status = await this.client.readTailnetSettings();
    } catch {
      return false;
    }
    const url = status.loginUrl === undefined ? undefined : httpsLink(status.loginUrl);
    if (url === undefined) return false;
    open(url);
    return true;
  }

  /**
   * Follows the server while the section is open: the change stream says when the
   * login link appeared or went away, so a login finished in the browser shows by
   * itself, and a reconnect reads once. It never asks on a timer. Returns what stops it.
   */
  follow(subscribe: (listener: (change: Change) => void) => () => void, clock: ReadClock): () => void {
    const reading = new CoalescedRead(() => this.read(), clock);
    const stop = subscribe((change) => {
      if (touchesLogin(change)) reading.request();
    });
    return () => {
      stop();
      reading.dispose();
    };
  }
}
