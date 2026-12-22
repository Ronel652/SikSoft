import { apiRequest } from "./services/api.js";

const menuButton = document.querySelector(".menu-toggle");
const mainNav = document.querySelector(".main-nav");

function closeMenu() {
  if (!menuButton || !mainNav) return;
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.setAttribute("aria-label", "Ouvrir le menu");
  mainNav.classList.remove("is-open");
}

menuButton?.addEventListener("click", () => {
  const isOpen = menuButton.getAttribute("aria-expanded") === "true";
  menuButton.setAttribute("aria-expanded", String(!isOpen));
  menuButton.setAttribute("aria-label", isOpen ? "Ouvrir le menu" : "Fermer le menu");
  mainNav?.classList.toggle("is-open", !isOpen);
});

mainNav?.querySelectorAll("a").forEach((link) => link.addEventListener("click", closeMenu));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeMenu(); });

const yearElement = document.querySelector("#current-year");
if (yearElement) yearElement.textContent = String(new Date().getFullYear());

const filterButtons = document.querySelectorAll(".filter-button");
const projectGrid = document.querySelector(".project-grid");
const emptyProjects = document.querySelector(".empty-projects");
const technologyFilter = document.querySelector("#project-technology-filter");
let activeCategory = "all";

function applyProjectFilter() {
  const activeTechnology = technologyFilter?.value || "";
  projectGrid?.querySelectorAll(".project-card").forEach((project) => {
    const categoryMatches = activeCategory === "all" || project.dataset.category === activeCategory;
    const projectTechnologies = (project.dataset.technologies || "").split(",").filter(Boolean);
    const technologyMatches = !activeTechnology || projectTechnologies.includes(activeTechnology);
    project.hidden = !categoryMatches || !technologyMatches;
  });
}

filterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    filterButtons.forEach((filterButton) => {
      const selected = filterButton === button;
      filterButton.classList.toggle("is-selected", selected);
      filterButton.setAttribute("aria-pressed", String(selected));
    });
    activeCategory = button.dataset.filter;
    applyProjectFilter();
  });
});
technologyFilter?.addEventListener("change", applyProjectFilter);

const projectDialog = document.querySelector("#project-dialog");
const dialogClose = projectDialog?.querySelector(".dialog-close");
const dialogTitle = document.querySelector("#project-dialog-title");
const dialogCategory = document.querySelector("#project-dialog-category");
const dialogDescription = document.querySelector("#project-dialog-description");
const dialogTechnologies = document.querySelector("#project-dialog-technologies");
const dialogDemo = document.querySelector("#project-dialog-demo");

dialogClose?.addEventListener("click", () => projectDialog.close());
projectDialog?.addEventListener("click", (event) => {
  if (event.target === projectDialog) projectDialog.close();
});

function safeImageUrl(value, category) {
  const fallback = category === "mobile" ? "/assets/images/projet-mobile.svg"
    : category === "cloud" ? "/assets/images/projet-elearning.svg"
      : "/assets/images/projet-web.svg";
  if (typeof value !== "string") return fallback;
  if (value.startsWith("/assets/")) return value;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : fallback;
  } catch { return fallback; }
}

async function showProject(project) {
  if (!projectDialog) return;
  dialogTitle.textContent = project.title;
  dialogCategory.textContent = project.category?.name || "Réalisation";
  dialogDescription.textContent = project.summary || "Chargement du détail…";
  dialogTechnologies.replaceChildren();
  dialogDemo.hidden = true;
  projectDialog.showModal();

  try {
    const detail = await apiRequest(`/projects/${encodeURIComponent(project.slug)}`);
    dialogTitle.textContent = detail.title;
    dialogCategory.textContent = detail.category?.name || "Réalisation";
    dialogDescription.textContent = detail.description || detail.summary || "Aucune description disponible.";
    detail.technologies?.forEach((technology) => {
      const tag = document.createElement("li");
      tag.textContent = technology.name;
      dialogTechnologies.append(tag);
    });
    if (detail.demoUrl) {
      dialogDemo.href = detail.demoUrl;
      dialogDemo.hidden = false;
    }
  } catch (error) {
    dialogDescription.textContent = error.message;
  }
}

function createProjectCard(project) {
  const category = project.category?.slug || "autres";
  const card = document.createElement("article");
  card.className = "project-card";
  card.dataset.category = category;
  card.dataset.technologies = (project.technologies || []).map((technology) => technology.slug).join(",");

  const button = document.createElement("button");
  button.type = "button";
  button.className = "project-link project-button";
  button.setAttribute("aria-label", `Voir le projet : ${project.title}`);
  button.addEventListener("click", () => showProject(project));

  const imageBox = document.createElement("div");
  imageBox.className = "project-image";
  const image = document.createElement("img");
  image.src = safeImageUrl(project.images?.[0], category);
  image.alt = `Aperçu du projet ${project.title}`;
  image.loading = "lazy";
  image.width = 800;
  image.height = 520;
  imageBox.append(image);

  const tag = document.createElement("span");
  tag.className = `project-tag${category === "mobile" ? " tag-orange" : category === "cloud" ? " tag-purple" : ""}`;
  tag.textContent = project.category?.name || "Réalisation";
  imageBox.append(tag);

  const info = document.createElement("div");
  info.className = "project-info";
  const text = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = project.title;
  const summary = document.createElement("p");
  summary.textContent = project.summary || "Découvrir cette réalisation Siksoft.";
  text.append(title, summary);
  const arrow = document.createElement("span");
  arrow.className = "project-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  info.append(text, arrow);
  button.append(imageBox, info);
  card.append(button);
  return card;
}

