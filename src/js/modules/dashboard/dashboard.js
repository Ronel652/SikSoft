import { apiRequest } from "../../services/api.js";

const name = document.querySelector("#dashboard-name");
const description = document.querySelector("#dashboard-description");
const notice = document.querySelector("#dashboard-notice");
const projectList = document.querySelector("#dashboard-projects");
const documentList = document.querySelector("#dashboard-documents");
const logout = document.querySelector("#logout-button");
let currentUser = null;
let currentProjects = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showNotice(message, state = "ready") {
  if (!notice) return;
  notice.textContent = message;
  notice.className = `dashboard-notice is-${state}`;
}

function showLoadError(error) {
  // Keep technical details in the browser console while showing a clear message in the page.
  console.error("Impossible de charger l’espace utilisateur :", error);
  showNotice("Impossible de charger votre espace. Vérifiez votre connexion Internet, puis actualisez la page. Si le problème persiste, contactez l’équipe Siksoft.", "error");
}

function bindUpdateForm(form, submitAction) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type='submit']");
    button.disabled = true;
    try {
      await submitAction(new FormData(form));
      showNotice("Mise à jour enregistrée.");
      await loadDashboard();
    } catch (error) {
      showNotice(error.message, "error");
      button.disabled = false;
    }
  });
}

function localDate(value) {
  return value ? new Date(value).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "";
}

function feedbackFor(form, message, isError = false) {
  const feedback = form.querySelector(".inline-feedback");
  if (feedback) {
    feedback.textContent = message;
    feedback.classList.toggle("is-error", isError);
    feedback.classList.toggle("is-success", !isError);
  }
}

async function loadClientWorkspace() {
  const { unreadMessages } = await apiRequest("/client/notifications");
  const notification = document.querySelector("#notification-count");
  notification.textContent = unreadMessages > 9 ? "9+" : String(unreadMessages);
  notification.hidden = unreadMessages === 0;
  const [requests, messages, invoices, activity] = await Promise.all([
    apiRequest("/client/requests"), apiRequest("/client/messages"), apiRequest("/client/invoices"), apiRequest("/client/activity"),
  ]);
  document.querySelector("#pending-request-count").textContent = requests.filter((item) => ["nouvelle", "en cours"].includes(item.status)).length;
  document.querySelector("#unpaid-invoice-count").textContent = invoices.filter((item) => item.status === "impayée").length;
  renderRequests(requests);
  renderMessages(messages);
  renderInvoices(invoices);
  renderActivity(activity);
}

function renderRequests(requests) {
  const container = document.querySelector("#client-requests");
  container.replaceChildren();
  if (!requests.length) return container.append(element("p", "muted-empty", "Vous n’avez pas encore envoyé de demande."));
  requests.forEach((request) => {
    const row = element("article", "record-row request-row");
    const info = element("div", "record-info");
    info.append(element("strong", "", request.subject), element("small", "", `${request.serviceType} · ${localDate(request.createdAt)}`));
    row.append(info, element("span", `record-status status-${request.status === "traitée" ? "done" : request.status === "nouvelle" ? "waiting" : "active"}`, request.status));
    if (request.status === "nouvelle") {
      const actions = element("div", "record-actions");
      const edit = element("button", "text-button", "Modifier");
      edit.type = "button";
      edit.addEventListener("click", () => {
        const form = element("form", "request-edit-form");
        const subject = document.createElement("input"); subject.name = "subject"; subject.value = request.subject; subject.maxLength = 180; subject.required = true;
        const message = document.createElement("textarea"); message.name = "message"; message.value = request.message; message.minLength = 10; message.maxLength = 5000; message.required = true;
        const save = element("button", "client-submit", "Enregistrer"); save.type = "submit";
        const cancel = element("button", "text-button", "Fermer"); cancel.type = "button"; cancel.addEventListener("click", () => form.remove());
        const feedback = element("p", "inline-feedback form-wide", ""); feedback.setAttribute("role", "status");
        form.append(subject, message, save, cancel, feedback); row.after(form);
        form.addEventListener("submit", async (event) => {
          event.preventDefault(); save.disabled = true;
          try { await apiRequest(`/client/requests/${request.id}`, { method: "PATCH", body: Object.fromEntries(new FormData(form)) }); await loadClientWorkspace(); }
          catch (error) { feedbackFor(form, error.message, true); save.disabled = false; }
        });
      });
      const cancel = element("button", "text-button text-danger", "Annuler");
      cancel.type = "button";
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try { await apiRequest(`/client/requests/${request.id}`, { method: "DELETE" }); await loadClientWorkspace(); }
        catch (error) { showNotice(error.message, "error"); cancel.disabled = false; }
      });
      actions.append(edit, cancel); row.append(actions);
    }
    row.append(element("p", "record-description", request.message));
    container.append(row);
  });
}

