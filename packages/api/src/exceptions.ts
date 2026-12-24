/** Errors thrown by the BuildingLink API client. */

export class BuildingLinkError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BuildingLinkError";
  }
}

export class AuthenticationError extends BuildingLinkError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AuthenticationError";
  }
}

export class TokenExpiredError extends AuthenticationError {
  constructor(message = "BuildingLink access token expired and refresh failed.", options?: ErrorOptions) {
    super(message, options);
    this.name = "TokenExpiredError";
  }
}

export class ApiError extends BuildingLinkError {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? defaultHttpErrorMessage(status));
    this.name = "ApiError";
    this.status = status;
  }
}

function defaultHttpErrorMessage(status: number): string {
  switch (status) {
    case 401:
      return "BuildingLink rejected the session token (HTTP 401). Re-authenticate or check BUILDINGLINK_USERNAME/PASSWORD or BUILDINGLINK_REFRESH_TOKEN.";
    case 403:
      return "BuildingLink denied access (HTTP 403). Your account may lack access to this building resource.";
    case 404:
      return "BuildingLink endpoint not found (HTTP 404). The upstream API may have changed; run scripts/check-upstream.ts.";
    case 429:
      return "BuildingLink rate limit exceeded (HTTP 429). Wait before retrying.";
    default:
      return `BuildingLink returned HTTP ${status}.`;
  }
}