async function loadPublicProjects() {
  if (!projectGrid) return;
  try {
    const [projects, categories, technologies] = await Promise.all([
      apiRequest("/projects"), apiRequest("/categories"), apiRequest("/technologies"),
    ]);
    const filters = document.querySelector(".project-filters");
    if (filters && categories.length) {
      filters.replaceChildren();
      [{ name: "Tous", slug: "all" }, ...categories].forEach((category, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `filter-button${index === 0 ? " is-selected" : ""}`;
        button.dataset.filter = category.slug;
        button.setAttribute("aria-pressed", String(index === 0));
        button.textContent = category.name;
        button.addEventListener("click", () => {
          filters.querySelectorAll(".filter-button").forEach((filterButton) => {
            const selected = filterButton === button;
            filterButton.classList.toggle("is-selected", selected);
            filterButton.setAttribute("aria-pressed", String(selected));
          });
          activeCategory = category.slug;
          applyProjectFilter();
        });
        filters.append(button);
      });
    }
    if (technologyFilter) {
      technologyFilter.replaceChildren();
      const allOption = document.createElement("option");
      allOption.value = "";
      allOption.textContent = "Toutes";
      technologyFilter.append(allOption);
      technologies.forEach((technology) => {
        const option = document.createElement("option");
        option.value = technology.slug;
        option.textContent = technology.name;
        technologyFilter.append(option);
      });
    }
    projectGrid.replaceChildren();
    if (!projects.length) {
      emptyProjects.hidden = false;
      return;
    }
    emptyProjects.hidden = true;
    projects.forEach((project) => projectGrid.append(createProjectCard(project)));
    activeCategory = document.querySelector(".filter-button.is-selected")?.dataset.filter || "all";
    applyProjectFilter();
  } catch {
    // L’illustration de démonstration reste visible si l’API n’est pas démarrée.
  }
}

loadPublicProjects();

const serviceGrid = document.querySelector(".service-grid");
const serviceIconStyles = { code: "icon-blue", mobile: "icon-orange", cloud: "icon-purple", consulting: "icon-green" };
async function loadPublicServices() {
  if (!serviceGrid) return;
  try {
    const services = await apiRequest("/services");
    if (!services.length) return;
    serviceGrid.replaceChildren();
    services.forEach((service) => {
      const card = document.createElement("article");
      card.className = "service-card";
      const icon = document.createElement("span");
      icon.className = `service-icon ${serviceIconStyles[service.icon] || "icon-blue"}`;
      icon.setAttribute("aria-hidden", "true");
      const image = document.createElement("img");
      image.src = `/assets/icons/${serviceIconStyles[service.icon] ? service.icon : "code"}.svg`;
      image.alt = "";
      icon.append(image);
      const title = document.createElement("h3");
      title.textContent = service.title;
      const description = document.createElement("p");
      description.textContent = service.description;
      const link = document.createElement("a");
      link.href = "#contact";
      link.append(document.createTextNode("Parlons de votre projet "));
      const arrow = document.createElement("span");
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      link.append(arrow);
      card.append(icon, title, description, link);
      serviceGrid.append(card);
    });
  } catch {
    // Les cartes de démonstration restent visibles si l’API n’est pas démarrée.
  }
}
loadPublicServices();

const serviceSelect = document.querySelector("#contact-service");
if (serviceSelect) {
  apiRequest("/services")
    .then((services) => services.forEach((service) => {
      const option = document.createElement("option");
      option.value = String(service.id);
      option.textContent = service.title;
      serviceSelect.append(option);
    }))
    .catch(() => {});
}

const contactForm = document.querySelector("#contact-form");
contactForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const feedback = contactForm.querySelector("[role='status']");
  const submitButton = contactForm.querySelector("[type='submit']");
  const body = Object.fromEntries(new FormData(contactForm).entries());
  body.serviceId = body.serviceId ? Number(body.serviceId) : null;

  submitButton.disabled = true;
  feedback.textContent = "Envoi de votre demande…";
  feedback.className = "form-feedback";
  try {
    const result = await apiRequest("/contact", { method: "POST", body });
    feedback.textContent = result.message;
    feedback.classList.add("is-success");
    contactForm.reset();
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("is-error");
  } finally {
    submitButton.disabled = false;
  }
});