function renderMessages(messages) {
  const container = document.querySelector("#client-messages");
  container.replaceChildren();
  if (!messages.length) container.append(element("p", "muted-empty", "Aucun message pour le moment. Vous pouvez écrire à l’équipe ci-dessous."));
  messages.forEach((message) => {
    const item = element("article", `message-item${message.senderId === currentUser.id ? " is-mine" : ""}`);
    item.append(element("div", "message-meta", `${message.senderName} · ${localDate(message.createdAt)}`), element("p", "", message.body));
    container.append(item);
  });
  const projectSelect = document.querySelector("#message-project");
  const previous = projectSelect.value;
  projectSelect.replaceChildren();
  const general = element("option", "", "Question générale"); general.value = ""; projectSelect.append(general);
  currentProjects.forEach((project) => {
    const option = element("option", "", project.title); option.value = project.id; projectSelect.append(option);
  });
  projectSelect.value = previous;
}

function renderInvoices(invoices) {
  const container = document.querySelector("#client-invoices");
  container.replaceChildren();
  if (!invoices.length) return container.append(element("p", "muted-empty", "Aucune facture n’est associée à votre compte."));
  invoices.forEach((invoice) => {
    const row = element("article", "record-row invoice-row");
    const info = element("div", "record-info");
    info.append(element("strong", "", invoice.reference), element("small", "", `${invoice.description} · ${invoice.dueDate ? `Échéance ${localDate(invoice.dueDate)}` : localDate(invoice.createdAt)}`));
    const amount = element("strong", "invoice-amount", new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(invoice.amount) + ` ${invoice.currency}`);
    const status = element("span", `record-status status-${invoice.status === "payée" ? "done" : invoice.status === "impayée" ? "waiting" : "active"}`, invoice.status);
    row.append(info, amount, status);
    if (invoice.hasPdf) {
      const download = element("a", "text-button", "Télécharger le PDF"); download.href = `/api/client/invoices/${invoice.id}/download`; row.append(download);
    }
    if (invoice.hasPayment && invoice.status === "impayée") {
      const pay = element("a", "client-submit invoice-pay", "Régler"); pay.href = `/api/client/invoices/${invoice.id}/pay`; row.append(pay);
    }
    container.append(row);
  });
}

function renderActivity(entries) {
  const container = document.querySelector("#client-activity");
  container.replaceChildren();
  if (!entries.length) return container.append(element("p", "muted-empty", "Votre activité apparaîtra ici au fil des mises à jour."));
  const labels = { project: "Mise à jour du projet", request: "Demande envoyée", message: "Message", invoice: "Facture" };
  entries.forEach((entry) => {
    const row = element("div", "activity-row");
    row.append(element("span", "activity-dot", ""), element("strong", "", labels[entry.type] || "Activité"), element("span", "", entry.label), element("time", "", localDate(entry.createdAt)));
    container.append(row);
  });
}

async function loadTeamMessages() {
  const messages = await apiRequest("/team/messages");
  const panel = document.querySelector("#messages");
  panel.hidden = false;
  panel.querySelector("#messages-title").textContent = "Conversations clients";
  panel.querySelector(".panel-heading p").textContent = "Messages des clients associés à vos projets";
  document.querySelector("#message-form").hidden = true;
  const container = document.querySelector("#client-messages");
  container.replaceChildren();
  if (!messages.length) return container.append(element("p", "muted-empty", "Aucun message client pour le moment."));
  messages.forEach((message) => {
    const item = element("article", "team-message-row");
    const projectName = message.projectTitle || "Question générale";
    item.append(element("div", "message-meta", `${message.clientName} · ${projectName} · ${localDate(message.createdAt)}`));
    item.append(element("p", "", `${message.senderName} : ${message.body}`));
    const form = element("form", "team-reply-form");
    const input = document.createElement("input"); input.name = "message"; input.maxLength = 4000; input.required = true; input.placeholder = "Répondre à ce client…";
    const send = element("button", "client-submit", "Répondre"); send.type = "submit";
    const feedback = element("p", "inline-feedback", ""); feedback.setAttribute("role", "status");
    form.append(input, send, feedback);
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); send.disabled = true;
      try {
        await apiRequest("/team/messages", { method: "POST", body: { clientId: message.clientId, projectId: message.projectId, message: input.value } });
        feedback.textContent = "Réponse envoyée."; input.value = "";
      } catch (error) { feedback.textContent = error.message; feedback.classList.add("is-error"); }
      finally { send.disabled = false; }
    });
    item.append(form); container.append(item);
  });
}

