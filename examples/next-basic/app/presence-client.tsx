"use client";

import type { PresenceSnapshot } from "portfolio-presence";
import { usePresence } from "portfolio-presence/react";

export function PresenceClient({
  initialSnapshot
}: {
  initialSnapshot: PresenceSnapshot;
}) {
  const { snapshot, status } = usePresence("/api/presence", {
    initialSnapshot,
    refreshIntervalMs: 60_000,
    revalidateOnMount: true
  });

  return (
    <>
      <ul>
        {snapshot?.cards.map((card) => (
          <li key={card.kind}>
            {card.label}: {card.title}
            {card.kind === "listening" && card.artist && ` by ${card.artist}`}
          </li>
        ))}
      </ul>
      <p>Client status: {status}</p>
    </>
  );
}
