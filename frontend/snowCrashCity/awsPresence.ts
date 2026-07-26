import { toPresenceRow, type PresenceConnection, type PresenceRow, type RiderState, type ServerMessage } from "./presenceTypes";
import { staleRowIds } from "@/lib/streetPresence/staleness";

const STREET_WS_URL = process.env.NEXT_PUBLIC_STREET_WS_URL || "";

const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 10000;
const PRUNE_SWEEP_INTERVAL_MS = 2000;

/**
 * AWS API Gateway WebSocket + Lambda presence backend (see infra/lambda/
 * connect.ts, move.ts, disconnect.ts) - replaces PartyKit. PartySocket
 * handles reconnection automatically; a raw WebSocket doesn't, so that's
 * hand-rolled here with exponential backoff + jitter rather than pulling in
 * a dependency for something this contained.
 *
 * Wire protocol matches party/presence.ts exactly - routeSelectionExpression
 * is set to "$request.body.type" in the CDK stack specifically so both
 * directions use the same {type: "..."} shape PartyKit already used, rather
 * than API Gateway's default action-field convention.
 */
export function connectAwsPresence(onUpdate: (rows: PresenceRow[]) => void): PresenceConnection {
  const riders = new Map<string, PresenceRow>();
  const lastUpdatedMs = new Map<string, number>();
  const emit = () => onUpdate(Array.from(riders.values()));
  const setRow = (id: string, row: PresenceRow) => {
    riders.set(id, row);
    lastUpdatedMs.set(id, Date.now());
  };
  const deleteRow = (id: string) => {
    riders.delete(id);
    lastUpdatedMs.delete(id);
  };

  // The sharded server only pushes corrections for riders near YOUR notify
  // window - a rider who wanders out of it (or whose connection died
  // ungracefully) leaves a row here that no future message will ever fix.
  // Expire those by silence instead: every client keepalives at least every
  // NET_KEEPALIVE_INTERVAL_MS, so a row this stale is provably out of range
  // or gone - see lib/streetPresence/staleness.ts for the full contract.
  const pruneTimer = setInterval(() => {
    const stale = staleRowIds(lastUpdatedMs, Date.now());
    if (stale.length === 0) return;
    for (const id of stale) deleteRow(id);
    emit();
  }, PRUNE_SWEEP_INTERVAL_MS);

  let socket: WebSocket | null = null;
  let closedByCaller = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = () => {
    if (closedByCaller) return;
    const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempt);
    const jitter = delay * (0.5 + Math.random() * 0.5); // avoid every tab reconnecting in lockstep after a shared outage
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(connect, jitter);
  };

  function connect() {
    if (closedByCaller || !STREET_WS_URL) return;
    socket = new WebSocket(STREET_WS_URL);

    socket.addEventListener("open", () => {
      reconnectAttempt = 0;
    });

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
          lastUpdatedMs.clear();
          for (const r of msg.riders) setRow(r.id, toPresenceRow(r));
          emit();
          break;
        case "join":
        case "move":
          setRow(msg.rider.id, toPresenceRow(msg.rider));
          emit();
          break;
        case "leave":
          deleteRow(msg.id);
          emit();
          break;
      }
    });

    // "close" fires after any disconnect, including a clean one from our
    // own disconnect() call - closedByCaller is what actually prevents
    // reconnecting in that case, not the close event itself.
    socket.addEventListener("close", scheduleReconnect);
    socket.addEventListener("error", () => socket?.close());
  }

  connect();

  return {
    send: (x: number, z: number, yaw: number, state: RiderState) => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "move", x, z, yaw, state }));
    },
    disconnect: () => {
      closedByCaller = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pruneTimer);
      socket?.close();
    },
  };
}
