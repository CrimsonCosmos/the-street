import PartySocket from "partysocket";
import { toPresenceRow, type PresenceConnection, type PresenceRow, type RiderState, type ServerMessage } from "./presenceTypes";

const PARTYKIT_HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST || "localhost:1999";

export function connectPartyKitPresence(onUpdate: (rows: PresenceRow[]) => void): PresenceConnection {
  const riders = new Map<string, PresenceRow>();
  const emit = () => onUpdate(Array.from(riders.values()));

  const socket = new PartySocket({ host: PARTYKIT_HOST, room: "city" });

  socket.addEventListener("message", (event: MessageEvent) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (msg.type) {
      case "snapshot":
        riders.clear();
        for (const r of msg.riders) riders.set(r.id, toPresenceRow(r));
        emit();
        break;
      case "join":
      case "move":
        riders.set(msg.rider.id, toPresenceRow(msg.rider));
        emit();
        break;
      case "leave":
        riders.delete(msg.id);
        emit();
        break;
    }
  });

  return {
    send: (x: number, z: number, yaw: number, state: RiderState) => {
      if (socket.readyState !== socket.OPEN) return;
      socket.send(JSON.stringify({ type: "move", x, z, yaw, state }));
    },
    disconnect: () => socket.close(),
  };
}
