import { apiRequest } from "../../services/api.js";

const token = new URLSearchParams(window.location.search).get("token");
const requestForm = document.querySelector("#reset-request-form");
const confirmForm = document.querySelector("#reset-confirm-form");
const title = document.querySelector("#reset-title");
const intro = document.querySelector(".reset-panel > .auth-intro");

if (token) {
  requestForm.hidden = true;
  confirmForm.hidden = false;
  title.textContent = "Choisir un nouveau mot de passe";
  intro.textContent = "Créez un mot de passe d’au moins 12 caractères.";
}

requestForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = requestForm.querySelector("[type='submit']");
  const feedback = requestForm.querySelector("[role='status']");
  button.disabled = true;
  feedback.textContent = "Envoi en cours…";
  feedback.className = "form-feedback";
  try {
    const data = new FormData(requestForm);
    const result = await apiRequest("/auth/password-reset/request", { method: "POST", body: { email: data.get("email") } });
    feedback.textContent = result.message;
    feedback.classList.add("is-success");
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("is-error");
  } finally { button.disabled = false; }
});

confirmForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = confirmForm.querySelector("[type='submit']");
  const feedback = confirmForm.querySelector("[role='status']");
  const data = new FormData(confirmForm);
  const password = String(data.get("password") || "");
  if (password !== data.get("confirmation")) {
    feedback.textContent = "Les deux mots de passe ne correspondent pas.";
    feedback.className = "form-feedback is-error";
    return;
  }
  button.disabled = true;
  feedback.textContent = "Mise à jour en cours…";
  feedback.className = "form-feedback";
  try {
    const result = await apiRequest("/auth/password-reset/confirm", { method: "POST", body: { token, password } });
    feedback.textContent = result.message;
    feedback.classList.add("is-success");
    window.setTimeout(() => window.location.assign("/pages/login.html"), 1600);
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("is-error");
    button.disabled = false;
  }
});
