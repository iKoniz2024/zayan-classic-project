import axios from "axios";
import { getApiUrl } from "./getApiUrl";

const axiosSecure = axios.create({
  baseURL: getApiUrl(),
  timeout: 15000,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

let refreshPromise = null;

axiosSecure.interceptors.request.use((config) => {
  config.baseURL = getApiUrl();
  return config;
});

axiosSecure.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // If the error is 401 (Unauthorized), we haven't retried yet, and we are not already trying to refresh
    if (
      error.response &&
      error.response.status === 401 &&
      !originalRequest._retry &&
      originalRequest.url &&
      !originalRequest.url.includes("/auth/refresh-token")
    ) {
      originalRequest._retry = true;
      try {
        if (!refreshPromise) {
          refreshPromise = axios
            .post(
              `${getApiUrl()}/auth/refresh-token`,
              {},
              { withCredentials: true, timeout: 15000 }
            )
            .finally(() => {
              refreshPromise = null;
            });
        }
        await refreshPromise;
        // Retry the original request
        return axiosSecure(originalRequest);
      } catch (refreshError) {
        // If refresh fails, redirect to login (unless already on /login)
        if (typeof window !== "undefined" && window.location.pathname !== "/login") {
          window.location.href = "/login";
        }
        return Promise.reject(refreshError);
      }
    }
    return Promise.reject(error);
  }
);

export default axiosSecure;
