import { apiRequest } from "../../services/api.js";

const form = document.querySelector("#login-form");
const feedback = form?.querySelector("[role='status']");
const submit = form?.querySelector("[type='submit']");

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  submit.disabled = true;
  feedback.textContent = "Vérification des identifiants…";
  feedback.className = "form-feedback";
  try {
    await apiRequest("/auth/login", {
      method: "POST",
      body: { email: data.get("email"), password: data.get("password") },
    });
    window.location.assign("/pages/dashboard.html");
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("is-error");
    submit.disabled = false;
  }
});
