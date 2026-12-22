import { config } from "./settings.js";
import { db } from "./db.js";
import { server } from "./app.js";
import { flushEmailOutbox } from "./mailer.js";

server.listen(config.port, config.host, () => {
  console.log(`API Siksoft disponible sur http://localhost:${config.port}/api`);
  console.log("Base SQLite initialisée.");
  void flushEmailOutbox();
});

function stop() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);
