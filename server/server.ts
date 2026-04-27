// Tiny demo WebSocket server that drives the Avatar Visual Runtime.
// Connect to ws://localhost:3001/session/<id> and the server will:
//   1. push a periodic scripted scene to every client
//   2. broadcast any JSON message it receives to all clients
// Usage:  npm run server
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.WS_PORT ?? 3001);
const wss = new WebSocketServer({ port: PORT, path: undefined });

console.log(`[avr-server] listening on ws://localhost:${PORT}`);

const clients = new Set<WebSocket>();

wss.on("connection", (socket, req) => {
  clients.add(socket);
  console.log(`[avr-server] connect ${req.url} (total=${clients.size})`);

  socket.on("close", () => {
    clients.delete(socket);
    console.log(`[avr-server] disconnect (total=${clients.size})`);
  });

  socket.on("message", (raw) => {
    const text = raw.toString();
    // re-broadcast (so multiple browser tabs share a feed)
    for (const c of clients) {
      if (c.readyState === WebSocket.OPEN) c.send(text);
    }
  });

  // Greet
  socket.send(JSON.stringify({ type: "scene", background: "studio", mood: "warm" }));
  socket.send(JSON.stringify({ type: "state", emotion: "happy", intensity: 0.9 }));
});

// Scripted demo loop — broadcasts every 5s.
type Step =
  | { type: "state"; emotion: string; intensity?: number; gaze?: string; speaking?: boolean }
  | { type: "expression"; name: string; duration?: number }
  | { type: "scene"; background?: string; mood?: string }
  | { type: "effect"; name: string; duration?: number }
  | { type: "prop"; name: string; position?: string; duration?: number };

const SCRIPT: Step[] = [
  { type: "scene", background: "day", mood: "warm" },
  { type: "state", emotion: "happy", speaking: true, intensity: 1 },
  { type: "effect", name: "sparkle", duration: 900 },
  { type: "state", emotion: "thinking", speaking: false, gaze: "up_right" },
  { type: "prop", name: "question_mark", position: "above_head", duration: 1800 },
  { type: "state", emotion: "surprised", intensity: 1, gaze: "center" },
  { type: "effect", name: "flash" },
  { type: "scene", background: "sunset", mood: "dramatic" },
  { type: "state", emotion: "shy", speaking: false, intensity: 1 },
  { type: "prop", name: "heart", position: "above_head", duration: 1800 },
  { type: "state", emotion: "sad", intensity: 0.9, gaze: "down" },
  { type: "scene", background: "night", mood: "cool" },
  { type: "state", emotion: "angry", intensity: 1 },
  { type: "effect", name: "shake" },
  { type: "state", emotion: "neutral", speaking: false },
];

let cursor = 0;
setInterval(() => {
  if (clients.size === 0) return;
  const msg = SCRIPT[cursor % SCRIPT.length];
  cursor++;
  const text = JSON.stringify(msg);
  for (const c of clients) {
    if (c.readyState === WebSocket.OPEN) c.send(text);
  }
}, 3500);
