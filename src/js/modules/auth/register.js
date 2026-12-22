import { apiRequest } from "../../services/api.js";

const form = document.querySelector("#register-form");
const feedback = form?.querySelector("[role='status']");
const submit = form?.querySelector("[type='submit']");

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const password = String(data.get("password") || "");
  const confirmation = String(data.get("confirmPassword") || "");

  if (password !== confirmation) {
    feedback.textContent = "Les deux mots de passe ne correspondent pas.";
    feedback.className = "form-feedback is-error";
    return;
  }

  submit.disabled = true;
  feedback.textContent = "Création de votre espace client…";
  feedback.className = "form-feedback";
  try {
    await apiRequest("/auth/register", {
      method: "POST",
      body: {
        name: `${String(data.get("firstName") || "").trim()} ${String(data.get("lastName") || "").trim()}`.trim(),
        email: data.get("email"),
        company: data.get("company"),
        phone: data.get("phone"),
        password,
      },
    });
    window.location.assign("/pages/dashboard.html");
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("is-error");
    submit.disabled = false;
  }
});
