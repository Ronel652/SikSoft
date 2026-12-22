export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireText(value, label, { min = 1, max = 2000 } = {}) {
  if (typeof value !== "string") throw new HttpError(400, `${label} est obligatoire.`);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) {
    throw new HttpError(400, `${label} doit contenir entre ${min} et ${max} caractères.`);
  }
  return normalized;
}

export function requireEmail(value) {
  const email = requireText(value, "L’adresse e-mail", { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "L’adresse e-mail est invalide.");
  return email;
}

export function requireId(value, label = "Identifiant") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, `${label} invalide.`);
  return id;
}

export function requireEnum(value, allowed, label) {
  if (!allowed.includes(value)) throw new HttpError(400, `${label} invalide.`);
  return value;
}

export function optionalUrl(value, label = "URL") {
  if (value === undefined || value === null || value === "") return null;
  const text = requireText(value, label, { max: 2048 });
  let url;
  try { url = new URL(text); } catch { throw new HttpError(400, `${label} invalide.`); }
  if (!["http:", "https:"].includes(url.protocol)) throw new HttpError(400, `${label} doit utiliser HTTP ou HTTPS.`);
  if (url.username || url.password) throw new HttpError(400, `${label} ne peut pas contenir d’identifiants.`);
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:") throw new HttpError(400, `${label} doit utiliser HTTPS en production.`);
  return url.toString();
}

export function optionalDate(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const timestamp = typeof value === "string" ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(timestamp)
    || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label} doit être une date au format AAAA-MM-JJ.`);
  }
  return value;
}

export function optionalBoolean(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new HttpError(400, `${label} doit être vrai ou faux.`);
  return value;
}
