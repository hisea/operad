// The settings page's Tailnet section (boards SettingsTailnet*): the paired
// computer's tailnet node as the server reports it. The switch shows the
// server's setting, never a wish: a change is asked of the server, the section
// waits for its answer, and a refused change leaves the setting as it was with
// the server's own line. The login link is only opened, never kept.
import { OperadApiError, type ChangeEvent, type OperadClient, type TailnetStatus } from "../api/operad-api";
import { Answers, CoalescedRead, type Change, type ReadClock } from "./changes";
import { messageOf, type ServerState } from "./host";
import { httpsLink } from "./links";
import { cleanLine, cleanText } from "./untrusted";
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

/** A value of the node: `value` is what a pill copies, whole; `shown` is what it draws, which may be shortened. */
export interface Shown {
  readonly value: string;
  readonly shown: string;
}

/** The most characters of a name or an address that are drawn. */
export const SHOWN_MAX = 40;

function shownOf(text: string | undefined): Shown | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  const line = cleanText(text, SHOWN_MAX + 1);
  return { value: text, shown: [...line].length > SHOWN_MAX ? `${[...line].slice(0, SHOWN_MAX - 1).join("")}…` : line };
}

/** The rows under the switch, by state. */
export type TailnetRows =
  | { readonly kind: "off" }
  | { readonly kind: "login" }
  | { readonly kind: "running"; readonly name: Shown | undefined; readonly address: Shown | undefined }
  | { readonly kind: "stopped"; readonly note: string | undefined };

/** Which rows stand under the switch: none when the node is off, else by the node's state. */
export function rowsOf(setting: TailnetSetting): TailnetRows {
  if (!setting.enabled) return { kind: "off" };
  if (setting.state === "needs login") return { kind: "login" };
  if (setting.state === "running") {
    return { kind: "running", name: shownOf(setting.hostname), address: shownOf(setting.address) };
  }
  const note = setting.note === undefined ? "" : cleanLine(setting.note);
  return { kind: "stopped", note: note === "" ? undefined : note };
}

/** The caption's computer: "This computer" when the paired server runs here, else the address the app shows for it elsewhere. */
export function computerOf(state: ServerState | undefined): string {
  return state?.state === "running" && state.kind === "remote" ? state.url : WORDS.thisComputer;
}

/** True when the change may be the tailnet login appearing or going away, the node's state changing, or a reconnect after which anything may have changed. */
export function touchesLogin(change: Change): boolean {
  return change.reconnected || change.events.some((event: ChangeEvent) => event.type === "login");
}

/** The section's state for the server in use. */
export class TailnetNode {
  private view: TailnetView = { available: false, setting: undefined, busy: false, refusal: undefined };
  private readonly answers = new Answers();
  /** Moves when a change starts and when it settles: a read that began under another number is out of date. */
  private epoch = 0;
  /** The server answered 404: it does not know the route. */
  private unknown = false;

  constructor(
    private readonly client: TailnetClient,
    private readonly onChange: (view: TailnetView) => void,
  ) {}

  current(): TailnetView {
    return this.view;
  }

  /** The server said it does not have the routes. */
  missing(): boolean {
    return this.unknown;
  }

  private set(next: Partial<TailnetView>): void {
    this.view = { ...this.view, ...next };
    this.onChange(this.view);
  }

  /**
   * Reads the setting. A read that began before or during a change is dropped, whatever the
   * order of the answers. A server that does not know the route (404) leaves the section out;
   * a read that fails for another reason leaves it unlisted for now (see `retryOnReconnect`).
   */
  async read(): Promise<void> {
    const ticket = this.answers.ticket();
    // A read that begins while a change is on its way is out of date whatever happens next.
    const began = this.view.busy ? -1 : this.epoch;
    try {
      const status = await this.client.readTailnetSettings();
      if (began === this.epoch && this.answers.accept(ticket)) {
        this.unknown = false;
        this.set({ available: true, setting: settingOf(status) });
      }
    } catch (error) {
      if (began !== this.epoch || !this.answers.accept(ticket)) return;
      if (error instanceof OperadApiError && error.status === 404) this.unknown = true;
      if (this.view.setting === undefined) this.set({ available: false });
    }
  }

  /** Reads again when the stream reconnects, while the section is unlisted for a passing reason; not for a server that does not know the route. Returns what stops it. */
  retryOnReconnect(subscribe: (listener: (change: Change) => void) => () => void): () => void {
    return subscribe((change) => {
      if (change.reconnected && !this.view.available && !this.unknown) void this.read();
    });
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
    this.epoch += 1;
    this.set({ busy: true, refusal: undefined });
    const ticket = this.answers.ticket();
    try {
      const status = await send();
      this.epoch += 1;
      if (this.answers.accept(ticket)) this.set({ setting: settingOf(status) });
      this.set({ busy: false });
    } catch (error) {
      // The setting stays as the server has it; the server's line is shown as it came.
      this.epoch += 1;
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
   * login link appeared or went away, or the state, name or address changed, so a
   * login finished in the browser shows by itself, and a reconnect reads once. It
   * never asks on a timer. Returns what stops it.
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
