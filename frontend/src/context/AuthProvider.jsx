"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { AuthContext } from "./authContext";
import { getProfile, logoutUser } from "@/services/auth.api";

const AUTH_HINT_KEY = "zayan_auth_hint";

function useMountEffect(fn) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { fn(); }, []);
}

export default function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const fetchUser = useCallback(async () => {
    try {
      const data = await getProfile();
      const userData = data?.user !== undefined ? data.user : (data?._id ? data : null);
      if (typeof window !== "undefined") {
        if (userData) window.localStorage.setItem(AUTH_HINT_KEY, "1");
        else window.localStorage.removeItem(AUTH_HINT_KEY);
      }
      setUser(userData);
      setLoading(false);
      return userData;
    } catch {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(AUTH_HINT_KEY);
      }
      setUser(null);
      setLoading(false);
      return null;
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutUser();
    } catch {
      // ignore
    } finally {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(AUTH_HINT_KEY);
      }
      setUser(null);
    }
  }, []);

  useMountEffect(() => {
    const AUTH_ROUTES = ["/dashboard", "/orders", "/profile", "/change-password"];
    const path = typeof window !== "undefined" ? window.location.pathname : "";
    const isAuthRoute = AUTH_ROUTES.some((prefix) => path.startsWith(prefix));
    const hasAuthHint =
      typeof window !== "undefined" &&
      (window.localStorage.getItem(AUTH_HINT_KEY) === "1" || isAuthRoute);

    if (hasAuthHint) {
      fetchUser();
    } else {
      setUser(null);
      setLoading(false);
    }
  });

  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key !== AUTH_HINT_KEY) return;
      if (e.newValue === "1") {
        fetchUser();
      } else {
        setUser(null);
      }
    };
    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, [fetchUser]);

  const info = useMemo(
    () => ({
      user,
      setUser,
      loading,
      fetchUser,
      logout,
    }),
    [user, loading, fetchUser, logout]
  );

  return (
    <AuthContext.Provider value={info}>
      {children}
    </AuthContext.Provider>
  );
}
