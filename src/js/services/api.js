export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiRequest(path, { body, headers = {}, ...options } = {}) {
  const requestHeaders = new Headers(headers);
  const request = { ...options, headers: requestHeaders, credentials: "include" };

  if (body !== undefined) {
    requestHeaders.set("Content-Type", "application/json");
    request.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`/api${path}`, request);
  } catch {
    throw new ApiError("Le serveur est indisponible. Démarrez l’API puis réessayez.");
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(result.error || "La requête a échoué.", response.status);
  return result;
}
