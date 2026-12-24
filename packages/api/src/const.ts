/** Constants for the BuildingLink resident API (adapted from evandcoleman/ha-buildinglink, MIT). */

export const AUTH_HOST = "https://auth.buildinglink.com";
export const AUTHORIZE_URL = `${AUTH_HOST}/connect/authorize`;
export const TOKEN_URL = `${AUTH_HOST}/connect/token`;

export const API_HOST = "https://api.buildinglink.com";
export const EVENTLOG_HOST = "https://eventlog-us1.buildinglink.com";
export const CONTENT_HOST = "https://contentcreatorv2-us1.buildinglink.com";
export const CALENDAR_HOST = "https://calendar-us1.buildinglink.com";
export const USERS_HOST = "https://users-us1.buildinglink.com";

export const CLIENT_ID = "ios-resident-app";
export const REDIRECT_URI = "com.buildinglink.resident://oidc-callback";
export const SCOPE = "offline_access internal_resident_app_apis openid uuids";

/**
 * Static client identifiers embedded in the official BuildingLink iOS app.
 * They identify the client application, not any user account.
 */
export const DEFAULT_API_KEY = "hylwvvmjdgc45mt9kab1agriyvuh0nig9qx8djmu";
export const DEFAULT_APIM_SUBSCRIPTION_KEY = "44bfe3e668e84af5b21ed663a5448595";

export const DEFAULT_USER_AGENT =
  "ResidentApp/3.9.45 (com.buildinglink.BuildingLink; build:796; iOS 26.3) Alamofire/5.10.2";

export const DEFAULT_TOKEN_EXPIRY_SECONDS = 900;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_REDIRECT_HOPS = 10;
