import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { db } from "../db.js";
import { hashPassword } from "../security.js";
import { requireEmail, requireText } from "../validation.js";

function readHidden(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    return Promise.reject(new Error("L’assistant de création doit être lancé dans un terminal interactif."));
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    function finish(error) {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      stdout.write("\n");
      error ? reject(error) : resolve(value);
    }
    function onData(buffer) {
      const char = buffer.toString("utf8");
      if (char === "\u0003") return finish(new Error("Opération annulée."));
      if (char === "\r" || char === "\n") return finish();
      if (char === "\u007f" || char === "\b") {
        if (value.length) { value = value.slice(0, -1); stdout.write("\b \b"); }
        return;
      }
      if (char >= " " && char.length === 1) { value += char; stdout.write("*"); }
    }
    stdin.on("data", onData);
  });
}

const prompt = createInterface({ input: stdin, output: stdout });

try {
  if (db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get()) {
    throw new Error("Un compte administrateur existe déjà. Utilisez l’API d’administration pour gérer les comptes.");
  }
  const name = requireText(await prompt.question("Nom de l’administrateur : "), "Le nom", { max: 120 });
  const email = requireEmail(await prompt.question("Adresse e-mail : "));
  prompt.close();
  const password = requireText(await readHidden("Mot de passe (12 caractères minimum) : "), "Le mot de passe", { min: 12, max: 200 });
  const confirmation = await readHidden("Confirmer le mot de passe : ");
  if (password !== confirmation) throw new Error("Les mots de passe ne correspondent pas.");
  const hash = await hashPassword(password);
  db.prepare("INSERT INTO users (name,email,password_hash,role,access_level) VALUES (?,?,?,'admin','admin')").run(name,email,hash);
  console.log(`Compte administrateur créé pour ${email}.`);
} catch (error) {
  prompt.close();
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
