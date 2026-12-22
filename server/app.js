import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { db, transaction } from "./db.js";
import { config } from "./settings.js";
import { flushEmailOutbox, queueEmail } from "./mailer.js";
import { hashPassword, hashToken, newSessionToken, verifyPassword, makeSlug } from "./security.js";
import { HttpError, optionalBoolean, optionalDate, optionalUrl, requireEmail, requireEnum, requireId, requireText } from "./validation.js";

const sessionCookie = "siksoft_session";
const sessionSeconds = config.sessionHours * 60 * 60;
const loginLimits = new Map();
const contactLimits = new Map();
const DUMMY_HASH = await hashPassword(randomBytes(24).toString("hex"));

const userView = (user) => ({
  id: user.id, name: user.name, email: user.email, role: user.role,
  company: user.company, phone: user.phone, position: user.position, accessLevel: user.access_level,
});

function json(response, status, data, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  response.end(JSON.stringify(data));
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const divider = part.indexOf("=");
    return divider < 0 ? ["", ""] : [part.slice(0, divider).trim(), decodeURIComponent(part.slice(divider + 1).trim())];
  }).filter(([key]) => key));
}

async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 100_000) throw new HttpError(413, "La requête est trop volumineuse.");
    chunks.push(chunk);
  }
  if (!bytes) return {};
  if (!request.headers["content-type"]?.includes("application/json")) throw new HttpError(415, "Le contenu doit être envoyé en JSON.");
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Object JSON attendu.");
    return parsed;
  }
  catch { throw new HttpError(400, "Le JSON envoyé est invalide."); }
}

function enforceRateLimit(map, key, max, intervalMs, message) {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || now - entry.startedAt >= intervalMs) {
    map.set(key, { count: 1, startedAt: now });
    return;
  }
  if (entry.count >= max) throw new HttpError(429, message);
  entry.count += 1;
}

function requireUser(user, roles = []) {
  if (!user) throw new HttpError(401, "Connectez-vous pour continuer.");
  if (roles.length && !roles.includes(user.role)) throw new HttpError(403, "Vous n’avez pas les droits nécessaires.");
  return user;
}

function issueSession(account) {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + sessionSeconds * 1000).toISOString();
  db.prepare("INSERT INTO sessions (user_id,token_hash,expires_at) VALUES (?,?,?)").run(account.id, hashToken(token), expiresAt);
  const secure = config.environment === "production" ? "; Secure" : "";
  return `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionSeconds}${secure}`;
}