document.querySelector("#request-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("[type='submit']"); button.disabled = true;
  try {
    await apiRequest("/client/requests", { method: "POST", body: Object.fromEntries(new FormData(form)) });
    form.reset(); feedbackFor(form, "Votre demande a bien été envoyée."); await loadClientWorkspace();
  } catch (error) { feedbackFor(form, error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector("#message-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("[type='submit']"); button.disabled = true;
  const data = new FormData(form);
  try {
    await apiRequest("/client/messages", { method: "POST", body: { message: data.get("message"), projectId: data.get("projectId") || null } });
    form.reset(); feedbackFor(form, "Message envoyé à l’équipe Siksoft."); await loadClientWorkspace();
  } catch (error) { feedbackFor(form, error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector("#profile-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget; const button = form.querySelector("[type='submit']"); button.disabled = true;
  try {
    const { user } = await apiRequest("/auth/profile", { method: "PATCH", body: Object.fromEntries(new FormData(form)) });
    currentUser = user; document.querySelector("#dashboard-user-name").textContent = user.name;
    document.querySelector("#dashboard-avatar").textContent = user.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    document.querySelector("#dashboard-name").textContent = user.name.split(" ")[0];
    feedbackFor(form, "Profil mis à jour.");
  } catch (error) { feedbackFor(form, error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector("#password-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget; const data = new FormData(form); const button = form.querySelector("[type='submit']"); button.disabled = true;
  try {
    await apiRequest("/auth/password", { method: "PATCH", body: Object.fromEntries(data) });
    form.reset(); feedbackFor(form, "Mot de passe modifié. Les autres sessions ont été fermées.");
  } catch (error) { feedbackFor(form, error.message, true); }
  finally { button.disabled = false; }
});

function renderProject(project, canUpdate) {
  const card = element("article", "dashboard-project");
  const header = element("div", "dashboard-project-heading");
  const titleGroup = element("div");
  titleGroup.append(element("p", "project-category", project.category?.name || "Projet"));
  titleGroup.append(element("h2", "", project.title));
  const statusClass = project.status === "livré" ? "done" : project.status === "en cours" ? "active" : "waiting";
  header.append(titleGroup, element("span", `status-badge status-${statusClass}`, project.status));
  const milestones = project.milestones || [];
  const completion = project.status === "livré" ? 100 : milestones.length
    ? Math.round(milestones.filter((item) => item.state === "terminé").length / milestones.length * 100) : 0;
  const progress = element("div", "project-progress");
  const track = element("div", "progress-track");
  const fill = element("div", "progress-fill");
  fill.style.width = `${completion}%`;
  track.append(fill);
  progress.append(track, element("span", "progress-label", `${completion}%`));
  header.append(progress);
  const nextDate = milestones.map((item) => item.dueDate).filter(Boolean).sort()[0];
  const date = element("div", "project-date");
  date.append(element("span", "", nextDate ? "Prochaine échéance" : "Échéance"));
  date.append(document.createTextNode(nextDate ? new Date(`${nextDate}T00:00:00`).toLocaleDateString("fr-FR") : "À définir"));
  header.append(date);
  card.append(header);
  if (project.summary) card.append(element("p", "dashboard-project-summary", project.summary));

  if (milestones.length) {
    const section = element("section", "project-detail-list");
    section.append(element("h3", "", "Étapes du projet"));
    const list = element("ul", "milestone-list");
    milestones.forEach((milestone) => {
      const item = element("li", "milestone-item");
      item.append(element("span", "milestone-dot", ""), element("span", "", milestone.title));
      if (milestone.dueDate) item.append(element("time", "milestone-date", new Date(`${milestone.dueDate}T00:00:00`).toLocaleDateString("fr-FR")));
      item.dataset.state = milestone.state;
      if (canUpdate) {
        const form = element("form", "milestone-update-form");
        const select = element("select", "");
        select.setAttribute("aria-label", `État du jalon ${milestone.title}`);
        [["à venir", "À venir"], ["en cours", "En cours"], ["terminé", "Terminé"]].forEach(([value, label]) => {
          const option = element("option", "", label);
          option.value = value;
          option.selected = value === milestone.state;
          select.append(option);
        });
        const save = element("button", "button button-small button-blue", "Enregistrer");
        save.type = "submit";
        form.append(select, save);
        bindUpdateForm(form, (data) => apiRequest(`/team/projects/${project.id}/milestones/${milestone.id}`, { method: "PATCH", body: { state: data.get("state") || select.value } }));
        select.name = "state";
        item.append(form);
      }
      list.append(item);
    });
    section.append(list);
    card.append(section);
  }

  const deliverables = project.deliverables || [];
  if (deliverables.length) {
    const section = element("section", "project-detail-list");
    section.append(element("h3", "", "Livrables disponibles"));
    const list = element("ul", "deliverable-list");
    deliverables.forEach((deliverable) => {
      const item = element("li", "");
      const link = element("a", "deliverable-link", deliverable.name);
      link.href = `/api/downloads/${deliverable.id}`;
      link.setAttribute("rel", "nofollow");
      item.append(link, element("span", "deliverable-type", deliverable.type));
      list.append(item);
    });
    section.append(list);
    card.append(section);
  }

  if (canUpdate) {
    const controls = element("section", "project-detail-list team-controls");
    controls.append(element("h3", "", "Mise à jour du projet"));
    const statusForm = element("form", "dashboard-inline-form");
    const statusSelect = element("select", "");
    statusSelect.name = "status";
    statusSelect.setAttribute("aria-label", "Statut du projet");
    [["en cours", "En cours"], ["livré", "Livré"]].forEach(([value, label]) => {
      const option = element("option", "", label);
      option.value = value;
      option.selected = value === project.status;
      statusSelect.append(option);
    });
    const statusButton = element("button", "button button-small button-blue", "Mettre à jour le statut");
    statusButton.type = "submit";
    statusForm.append(statusSelect, statusButton);
    bindUpdateForm(statusForm, (data) => apiRequest(`/team/projects/${project.id}/status`, { method: "PATCH", body: { status: data.get("status") } }));
    controls.append(statusForm);

    const milestoneForm = element("form", "dashboard-inline-form");
    milestoneForm.append(element("h4", "", "Ajouter un jalon"));
    const milestoneTitle = document.createElement("input");
    milestoneTitle.name = "title";
    milestoneTitle.placeholder = "Nom de l’étape";
    milestoneTitle.maxLength = 180;
    milestoneTitle.required = true;
    milestoneTitle.setAttribute("aria-label", "Nom du nouveau jalon");
    const dueDate = document.createElement("input");
    dueDate.type = "date";
    dueDate.name = "dueDate";
    dueDate.setAttribute("aria-label", "Date prévue du jalon");
    const addMilestone = element("button", "button button-small button-blue", "Ajouter le jalon");
    addMilestone.type = "submit";
    milestoneForm.append(milestoneTitle, dueDate, addMilestone);
    bindUpdateForm(milestoneForm, (data) => apiRequest(`/team/projects/${project.id}/milestones`, { method: "POST", body: { title: data.get("title"), dueDate: data.get("dueDate") || null } }));
    controls.append(milestoneForm);

    const deliverableForm = element("form", "dashboard-inline-form");
    deliverableForm.append(element("h4", "", "Partager un livrable"));
    const fileName = document.createElement("input");
    fileName.name = "name";
    fileName.placeholder = "Nom du livrable";
    fileName.maxLength = 180;
    fileName.required = true;
    fileName.setAttribute("aria-label", "Nom du livrable");
    const fileType = document.createElement("input");
    fileType.name = "type";
    fileType.placeholder = "Type (PDF, lien…)";
    fileType.maxLength = 80;
    fileType.required = true;
    fileType.setAttribute("aria-label", "Type du livrable");
    const fileUrl = document.createElement("input");
    fileUrl.type = "url";
    fileUrl.name = "url";
    fileUrl.placeholder = "https://… (lien privé ou signé)";
    fileUrl.required = true;
    fileUrl.setAttribute("aria-label", "Lien privé du livrable");
    const addFile = element("button", "button button-small button-blue", "Partager le lien");
    addFile.type = "submit";
    deliverableForm.append(fileName, fileType, fileUrl, addFile);
    bindUpdateForm(deliverableForm, (data) => apiRequest(`/team/projects/${project.id}/deliverables`, { method: "POST", body: { name: data.get("name"), type: data.get("type"), url: data.get("url") } }));
    controls.append(deliverableForm);
    card.append(controls);
  }
  return card;
}

async function loadDashboard() {
  try {
    const { user } = await apiRequest("/auth/me");
    currentUser = user;
    document.body.classList.toggle("admin-dashboard", user.role === "admin");
    const firstName = user.name.split(" ")[0];
    name.textContent = firstName;
    document.querySelector("#dashboard-user-name").textContent = user.name;
    document.querySelector("#dashboard-avatar").textContent = user.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    document.querySelector("#dashboard-role-label").textContent = user.role === "client" ? "Compte client" : user.role === "admin" ? (user.accessLevel === "principal" ? "Administration principale" : "Administration") : "Équipe Siksoft";
    const profileForm = document.querySelector("#profile-form");
    profileForm.elements.name.value = user.name || "";
    profileForm.elements.email.value = user.email || "";
    profileForm.elements.phone.value = user.phone || "";
    profileForm.elements.company.value = user.company || "";
    const isClient = user.role === "client";
    const canUpdate = user.role === "team" || user.role === "admin";
    description.textContent = isClient
      ? "Retrouvez les étapes et livrables de vos projets."
      : user.role === "admin" ? "Vue d’ensemble des projets suivis par l’équipe." : "Retrouvez les projets qui vous sont assignés.";
    const projects = await apiRequest(isClient ? "/client/projects" : "/team/projects");
    currentProjects = projects;
    document.querySelector("#active-project-count").textContent = projects.filter((project) => project.status === "en cours").length;
    document.querySelector("#completed-project-count").textContent = projects.filter((project) => project.status === "livré").length;
    if (isClient) await loadClientWorkspace();
    else {
      document.querySelectorAll(".client-only-panel").forEach((panel) => { panel.hidden = true; });
      document.querySelectorAll('.dashboard-nav a[href="#requests"], .dashboard-nav a[href="#invoices"], .dashboard-nav a[href="#documents"]').forEach((link) => { link.hidden = true; });
      document.querySelector(".notification-link").hidden = true;
      document.querySelector("#pending-request-count").closest(".stat-card").hidden = true;
      document.querySelector("#unpaid-invoice-count").closest(".stat-card").hidden = true;
      await loadTeamMessages();
    }
    const deliverables = projects.flatMap((project) => (project.deliverables || []).map((deliverable) => ({ ...deliverable, projectTitle: project.title })));
    documentList.replaceChildren();
    if (!deliverables.length) {
      documentList.append(element("p", "muted-empty", "Vos documents apparaîtront ici lorsqu’ils seront disponibles."));
    } else {
      const list = element("ul", "deliverable-list shared-document-list");
      deliverables.forEach((deliverable) => {
        const item = element("li", "");
        const info = element("div", "shared-document-info");
        const link = element("a", "deliverable-link", deliverable.name);
        link.href = `/api/downloads/${deliverable.id}`;
        link.rel = "nofollow";
        info.append(link, element("small", "", deliverable.projectTitle));
        item.append(info, element("span", "deliverable-type", deliverable.type));
        list.append(item);
      });
      documentList.append(list);
    }
    projectList.replaceChildren();
    if (!projects.length) {
      notice.textContent = isClient ? "Aucun projet n’est encore associé à votre compte." : "Aucun projet ne vous est assigné pour le moment.";
      notice.classList.add("is-empty");
      return;
    }
    projects.forEach((project) => projectList.append(renderProject(project, canUpdate)));
    showNotice(`${projects.length} projet${projects.length > 1 ? "s" : ""} dans votre espace.`, "ready");
  } catch (error) {
    if (error.status === 401) {
      window.location.replace("/pages/login.html");
      return;
    }
    showLoadError(error);
  }
}

logout?.addEventListener("click", async () => {
  logout.disabled = true;
  try { await apiRequest("/auth/logout", { method: "POST" }); }
  finally { window.location.assign("/"); }
});

loadDashboard();
