import { useState, type ReactNode } from "react";
import { messageOf, type Host, type ServerState } from "../../shared/host";
import { WORDS } from "../../shared/words";
import { PageHead } from "../ui";

/** What the app says about its server. */
export function serverLine(state: ServerState): string {
  if (state.state === "running") return state.kind === "local" ? `${WORDS.thisComputer} · ${state.url}` : state.url;
  if (state.state === "unpaired") return state.message ?? `${WORDS.pair}: ${state.address ?? WORDS.server}`;
  return state.message;
}

/**
 * Which server the app uses: this computer's (started when none runs), or
 * another one paired with the link `operad pair` shows there, or its address
 * and token.
 */
export function ServerPage(props: {
  readonly host: Host;
  readonly state: ServerState;
  readonly onState: (state: ServerState) => void;
}): ReactNode {
  const [link, setLink] = useState("");
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (call: () => Promise<ServerState>): Promise<void> => {
    setBusy(true);
    try {
      props.onState(await call());
    } catch (error) {
      props.onState({ state: "failed", message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page server-page">
      <PageHead title={WORDS.server} />
      <p className={props.state.state === "running" ? "muted" : "refusal"} role="status">
        {serverLine(props.state)}
      </p>
      <section className="panel">
        <h2>{WORDS.thisComputer}</h2>
        <button type="button" disabled={busy} onClick={() => void run(() => props.host.useLocal())}>
          {WORDS.thisComputer}
        </button>
      </section>
      <form
        className="panel"
        onSubmit={(event) => {
          event.preventDefault();
          const input = link.trim() !== "" ? { link } : { address, token };
          void run(() => props.host.pair(input));
        }}
      >
        <h2>{WORDS.pair}</h2>
        <label>
          {WORDS.pairingLink}
          <input value={link} placeholder="operad://pair?url=…&token=…" onChange={(event) => setLink(event.currentTarget.value)} />
        </label>
        <label>
          {WORDS.address}
          <input value={address} placeholder="http://192.168.1.2:8766" onChange={(event) => setAddress(event.currentTarget.value)} />
        </label>
        <label>
          {WORDS.token}
          <input type="password" value={token} onChange={(event) => setToken(event.currentTarget.value)} />
        </label>
        <button type="submit" disabled={busy || (link.trim() === "" && (address.trim() === "" || token.trim() === ""))}>
          {WORDS.pair}
        </button>
      </form>
    </div>
  );
}
