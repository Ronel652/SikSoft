import { connect as tlsConnect } from "node:tls";
import { db } from "./db.js";
import { config } from "./settings.js";

class SmtpReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = "";
    this.lines = [];
    this.responses = [];
    this.waiters = [];
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.read(chunk));
    socket.on("error", (error) => this.fail(error));
    socket.on("close", () => this.fail(new Error("Connexion SMTP fermée.")));
  }

  read(chunk) {
    this.buffer += chunk;
    let end;
    while ((end = this.buffer.indexOf("\r\n")) !== -1) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      this.lines.push(line);
      if (/^\d{3} /.test(line)) {
        this.deliver({ code: Number(line.slice(0, 3)), lines: this.lines });
        this.lines = [];
      }
    }
  }

  deliver(response) {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(response);
    else this.responses.push(response);
  }

  fail(error) {
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  response() {
    if (this.responses.length) return Promise.resolve(this.responses.shift());
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async command(command, expected) {
    this.socket.write(`${command}\r\n`);
    const result = await this.response();
    if (!expected.includes(result.code)) throw new Error(`Réponse SMTP inattendue (${result.code}).`);
    return result;
  }
}

async function sendSmtp({ recipient, subject, body }) {
  if (!config.smtp.host || !config.smtp.from) return false;
  const host = config.smtp.host;
  const from = config.smtp.from.match(/<([^<>]+)>/)?.[1] || config.smtp.from;
  const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
  if (!emailPattern.test(from) || !emailPattern.test(recipient)) throw new Error("Adresse SMTP invalide dans la configuration.");
  if (!/^[a-z0-9.-]{1,253}$/i.test(config.smtp.helo)) throw new Error("Nom SMTP HELO invalide dans la configuration.");
  const socket = tlsConnect({ host, port: config.smtp.port, servername: host, timeout: 15000 });
  const reader = new SmtpReader(socket);
  try {
    await new Promise((resolve, reject) => {
      socket.once("secureConnect", resolve);
      socket.once("error", reject);
      socket.once("timeout", () => reject(new Error("Délai SMTP dépassé.")));
    });
    const greeting = await reader.response();
    if (greeting.code !== 220) throw new Error("Le serveur SMTP a refusé la connexion.");
    await reader.command(`EHLO ${config.smtp.helo}`, [250]);
    if (config.smtp.user && config.smtp.password) {
      const credentials = Buffer.from(`\0${config.smtp.user}\0${config.smtp.password}`).toString("base64");
      await reader.command(`AUTH PLAIN ${credentials}`, [235]);
    }
    await reader.command(`MAIL FROM:<${from}>`, [250]);
    await reader.command(`RCPT TO:<${recipient}>`, [250, 251]);
    await reader.command("DATA", [354]);
    const encodedSubject = `=?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`;
    const message = [
      `From: ${config.smtp.from.replace(/[\r\n]/g, "")}`,
      `To: ${recipient}`,
      `Subject: ${encodedSubject}`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      body.replace(/\r?\n/g, "\r\n").replace(/^\./gm, ".."),
    ].join("\r\n");
    socket.write(`${message}\r\n.\r\n`);
    const sent = await reader.response();
    if (sent.code !== 250) throw new Error("Le serveur SMTP n’a pas accepté le message.");
    await reader.command("QUIT", [221]);
    return true;
  } finally {
    socket.destroy();
  }
}

let isFlushing = false;

export async function flushEmailOutbox() {
  if (isFlushing || !config.smtp.host || !config.smtp.from) return;
  isFlushing = true;
  try {
    const due = db.prepare(`SELECT * FROM email_outbox
      WHERE sent_at IS NULL AND next_attempt_at <= datetime('now')
      ORDER BY id LIMIT 10`).all();
    for (const email of due) {
      try {
        await sendSmtp(email);
        db.prepare("UPDATE email_outbox SET sent_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?").run(email.id);
      } catch (error) {
        const attempts = email.attempts + 1;
        const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 6));
        db.prepare(`UPDATE email_outbox SET attempts = ?, next_attempt_at = datetime('now', ?), last_error = ? WHERE id = ?`)
          .run(attempts, `+${delayMinutes} minutes`, String(error.message).slice(0, 300), email.id);
        console.error(`Échec d’envoi SMTP pour le message ${email.id}; nouvelle tentative dans ${delayMinutes} min.`);
      }
    }
  } finally {
    isFlushing = false;
  }
}

export function queueEmail(recipient, subject, body) {
  db.prepare("INSERT INTO email_outbox (recipient, subject, body) VALUES (?, ?, ?)").run(recipient, subject, body);
}
