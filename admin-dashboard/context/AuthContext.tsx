"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { User, onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";

interface AuthContextType {
  user: User | null;
  isAdmin: boolean;
  loading: boolean;
}

const AuthContext = createContext<AuthContextType>({ user: null, isAdmin: false, loading: true });

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [state, setState] = useState<AuthContextType>({ user: null, isAdmin: false, loading: true });

  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        let isAdmin = false;
        try {
          // The database and functions check this same claim.
          isAdmin = (await user?.getIdTokenResult())?.claims.admin === true;
        } catch {
          // Offline or expired: treat as signed in without access.
        }
        setState({ user, isAdmin, loading: false });
      }),
    []
  );

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
};

export const useAuth = () => useContext(AuthContext);