function sessionUser(request) {
  const token = parseCookies(request.headers.cookie)[sessionCookie];
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND julianday(s.expires_at) > julianday('now') AND u.active = 1`).get(hashToken(token));
  return row || null;
}

function categoryExists(id) {
  if (!db.prepare("SELECT id FROM categories WHERE id = ?").get(id)) throw new HttpError(400, "La catégorie choisie n’existe pas.");
}

function technologyIds(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) throw new HttpError(400, "La liste des technologies est invalide.");
  const ids = [...new Set(value.map((id) => requireId(id, "Technologie")))];
  const found = db.prepare(`SELECT id FROM technologies WHERE id IN (${ids.map(() => "?").join(",") || "NULL"})`).all(...ids);
  if (found.length !== ids.length) throw new HttpError(400, "Une technologie sélectionnée n’existe pas.");
  return ids;
}

function memberIds(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > 100) throw new HttpError(400, "La liste des membres est invalide.");
  const ids = [...new Set(value.map((id) => requireId(id, "Membre")))];
  const found = db.prepare(`SELECT id FROM users WHERE role='team' AND active=1 AND id IN (${ids.map(() => "?").join(",") || "NULL"})`).all(...ids);
  if (found.length !== ids.length) throw new HttpError(400, "Un membre d’équipe est introuvable ou inactif.");
  return ids;
}

function projectImages(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) throw new HttpError(400, "La liste d’images est invalide.");
  return value.map((item) => requireText(item, "L’image", { max: 2048 })).map((item) => {
    if (item.startsWith("/assets/")) return item;
    return optionalUrl(item, "L’image");
  });
}

function projectDetails(project, { privateFields = false } = {}) {
  const technologies = db.prepare(`SELECT t.id, t.name, t.slug FROM technologies t
    JOIN project_technologies pt ON pt.technology_id = t.id WHERE pt.project_id = ? ORDER BY t.name`).all(project.id);
  const result = {
    id: project.id, slug: project.slug, title: project.title, summary: project.summary,
    description: project.description, category: { id: project.category_id, name: project.category_name, slug: project.category_slug },
    status: project.status, startedAt: project.started_at, endedAt: project.ended_at,
    demoUrl: project.demo_url, images: JSON.parse(project.images_json || "[]"), technologies,
  };
  if (privateFields) {
    result.milestones = db.prepare("SELECT id, title, due_date AS dueDate, state, position FROM milestones WHERE project_id = ? ORDER BY position, id").all(project.id);
    result.deliverables = db.prepare("SELECT id, name, type, url, created_at AS createdAt FROM deliverables WHERE project_id = ? ORDER BY id DESC").all(project.id);
  }
  return result;
}

const projectSelect = `SELECT p.*, c.name AS category_name, c.slug AS category_slug
  FROM projects p JOIN categories c ON c.id = p.category_id`;

function findProject(identifier, { publicOnly = false } = {}) {
  const field = /^\d+$/.test(identifier) ? "p.id" : "p.slug";
  const visibility = publicOnly ? "AND p.is_visible = 1 AND p.status != 'archivé'" : "";
  return db.prepare(`${projectSelect} WHERE ${field} = ? ${visibility}`).get(/^\d+$/.test(identifier) ? Number(identifier) : identifier);
}

function hasTeamAccess(userId, projectId) {
  return Boolean(db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId));
}

function slugAvailable(slug, exceptId = 0) {
  const match = db.prepare("SELECT id FROM projects WHERE slug = ? AND id != ?").get(slug, exceptId);
  if (match) throw new HttpError(409, "Un projet utilise déjà ce slug.");
}

function saveProject(body, existing = null) {
  const title = requireText(body.title ?? existing?.title, "Le titre", { max: 180 });
  const summary = body.summary === undefined ? (existing?.summary || "") : requireText(body.summary, "Le résumé", { max: 400 });
  const description = requireText(body.description ?? existing?.description, "La description", { max: 10000 });
  const categoryId = requireId(body.categoryId ?? existing?.category_id, "Catégorie");
  categoryExists(categoryId);
  const status = requireEnum(body.status ?? existing?.status ?? "brouillon", ["brouillon", "en cours", "livré", "archivé"], "Le statut");
  const isVisible = optionalBoolean(body.isVisible, Boolean(existing?.is_visible), "La visibilité");
  const clientId = body.clientId === undefined ? (existing?.client_id ?? null) : (body.clientId ? requireId(body.clientId, "Client") : null);
  if (clientId && !db.prepare("SELECT id FROM users WHERE id = ? AND role = 'client' AND active = 1").get(clientId)) throw new HttpError(400, "Le compte client est introuvable ou inactif.");
  const slug = body.slug ? makeSlug(requireText(body.slug, "Le slug", { max: 180 })) : (existing?.slug || makeSlug(title));
  if (!slug) throw new HttpError(400, "Le slug ne peut pas être vide.");
  slugAvailable(slug, existing?.id || 0);
  const technologies = technologyIds(body.technologyIds ?? (existing ? undefined : []));
  const members = memberIds(body.memberIds);
  const images = body.images === undefined ? JSON.parse(existing?.images_json || "[]") : projectImages(body.images);
  const startedAt = body.startedAt === undefined ? existing?.started_at : optionalDate(body.startedAt, "La date de début");
  const endedAt = body.endedAt === undefined ? existing?.ended_at : optionalDate(body.endedAt, "La date de fin");
  if (startedAt && endedAt && endedAt < startedAt) throw new HttpError(400, "La date de fin doit être postérieure à la date de début.");
  const demoUrl = body.demoUrl === undefined ? existing?.demo_url : optionalUrl(body.demoUrl, "Le lien de démonstration");

  return transaction(() => {
    let id = existing?.id;
    if (id) {
      db.prepare(`UPDATE projects SET slug=?, title=?, summary=?, description=?, category_id=?, client_id=?, status=?,
        started_at=?, ended_at=?, demo_url=?, images_json=?, is_visible=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(slug, title, summary, description, categoryId, clientId, status, startedAt, endedAt, demoUrl, JSON.stringify(images), Number(isVisible), id);
    } else {
      id = Number(db.prepare(`INSERT INTO projects (slug,title,summary,description,category_id,client_id,status,started_at,ended_at,demo_url,images_json,is_visible)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(slug, title, summary, description, categoryId, clientId, status, startedAt, endedAt, demoUrl, JSON.stringify(images), Number(isVisible)).lastInsertRowid);
    }
    if (body.technologyIds !== undefined || !existing) {
      db.prepare("DELETE FROM project_technologies WHERE project_id = ?").run(id);
      const insertTechnology = db.prepare("INSERT INTO project_technologies (project_id, technology_id) VALUES (?, ?)");
      technologies.forEach((technologyId) => insertTechnology.run(id, technologyId));
    }
    if (members) {
      db.prepare("DELETE FROM project_members WHERE project_id = ?").run(id);
      const insertMember = db.prepare("INSERT INTO project_members (project_id, user_id) VALUES (?, ?)");
      members.forEach((memberId) => insertMember.run(id, memberId));
    }
    return projectDetails(findProject(String(id)));
  });
}

function cleanUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, company: user.company, phone: user.phone, position: user.position, active: Boolean(user.active), createdAt: user.created_at };
}

async function handle(request, response) {
  const origin = request.headers.origin;
  if (origin && !config.allowedOrigins.includes(origin)) throw new HttpError(403, "Origine non autorisée.");
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");

  if (request.method === "OPTIONS") {
    response.writeHead(204, { "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
    response.end();
    return;
  }
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (!url.pathname.startsWith("/api/")) throw new HttpError(404, "Route introuvable.");
  if (["POST", "PATCH", "DELETE"].includes(request.method) && origin && !config.allowedOrigins.includes(origin)) throw new HttpError(403, "Origine non autorisée.");
  const body = ["POST", "PATCH", "PUT"].includes(request.method) ? await readBody(request) : {};
  const user = sessionUser(request);
  const { method } = request;
  const path = url.pathname.replace(/\/$/, "");

  if (method === "GET" && path === "/api/health") return json(response, 200, { status: "ok" });
  if (method === "GET" && path === "/api/services") {
    return json(response, 200, db.prepare("SELECT id,title,slug,description,icon FROM services WHERE active=1 ORDER BY position,id").all());
  }
  if (method === "GET" && path === "/api/categories") {
    return json(response, 200, db.prepare("SELECT id,name,slug FROM categories ORDER BY name").all());
  }
  if (method === "GET" && path === "/api/technologies") {
    return json(response, 200, db.prepare("SELECT id,name,slug FROM technologies ORDER BY name").all());
  }
  if (method === "GET" && path === "/api/projects") {
    const conditions = ["p.is_visible=1", "p.status != 'archivé'"];
    const values = [];
    if (url.searchParams.has("category")) { conditions.push("c.slug = ?"); values.push(url.searchParams.get("category")); }
    if (url.searchParams.has("technology")) {
      conditions.push("EXISTS (SELECT 1 FROM project_technologies pt JOIN technologies t ON t.id=pt.technology_id WHERE pt.project_id=p.id AND t.slug=?)");
      values.push(url.searchParams.get("technology"));
    }
    const rows = db.prepare(`${projectSelect} WHERE ${conditions.join(" AND ")} ORDER BY p.updated_at DESC`).all(...values);
    return json(response, 200, rows.map((row) => projectDetails(row)));
  }
  const publicProject = path.match(/^\/api\/projects\/([^/]+)$/);
  if (method === "GET" && publicProject) {
    const project = findProject(decodeURIComponent(publicProject[1]), { publicOnly: true });
    if (!project) throw new HttpError(404, "Cette réalisation est introuvable.");
    return json(response, 200, projectDetails(project));
  }

  if (method === "POST" && path === "/api/contact") {
    enforceRateLimit(contactLimits, request.socket.remoteAddress || "unknown", 5, 60 * 60 * 1000, "Trop de demandes ont été envoyées. Réessayez plus tard.");
    const name = requireText(body.name, "Le nom", { max: 120 });
    const email = requireEmail(body.email);
    const message = requireText(body.message, "Le message", { min: 10, max: 5000 });
    const company = body.company ? requireText(body.company, "L’entreprise", { max: 160 }) : null;
    const requestType = requireEnum(body.requestType || "contact", ["contact", "devis"], "Le type de demande");
    const serviceId = body.serviceId ? requireId(body.serviceId, "Service") : null;
    if (serviceId && !db.prepare("SELECT id FROM services WHERE id=? AND active=1").get(serviceId)) throw new HttpError(400, "Le service sélectionné n’existe pas.");
    const id = Number(db.prepare(`INSERT INTO contact_requests (name,email,company,service_id,request_type,message)
      VALUES (?,?,?,?,?,?)`).run(name, email, company, serviceId, requestType, message).lastInsertRowid);
    if (config.smtp.adminTo) queueEmail(config.smtp.adminTo, `Nouvelle demande ${requestType} — Siksoft`, `Demande #${id}\nNom : ${name}\nE-mail : ${email}\nEntreprise : ${company || "—"}\n\n${message}`);
    queueEmail(email, "Nous avons reçu votre demande — Siksoft", `Bonjour ${name},\n\nNous avons bien reçu votre message et vous répondrons dès que possible.\n\nL’équipe Siksoft`);
    void flushEmailOutbox();
    return json(response, 201, { id, status: "nouvelle", message: "Votre demande a bien été enregistrée." });
  }

  if (method === "POST" && path === "/api/auth/register") {
    const name = requireText(body.name, "Le nom", { max: 120 });
    const email = requireEmail(body.email);
    const password = requireText(body.password, "Le mot de passe", { min: 12, max: 200 });
    const company = body.company ? requireText(body.company, "L’entreprise", { max: 160 }) : null;
    const phone = body.phone ? requireText(body.phone, "Le téléphone", { max: 40 }) : null;
    const passwordHash = await hashPassword(password);
    try {
      const result = transaction(() => {
        const created = Number(db.prepare(`INSERT INTO users (name,email,password_hash,role,company,phone)
          VALUES (?,?,?,'client',?,?)`).run(name,email,passwordHash,company,phone).lastInsertRowid);
        const account = db.prepare("SELECT * FROM users WHERE id=?").get(created);
        return { account, cookie: issueSession(account) };
      });
      return json(response, 201, { user: userView(result.account) }, { "Set-Cookie": result.cookie });
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "Cette adresse e-mail est déjà utilisée. Connectez-vous ou utilisez une autre adresse.");
      throw error;
    }
  }
  if (method === "POST" && path === "/api/auth/login") {
    enforceRateLimit(loginLimits, request.socket.remoteAddress || "unknown", 8, 15 * 60 * 1000, "Trop de tentatives. Réessayez dans quelques minutes.");
    const email = requireEmail(body.email);
    const password = requireText(body.password, "Le mot de passe", { min: 1, max: 200 });
    const account = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    const passwordOk = await verifyPassword(password, account?.password_hash || DUMMY_HASH);
    if (!account || !passwordOk || !account.active) throw new HttpError(401, "Adresse e-mail ou mot de passe incorrect.");
    return json(response, 200, { user: userView(account) }, { "Set-Cookie": issueSession(account) });
  }
  if (method === "POST" && path === "/api/auth/logout") {
    const token = parseCookies(request.headers.cookie)[sessionCookie];
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hashToken(token));
    return json(response, 200, { message: "Session fermée." }, { "Set-Cookie": `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
  }
  if (method === "GET" && path === "/api/auth/me") {
    const account = requireUser(user);
    return json(response, 200, { user: userView(account) });
  }

  if (method === "PATCH" && path === "/api/auth/profile") {
    const account = requireUser(user, ["client", "team", "admin"]);
    const name = body.name === undefined ? account.name : requireText(body.name, "Le nom", { max: 120 });
    const email = body.email === undefined ? account.email : requireEmail(body.email);
    const company = body.company === undefined ? account.company : (body.company ? requireText(body.company, "L’entreprise", { max: 160 }) : null);
    const phone = body.phone === undefined ? account.phone : (body.phone ? requireText(body.phone, "Le téléphone", { max: 40 }) : null);
    try {
      db.prepare("UPDATE users SET name=?,email=?,company=?,phone=? WHERE id=?").run(name, email, company, phone, account.id);
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "Cette adresse e-mail est déjà utilisée.");
      throw error;
    }
    return json(response, 200, { user: userView(db.prepare("SELECT * FROM users WHERE id=?").get(account.id)) });
  }
  if (method === "PATCH" && path === "/api/auth/password") {
    const account = requireUser(user, ["client", "team", "admin"]);
    const currentPassword = requireText(body.currentPassword, "Le mot de passe actuel", { min: 1, max: 200 });
    const newPassword = requireText(body.newPassword, "Le nouveau mot de passe", { min: 12, max: 200 });
    if (!await verifyPassword(currentPassword, account.password_hash)) throw new HttpError(400, "Le mot de passe actuel est incorrect.");
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(await hashPassword(newPassword), account.id);
    db.prepare("DELETE FROM sessions WHERE user_id=? AND token_hash != ?").run(account.id, hashToken(parseCookies(request.headers.cookie)[sessionCookie] || ""));
    return json(response, 200, { message: "Votre mot de passe a été modifié." });
  }
  if (method === "POST" && path === "/api/auth/password-reset/request") {
    enforceRateLimit(loginLimits, `reset:${request.socket.remoteAddress || "unknown"}`, 5, 60 * 60 * 1000, "Trop de demandes. Réessayez plus tard.");
    const email = requireEmail(body.email);
    const account = db.prepare("SELECT id,name,email FROM users WHERE email=? AND active=1").get(email);
    if (account) {
      const token = randomBytes(32).toString("base64url");
      db.prepare("DELETE FROM password_resets WHERE user_id=?").run(account.id);
      db.prepare("INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?)")
        .run(account.id, hashToken(token), new Date(Date.now() + 30 * 60 * 1000).toISOString());
      const resetUrl = `${config.appUrl}/pages/reset-password.html?token=${encodeURIComponent(token)}`;
      queueEmail(account.email, "Réinitialisation du mot de passe — Siksoft", `Bonjour ${account.name},\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 30 minutes) :\n${resetUrl}\n\nSi vous n’êtes pas à l’origine de cette demande, ignorez ce message.`);
      void flushEmailOutbox();
    }
    return json(response, 202, { message: "Si cette adresse correspond à un compte, un lien de réinitialisation va être envoyé." });
  }
  if (method === "POST" && path === "/api/auth/password-reset/confirm") {
    const token = requireText(body.token, "Le lien de réinitialisation", { min: 20, max: 200 });
    const password = requireText(body.password, "Le nouveau mot de passe", { min: 12, max: 200 });
    const reset = db.prepare("SELECT id,user_id FROM password_resets WHERE token_hash=? AND julianday(expires_at)>julianday('now')").get(hashToken(token));
    if (!reset) throw new HttpError(400, "Ce lien est invalide ou a expiré. Demandez-en un nouveau.");
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(await hashPassword(password), reset.user_id);
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(reset.user_id);
    db.prepare("DELETE FROM password_resets WHERE user_id=?").run(reset.user_id);
    return json(response, 200, { message: "Mot de passe réinitialisé. Vous pouvez vous connecter." });
  }

  if (method === "GET" && path === "/api/client/requests") {
    const account = requireUser(user, ["client"]);
    return json(response, 200, db.prepare("SELECT id,service_type AS serviceType,subject,message,status,created_at AS createdAt,updated_at AS updatedAt FROM client_requests WHERE user_id=? ORDER BY created_at DESC").all(account.id));
  }
  if (method === "POST" && path === "/api/client/requests") {
    const account = requireUser(user, ["client"]);
    const serviceType = requireEnum(body.serviceType, ["site web", "application mobile", "logiciel", "maintenance", "conseil informatique", "assistance"], "Le type de demande");
    const subject = requireText(body.subject, "L’objet", { max: 180 });
    const message = requireText(body.message, "La description", { min: 10, max: 5000 });
    const id = Number(db.prepare("INSERT INTO client_requests (user_id,service_type,subject,message) VALUES (?,?,?,?)").run(account.id, serviceType, subject, message).lastInsertRowid);
    if (config.smtp.adminTo) queueEmail(config.smtp.adminTo, `Nouvelle demande client — ${subject}`, `Client : ${account.name} (${account.email})\nType : ${serviceType}\n\n${message}`);
    queueEmail(account.email, "Votre demande a été reçue — Siksoft", `Bonjour ${account.name},\n\nVotre demande « ${subject} » a bien été enregistrée. L’équipe Siksoft vous répondra dès que possible.`);
    void flushEmailOutbox();
    return json(response, 201, db.prepare("SELECT id,service_type AS serviceType,subject,message,status,created_at AS createdAt FROM client_requests WHERE id=?").get(id));
  }
  if (method === "GET" && path === "/api/client/notifications") {
    const account = requireUser(user, ["client"]);
    const unreadMessages = db.prepare("SELECT COUNT(*) AS count FROM client_messages WHERE client_id=? AND sender_id != ? AND read_at IS NULL").get(account.id, account.id).count;
    return json(response, 200, { unreadMessages });
  }
  const clientRequest = path.match(/^\/api\/client\/requests\/(\d+)$/);
  if (["PATCH", "DELETE"].includes(method) && clientRequest) {
    const account = requireUser(user, ["client"]);
    const current = db.prepare("SELECT * FROM client_requests WHERE id=? AND user_id=?").get(requireId(clientRequest[1]), account.id);
    if (!current || current.status !== "nouvelle") throw new HttpError(404, "Cette demande ne peut plus être modifiée.");
    if (method === "DELETE") {
      db.prepare("UPDATE client_requests SET status='annulée',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(current.id);
      return json(response, 200, { id: current.id, status: "annulée" });
    }
    const serviceType = body.serviceType === undefined ? current.service_type : requireEnum(body.serviceType, ["site web", "application mobile", "logiciel", "maintenance", "conseil informatique", "assistance"], "Le type de demande");
    const subject = body.subject === undefined ? current.subject : requireText(body.subject, "L’objet", { max: 180 });
    const message = body.message === undefined ? current.message : requireText(body.message, "La description", { min: 10, max: 5000 });
    db.prepare("UPDATE client_requests SET service_type=?,subject=?,message=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(serviceType, subject, message, current.id);
    return json(response, 200, { id: current.id, serviceType, subject, message, status: current.status });
  }
  if (method === "GET" && path === "/api/client/messages") {
    const account = requireUser(user, ["client"]);
    const rows = db.prepare(`SELECT m.id,m.project_id AS projectId,m.sender_id AS senderId,u.name AS senderName,
      m.body,m.created_at AS createdAt,m.read_at AS readAt FROM client_messages m JOIN users u ON u.id=m.sender_id
      WHERE m.client_id=? ORDER BY m.created_at DESC LIMIT 100`).all(account.id);
    db.prepare("UPDATE client_messages SET read_at=CURRENT_TIMESTAMP WHERE client_id=? AND sender_id != ? AND read_at IS NULL").run(account.id, account.id);
    return json(response, 200, rows.reverse());
  }
  if (method === "POST" && path === "/api/client/messages") {
    const account = requireUser(user, ["client"]);
    const bodyText = requireText(body.message, "Le message", { min: 1, max: 4000 });
    const projectId = body.projectId ? requireId(body.projectId, "Projet") : null;
    if (projectId && !db.prepare("SELECT id FROM projects WHERE id=? AND client_id=?").get(projectId, account.id)) throw new HttpError(404, "Projet introuvable.");
    const id = Number(db.prepare("INSERT INTO client_messages (client_id,project_id,sender_id,body) VALUES (?,?,?,?)").run(account.id, projectId, account.id, bodyText).lastInsertRowid);
    if (config.smtp.adminTo) queueEmail(config.smtp.adminTo, "Nouveau message client — Siksoft", `Message de ${account.name} (${account.email}) :\n\n${bodyText}`);
    void flushEmailOutbox();
    return json(response, 201, db.prepare("SELECT id,project_id AS projectId,sender_id AS senderId,? AS senderName,body,created_at AS createdAt FROM client_messages WHERE id=?").get(account.name, id));
  }
  if (method === "GET" && path === "/api/client/invoices") {
    const account = requireUser(user, ["client"]);
    return json(response, 200, db.prepare("SELECT id,reference,description,amount,currency,status,due_date AS dueDate,created_at AS createdAt,CASE WHEN pdf_url IS NOT NULL THEN 1 ELSE 0 END AS hasPdf,CASE WHEN payment_url IS NOT NULL THEN 1 ELSE 0 END AS hasPayment FROM invoices WHERE client_id=? ORDER BY created_at DESC").all(account.id));
  }
  const clientInvoiceDownload = path.match(/^\/api\/client\/invoices\/(\d+)\/download$/);
  if (method === "GET" && clientInvoiceDownload) {
    const account = requireUser(user, ["client"]);
    const invoice = db.prepare("SELECT pdf_url FROM invoices WHERE id=? AND client_id=?").get(requireId(clientInvoiceDownload[1]), account.id);
    if (!invoice?.pdf_url) throw new HttpError(404, "Facture PDF indisponible.");
    response.writeHead(302, { Location: invoice.pdf_url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    response.end();
    return;
  }
  const clientInvoicePay = path.match(/^\/api\/client\/invoices\/(\d+)\/pay$/);
  if (method === "GET" && clientInvoicePay) {
    const account = requireUser(user, ["client"]);
    const invoice = db.prepare("SELECT payment_url,status FROM invoices WHERE id=? AND client_id=?").get(requireId(clientInvoicePay[1]), account.id);
    if (!invoice?.payment_url || invoice.status !== "impayée") throw new HttpError(404, "Lien de paiement indisponible.");
    response.writeHead(302, { Location: invoice.payment_url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    response.end();
    return;
  }
  if (method === "GET" && path === "/api/client/activity") {
    const account = requireUser(user, ["client"]);
    const activities = db.prepare(`SELECT 'project' AS type,p.title AS label,p.updated_at AS createdAt FROM projects p WHERE p.client_id=?
      UNION ALL SELECT 'request',subject,created_at FROM client_requests WHERE user_id=?
      UNION ALL SELECT 'message',substr(body,1,90),created_at FROM client_messages WHERE client_id=?
      UNION ALL SELECT 'invoice',reference,created_at FROM invoices WHERE client_id=? ORDER BY createdAt DESC LIMIT 12`).all(account.id, account.id, account.id, account.id);
    return json(response, 200, activities);
  }

  if (method === "GET" && path === "/api/client/projects") {
    const account = requireUser(user, ["client", "admin"]);
    const rows = db.prepare(`${projectSelect} WHERE p.client_id=? ORDER BY p.updated_at DESC`).all(account.id);
    return json(response, 200, rows.map((row) => projectDetails(row, { privateFields: true })));
  }
  const clientProject = path.match(/^\/api\/client\/projects\/(\d+)$/);
  if (method === "GET" && clientProject) {
    const account = requireUser(user, ["client", "admin"]);
    const project = findProject(clientProject[1]);
    if (!project || (account.role !== "admin" && project.client_id !== account.id)) throw new HttpError(404, "Projet introuvable.");
    return json(response, 200, projectDetails(project, { privateFields: true }));
  }
  if (method === "GET" && path === "/api/team/projects") {
    const account = requireUser(user, ["team", "admin"]);
    const rows = account.role === "admin"
      ? db.prepare(`${projectSelect} ORDER BY p.updated_at DESC`).all()
      : db.prepare(`${projectSelect} JOIN project_members pm ON pm.project_id=p.id WHERE pm.user_id=? ORDER BY p.updated_at DESC`).all(account.id);
    return json(response, 200, rows.map((row) => projectDetails(row, { privateFields: true })));
  }
  const teamStatus = path.match(/^\/api\/team\/projects\/(\d+)\/status$/);
  if (method === "PATCH" && teamStatus) {
    const account = requireUser(user, ["team", "admin"]);
    const project = findProject(teamStatus[1]);
    if (!project || (account.role === "team" && !hasTeamAccess(account.id, project.id))) throw new HttpError(404, "Projet introuvable.");
    const status = requireEnum(body.status, ["en cours", "livré"], "Le statut");
    db.prepare("UPDATE projects SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, project.id);
    return json(response, 200, projectDetails(findProject(String(project.id)), { privateFields: true }));
  }
  const teamMilestones = path.match(/^\/api\/team\/projects\/(\d+)\/milestones$/);
  if (["GET", "POST"].includes(method) && teamMilestones) {
    const account = requireUser(user, ["team", "admin"]);
    const projectId = Number(teamMilestones[1]);
    const project = findProject(String(projectId));
    if (!project || (account.role === "team" && !hasTeamAccess(account.id, projectId))) throw new HttpError(404, "Projet introuvable.");
    if (method === "GET") return json(response, 200, db.prepare("SELECT id,title,due_date AS dueDate,state,position FROM milestones WHERE project_id=? ORDER BY position,id").all(projectId));
    const title = requireText(body.title, "Le titre", { max: 180 });
    const dueDate = optionalDate(body.dueDate, "La date prévue");
    const state = requireEnum(body.state || "à venir", ["à venir", "en cours", "terminé"], "L’état du jalon");
    const position = Number.isSafeInteger(body.position) && body.position >= 0 ? body.position : 0;
    const id = Number(db.prepare("INSERT INTO milestones (project_id,title,due_date,state,position) VALUES (?,?,?,?,?)").run(projectId, title, dueDate, state, position).lastInsertRowid);
    return json(response, 201, db.prepare("SELECT id,title,due_date AS dueDate,state,position FROM milestones WHERE id=?").get(id));
  }
  const teamMilestone = path.match(/^\/api\/team\/projects\/(\d+)\/milestones\/(\d+)$/);
  if (method === "PATCH" && teamMilestone) {
    const account = requireUser(user, ["team", "admin"]);
    const projectId = requireId(teamMilestone[1]);
    const milestoneId = requireId(teamMilestone[2]);
    const project = findProject(String(projectId));
    if (!project || (account.role === "team" && !hasTeamAccess(account.id, projectId))) throw new HttpError(404, "Projet introuvable.");
    const milestone = db.prepare("SELECT id FROM milestones WHERE id=? AND project_id=?").get(milestoneId, projectId);
    if (!milestone) throw new HttpError(404, "Jalon introuvable.");
    const state = requireEnum(body.state, ["à venir", "en cours", "terminé"], "L’état du jalon");
    db.prepare("UPDATE milestones SET state=? WHERE id=?").run(state, milestoneId);
    return json(response, 200, db.prepare("SELECT id,title,due_date AS dueDate,state,position FROM milestones WHERE id=?").get(milestoneId));
  }
  const teamDeliverables = path.match(/^\/api\/team\/projects\/(\d+)\/deliverables$/);
  if (["GET", "POST"].includes(method) && teamDeliverables) {
    const account = requireUser(user, ["team", "admin"]);
    const projectId = Number(teamDeliverables[1]);
    const project = findProject(String(projectId));
    if (!project || (account.role === "team" && !hasTeamAccess(account.id, projectId))) throw new HttpError(404, "Projet introuvable.");
    if (method === "GET") return json(response, 200, db.prepare("SELECT id,name,type,url,created_at AS createdAt FROM deliverables WHERE project_id=? ORDER BY id DESC").all(projectId));
    const name = requireText(body.name, "Le nom du livrable", { max: 180 });
    const type = requireText(body.type, "Le type de livrable", { max: 80 });
    const fileUrl = optionalUrl(body.url, "Le lien du livrable");
    const id = Number(db.prepare("INSERT INTO deliverables (project_id,name,type,url) VALUES (?,?,?,?)").run(projectId, name, type, fileUrl).lastInsertRowid);
    return json(response, 201, db.prepare("SELECT id,name,type,url,created_at AS createdAt FROM deliverables WHERE id=?").get(id));
  }
  if (method === "GET" && path === "/api/team/messages") {
    const account = requireUser(user, ["team", "admin"]);
    const rows = account.role === "admin"
      ? db.prepare(`SELECT m.id,m.client_id AS clientId,c.name AS clientName,m.project_id AS projectId,p.title AS projectTitle,
        m.sender_id AS senderId,s.name AS senderName,m.body,m.created_at AS createdAt FROM client_messages m
        JOIN users c ON c.id=m.client_id JOIN users s ON s.id=m.sender_id LEFT JOIN projects p ON p.id=m.project_id
        ORDER BY m.created_at DESC LIMIT 200`).all()
      : db.prepare(`SELECT m.id,m.client_id AS clientId,c.name AS clientName,m.project_id AS projectId,p.title AS projectTitle,
        m.sender_id AS senderId,s.name AS senderName,m.body,m.created_at AS createdAt FROM client_messages m
        JOIN users c ON c.id=m.client_id JOIN users s ON s.id=m.sender_id LEFT JOIN projects p ON p.id=m.project_id
        LEFT JOIN project_members pm ON pm.project_id=p.id WHERE pm.user_id=? OR (m.project_id IS NULL AND EXISTS
        (SELECT 1 FROM projects p2 JOIN project_members pm2 ON pm2.project_id=p2.id WHERE p2.client_id=m.client_id AND pm2.user_id=?))
        ORDER BY m.created_at DESC LIMIT 200`).all(account.id, account.id);
    return json(response, 200, rows.reverse());
  }
  if (method === "POST" && path === "/api/team/messages") {
    const account = requireUser(user, ["team", "admin"]);
    const clientId = requireId(body.clientId, "Client");
    const projectId = body.projectId ? requireId(body.projectId, "Projet") : null;
    const bodyText = requireText(body.message, "Le message", { min: 1, max: 4000 });
    const project = projectId ? findProject(String(projectId)) : null;
    if (projectId && (!project || project.client_id !== clientId || (account.role === "team" && !hasTeamAccess(account.id, projectId)))) throw new HttpError(404, "Projet introuvable.");
    if (!projectId && account.role === "team" && !db.prepare("SELECT 1 FROM projects p JOIN project_members pm ON pm.project_id=p.id WHERE p.client_id=? AND pm.user_id=?").get(clientId, account.id)) throw new HttpError(404, "Conversation introuvable.");
    const client = db.prepare("SELECT id,name FROM users WHERE id=? AND role='client'").get(clientId);
    if (!client) throw new HttpError(404, "Client introuvable.");
    const id = Number(db.prepare("INSERT INTO client_messages (client_id,project_id,sender_id,body) VALUES (?,?,?,?)").run(clientId, projectId, account.id, bodyText).lastInsertRowid);
    queueEmail(db.prepare("SELECT email FROM users WHERE id=?").get(clientId).email, "Nouveau message de l’équipe Siksoft", `Bonjour ${client.name},\n\nL’équipe Siksoft vous a envoyé un message au sujet de ${project?.title || "votre espace client"} :\n\n${bodyText}`);
    void flushEmailOutbox();
    return json(response, 201, { id, clientId, projectId, senderId: account.id, senderName: account.name, body: bodyText });
  }
  const download = path.match(/^\/api\/downloads\/(\d+)$/);
  if (method === "GET" && download) {
    const account = requireUser(user, ["client", "team", "admin"]);
    const file = db.prepare(`SELECT d.url,p.client_id,p.id AS project_id FROM deliverables d
      JOIN projects p ON p.id=d.project_id WHERE d.id=?`).get(requireId(download[1]));
    if (!file) throw new HttpError(404, "Livrable introuvable.");
    const canDownload = account.role === "admin"
      || (account.role === "client" && file.client_id === account.id)
      || (account.role === "team" && hasTeamAccess(account.id, file.project_id));
    if (!canDownload) throw new HttpError(404, "Livrable introuvable.");
    response.writeHead(302, { Location: file.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    response.end();
    return;
  }

  if (path.startsWith("/api/admin/")) requireUser(user, ["admin"]);
  if (method === "GET" && path === "/api/admin/contacts") {
    return json(response, 200, db.prepare(`SELECT cr.id,cr.name,cr.email,cr.company,cr.request_type AS requestType,cr.message,
      cr.status,cr.sent_at AS sentAt,s.title AS service FROM contact_requests cr LEFT JOIN services s ON s.id=cr.service_id
      ORDER BY cr.sent_at DESC`).all());
  }
  if (method === "GET" && path === "/api/admin/client-requests") {
    return json(response, 200, db.prepare(`SELECT r.id,r.user_id AS userId,u.name AS clientName,u.email AS clientEmail,
      r.service_type AS serviceType,r.subject,r.message,r.status,r.created_at AS createdAt FROM client_requests r
      JOIN users u ON u.id=r.user_id ORDER BY r.created_at DESC`).all());
  }
  const adminClientRequest = path.match(/^\/api\/admin\/client-requests\/(\d+)$/);
  if (method === "PATCH" && adminClientRequest) {
    const status = requireEnum(body.status, ["nouvelle", "en cours", "traitée", "annulée"], "Le statut");
    const requestRow = db.prepare(`SELECT r.subject,r.status AS previousStatus,u.name,u.email FROM client_requests r
      JOIN users u ON u.id=r.user_id WHERE r.id=?`).get(requireId(adminClientRequest[1]));
    if (!requestRow) throw new HttpError(404, "Demande introuvable.");
    const result = db.prepare("UPDATE client_requests SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, requireId(adminClientRequest[1]));
    if (!result.changes) throw new HttpError(404, "Demande introuvable.");
    if (requestRow.previousStatus !== status) {
      queueEmail(requestRow.email, "Mise à jour de votre demande — Siksoft", `Bonjour ${requestRow.name},\n\nLe statut de votre demande « ${requestRow.subject} » est maintenant : ${status}.`);
      void flushEmailOutbox();
    }
    return json(response, 200, { id: Number(adminClientRequest[1]), status });
  }
  if (method === "GET" && path === "/api/admin/invoices") {
    return json(response, 200, db.prepare(`SELECT i.id,i.client_id AS clientId,u.name AS clientName,u.email AS clientEmail,
      i.reference,i.description,i.amount,i.currency,i.status,i.due_date AS dueDate,i.pdf_url AS pdfUrl,i.payment_url AS paymentUrl
      FROM invoices i JOIN users u ON u.id=i.client_id ORDER BY i.created_at DESC`).all());
  }
  if (method === "POST" && path === "/api/admin/invoices") {
    const clientId = requireId(body.clientId, "Client");
    if (!db.prepare("SELECT id FROM users WHERE id=? AND role='client'").get(clientId)) throw new HttpError(400, "Le compte client est introuvable.");
    const reference = requireText(body.reference, "La référence", { max: 80 });
    const description = requireText(body.description, "La description", { max: 300 });
    if (!Number.isSafeInteger(body.amount) || body.amount < 0) throw new HttpError(400, "Le montant doit être un nombre entier positif.");
    const currency = requireEnum(body.currency || "XAF", ["XAF", "EUR", "USD"], "La devise");
    const status = requireEnum(body.status || "impayée", ["impayée", "payée", "annulée"], "Le statut");
    const dueDate = optionalDate(body.dueDate, "La date d’échéance");
    const pdfUrl = body.pdfUrl ? optionalUrl(body.pdfUrl, "Le lien PDF") : null;
    const paymentUrl = body.paymentUrl ? optionalUrl(body.paymentUrl, "Le lien de paiement") : null;
    try {
      const result = db.prepare("INSERT INTO invoices (client_id,reference,description,amount,currency,status,due_date,pdf_url,payment_url) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(clientId, reference, description, body.amount, currency, status, dueDate, pdfUrl, paymentUrl);
      const client = db.prepare("SELECT name,email FROM users WHERE id=?").get(clientId);
      queueEmail(client.email, `Nouvelle facture ${reference} — Siksoft`, `Bonjour ${client.name},\n\nUne facture est disponible dans votre espace client.\nRéférence : ${reference}\nDescription : ${description}\nMontant : ${new Intl.NumberFormat("fr-FR").format(body.amount)} ${currency}\nÉchéance : ${dueDate || "non précisée"}`);
      void flushEmailOutbox();
      return json(response, 201, { id: Number(result.lastInsertRowid), clientId, reference, description, amount: body.amount, currency, status, dueDate });
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "Cette référence de facture existe déjà.");
      throw error;
    }
  }
  const adminInvoice = path.match(/^\/api\/admin\/invoices\/(\d+)$/);
  if (method === "PATCH" && adminInvoice) {
    const id = requireId(adminInvoice[1]);
    const invoice = db.prepare("SELECT i.*,u.name,u.email FROM invoices i JOIN users u ON u.id=i.client_id WHERE i.id=?").get(id);
    if (!invoice) throw new HttpError(404, "Facture introuvable.");
    const status = body.status === undefined ? invoice.status : requireEnum(body.status, ["impayée", "payée", "annulée"], "Le statut");
    db.prepare("UPDATE invoices SET status=? WHERE id=?").run(status, id);
    if (status !== invoice.status) {
      queueEmail(invoice.email, `Mise à jour de la facture ${invoice.reference} — Siksoft`, `Bonjour ${invoice.name},\n\nLe statut de votre facture ${invoice.reference} est maintenant : ${status}.`);
      void flushEmailOutbox();
    }
    return json(response, 200, { id, status });
  }
  const adminContact = path.match(/^\/api\/admin\/contacts\/(\d+)$/);
  if (method === "PATCH" && adminContact) {
    const status = requireEnum(body.status, ["nouvelle", "en cours", "traitée"], "Le statut");
    const result = db.prepare("UPDATE contact_requests SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, requireId(adminContact[1]));
    if (!result.changes) throw new HttpError(404, "Demande introuvable.");
    return json(response, 200, { id: Number(adminContact[1]), status });
  }

  if (method === "GET" && path === "/api/admin/projects") {
    return json(response, 200, db.prepare(`${projectSelect} ORDER BY p.updated_at DESC`).all().map((row) => projectDetails(row)));
  }
  if (method === "POST" && path === "/api/admin/projects") return json(response, 201, saveProject(body));
  const adminProject = path.match(/^\/api\/admin\/projects\/(\d+)$/);
  if (method === "PATCH" && adminProject) {
    const project = findProject(adminProject[1]);
    if (!project) throw new HttpError(404, "Projet introuvable.");
    return json(response, 200, saveProject(body, project));
  }
  if (method === "DELETE" && adminProject) {
    const id = requireId(adminProject[1]);
    const result = db.prepare("UPDATE projects SET status='archivé',is_visible=0,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
    if (!result.changes) throw new HttpError(404, "Projet introuvable.");
    return json(response, 200, { id, status: "archivé", isVisible: false });
  }

  if (method === "GET" && path === "/api/admin/users") {
    return json(response, 200, db.prepare("SELECT * FROM users ORDER BY created_at DESC").all().map(cleanUser));
  }
  if (method === "POST" && path === "/api/admin/users") {
    const name = requireText(body.name, "Le nom", { max: 120 });
    const email = requireEmail(body.email);
    const password = requireText(body.password, "Le mot de passe", { min: 12, max: 200 });
    const role = requireEnum(body.role, ["client", "team", "admin"], "Le rôle");
    const passwordHash = await hashPassword(password);
    try {
      const result = db.prepare(`INSERT INTO users (name,email,password_hash,role,company,phone,position,access_level)
        VALUES (?,?,?,?,?,?,?,?)`).run(name,email,passwordHash,role,body.company ? requireText(body.company,"L’entreprise",{max:160}):null,
        body.phone ? requireText(body.phone,"Le téléphone",{max:40}):null,body.position ? requireText(body.position,"Le poste",{max:120}):null,role === "admin" ? "admin" : null);
      return json(response, 201, cleanUser(db.prepare("SELECT * FROM users WHERE id=?").get(Number(result.lastInsertRowid))));
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "Un compte utilise déjà cette adresse e-mail.");
      throw error;
    }
  }
  const adminUser = path.match(/^\/api\/admin\/users\/(\d+)$/);
  if (method === "PATCH" && adminUser) {
    const id = requireId(adminUser[1]);
    const target = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    if (!target) throw new HttpError(404, "Compte introuvable.");
    const name = body.name === undefined ? target.name : requireText(body.name,"Le nom",{max:120});
    const role = body.role === undefined ? target.role : requireEnum(body.role,["client","team","admin"],"Le rôle");
    const active = Number(optionalBoolean(body.active, Boolean(target.active), "L’état du compte"));
    if (id === user.id && !active) throw new HttpError(400, "Vous ne pouvez pas désactiver votre propre compte.");
    db.prepare("UPDATE users SET name=?,role=?,active=?,company=?,phone=?,position=?,access_level=? WHERE id=?")
      .run(name,role,active,body.company === undefined ? target.company : (body.company ? requireText(body.company,"L’entreprise",{max:160}):null),
        body.phone === undefined ? target.phone : (body.phone ? requireText(body.phone,"Le téléphone",{max:40}):null),
        body.position === undefined ? target.position : (body.position ? requireText(body.position,"Le poste",{max:120}):null),role === "admin" ? (target.access_level || "admin") : null,id);
    if (!active || role !== target.role) db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
    return json(response, 200, cleanUser(db.prepare("SELECT * FROM users WHERE id=?").get(id)));
  }
  const resetPassword = path.match(/^\/api\/admin\/users\/(\d+)\/password$/);
  if (method === "PATCH" && resetPassword) {
    const id = requireId(resetPassword[1]);
    if (!db.prepare("SELECT id FROM users WHERE id=?").get(id)) throw new HttpError(404,"Compte introuvable.");
    const password = requireText(body.password,"Le nouveau mot de passe",{min:12,max:200});
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(await hashPassword(password),id);
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
    return json(response, 200, { message: "Mot de passe mis à jour; les anciennes sessions ont été fermées." });
  }

  for (const kind of ["categories", "technologies"]) {
    const table = kind;
    const collection = `/api/admin/${kind}`;
    if (method === "GET" && path === collection) return json(response, 200, db.prepare(`SELECT id,name,slug FROM ${table} ORDER BY name`).all());
    if (method === "POST" && path === collection) {
      const name = requireText(body.name,"Le nom",{max:100});
      const slug = makeSlug(body.slug ? requireText(body.slug,"Le slug",{max:120}) : name);
      if (!slug) throw new HttpError(400,"Le slug ne peut pas être vide.");
      try {
        const result = db.prepare(`INSERT INTO ${table} (name,slug) VALUES (?,?)`).run(name,slug);
        return json(response, 201, { id: Number(result.lastInsertRowid), name, slug });
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) throw new HttpError(409,"Ce nom ou ce slug existe déjà.");
        throw error;
      }
    }
    const item = path.match(new RegExp(`^${collection}/(\\d+)$`));
    if (method === "PATCH" && item) {
      const id = requireId(item[1]);
      const current = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
      if (!current) throw new HttpError(404,"Élément introuvable.");
      const name = body.name === undefined ? current.name : requireText(body.name,"Le nom",{max:100});
      const slug = body.slug === undefined ? (body.name === undefined ? current.slug : makeSlug(name)) : makeSlug(requireText(body.slug,"Le slug",{max:120}));
      if (!slug) throw new HttpError(400,"Le slug ne peut pas être vide.");
      try { db.prepare(`UPDATE ${table} SET name=?,slug=? WHERE id=?`).run(name,slug,id); }
      catch (error) { if (String(error.message).includes("UNIQUE")) throw new HttpError(409,"Ce nom ou ce slug existe déjà."); throw error; }
      return json(response, 200, { id,name,slug });
    }
    if (method === "DELETE" && item) {
      try {
        const result = db.prepare(`DELETE FROM ${table} WHERE id=?`).run(requireId(item[1]));
        if (!result.changes) throw new HttpError(404,"Élément introuvable.");
        return json(response, 200, { deleted: true });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409,"Cet élément est encore utilisé par un projet.");
      }
    }
  }

  if (method === "GET" && path === "/api/admin/services") {
    return json(response, 200, db.prepare("SELECT id,title,slug,description,icon,active,position FROM services ORDER BY position,id").all());
  }
  if (method === "POST" && path === "/api/admin/services") {
    const title = requireText(body.title,"Le titre",{max:160});
    const slug = makeSlug(body.slug ? requireText(body.slug,"Le slug",{max:160}) : title);
    if (!slug) throw new HttpError(400,"Le slug ne peut pas être vide.");
    const description = requireText(body.description,"La description",{max:2000});
    const icon = body.icon ? requireText(body.icon,"L’icône",{max:80}):null;
    const position = body.position === undefined ? 0 : Number(body.position);
    if (!Number.isSafeInteger(position) || position < 0) throw new HttpError(400,"La position doit être un entier positif.");
    try {
      const result = db.prepare("INSERT INTO services (title,slug,description,icon,position) VALUES (?,?,?,?,?)").run(title,slug,description,icon,position);
      return json(response, 201, db.prepare("SELECT id,title,slug,description,icon,active,position FROM services WHERE id=?").get(Number(result.lastInsertRowid)));
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409,"Ce service ou son slug existe déjà.");
      throw error;
    }
  }
  const adminService = path.match(/^\/api\/admin\/services\/(\d+)$/);
  if (method === "PATCH" && adminService) {
    const id = requireId(adminService[1]);
    const current = db.prepare("SELECT * FROM services WHERE id=?").get(id);
    if (!current) throw new HttpError(404,"Service introuvable.");
    const title = body.title === undefined ? current.title : requireText(body.title,"Le titre",{max:160});
    const slug = body.slug === undefined ? (body.title === undefined ? current.slug : makeSlug(title)) : makeSlug(requireText(body.slug,"Le slug",{max:160}));
    if (!slug) throw new HttpError(400,"Le slug ne peut pas être vide.");
    const description = body.description === undefined ? current.description : requireText(body.description,"La description",{max:2000});
    const active = Number(optionalBoolean(body.active, Boolean(current.active), "La visibilité du service"));
    const position = body.position === undefined ? current.position : Number(body.position);
    if (!Number.isSafeInteger(position) || position < 0) throw new HttpError(400,"La position doit être un entier positif.");
    try { db.prepare("UPDATE services SET title=?,slug=?,description=?,active=?,position=? WHERE id=?").run(title,slug,description,active,position,id); }
    catch (error) { if (String(error.message).includes("UNIQUE")) throw new HttpError(409,"Ce service ou son slug existe déjà."); throw error; }
    return json(response, 200, db.prepare("SELECT id,title,slug,description,icon,active,position FROM services WHERE id=?").get(id));
  }
  if (method === "DELETE" && adminService) {
    const result = db.prepare("UPDATE services SET active=0 WHERE id=?").run(requireId(adminService[1]));
    if (!result.changes) throw new HttpError(404,"Service introuvable.");
    return json(response, 200, { active: false });
  }

  throw new HttpError(404, "Route introuvable.");
}

export const server = createServer(async (request, response) => {
  try {
    await handle(request, response);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error(error);
    if (!response.headersSent) json(response, status, { error: status === 500 ? "Une erreur interne est survenue." : error.message });
    else response.destroy();
  }
});

setInterval(() => {
  db.prepare("DELETE FROM sessions WHERE julianday(expires_at) <= julianday('now')").run();
  db.prepare("DELETE FROM password_resets WHERE julianday(expires_at) <= julianday('now')").run();
  void flushEmailOutbox();
}, 60 * 1000).unref();
