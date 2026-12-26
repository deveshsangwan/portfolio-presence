import { PresenceClient } from "./presence-client";
import { presence } from "../lib/presence";

export default async function Page() {
  const snapshot = await presence.getSnapshot();

  return (
    <main>
      <h1>portfolio-presence</h1>
      <PresenceClient initialSnapshot={snapshot} />
    </main>
  );
}
