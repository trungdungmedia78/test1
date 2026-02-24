import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { createServer as createViteServer } from "vite";
import path from "path";

async function startServer() {
  const app = express();
  const server = createServer(app);
  const wss = new WebSocketServer({ server });

  const PORT = 3000;

  // Signaling state
  const rooms = new Map<string, Set<WebSocket & { id: string }>>();

  wss.on("connection", (ws: WebSocket & { id: string }) => {
    ws.id = Math.random().toString(36).substring(7);
    let currentRoom: string | null = null;

    ws.on("message", (data) => {
      const message = JSON.parse(data.toString());

      if (message.type === "join") {
        currentRoom = message.room;
        if (!rooms.has(currentRoom!)) {
          rooms.set(currentRoom!, new Set());
        }
        rooms.get(currentRoom!)!.add(ws);
        console.log(`User ${ws.id} joined room: ${currentRoom}`);
        
        // Notify others in room about the new peer
        rooms.get(currentRoom!)!.forEach(client => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: "peer-joined", peerId: ws.id }));
          }
        });

        // Send existing peers to the new peer
        const existingPeers = Array.from(rooms.get(currentRoom!)!)
          .filter(client => client !== ws)
          .map(client => client.id);
        
        ws.send(JSON.stringify({ type: "room-info", peers: existingPeers, yourId: ws.id }));
      }

      if (message.type === "signal" && currentRoom) {
        // Send signal to a specific peer or broadcast if no target
        const targetId = message.to;
        rooms.get(currentRoom!)!.forEach(client => {
          if (client.readyState === WebSocket.OPEN) {
            if (targetId) {
              if (client.id === targetId) {
                client.send(JSON.stringify({ 
                  type: "signal", 
                  data: message.data,
                  from: ws.id 
                }));
              }
            } else if (client !== ws) {
              // Broadcast if no target (fallback)
              client.send(JSON.stringify({ 
                type: "signal", 
                data: message.data,
                from: ws.id 
              }));
            }
          }
        });
      }
    });

    ws.on("close", () => {
      if (currentRoom && rooms.has(currentRoom)) {
        rooms.get(currentRoom)!.delete(ws);
        
        // Notify others
        rooms.get(currentRoom)!.forEach(client => {
          if (client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: "peer-left", peerId: ws.id }));
          }
        });

        if (rooms.get(currentRoom)!.size === 0) {
          rooms.delete(currentRoom);
        }
      }
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(process.cwd(), "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(process.cwd(), "dist", "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
