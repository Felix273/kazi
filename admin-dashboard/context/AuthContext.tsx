"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { User, onIdTokenChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";

interface AuthContextType {
  user: User | null;
  isAdmin: boolean;
  /** Whether this session also passed two-step sign-in. */
  hasSecondStep: boolean;
  loading: boolean;
}

const nobody = { user: null, isAdmin: false, hasSecondStep: false };
const AuthContext = createContext<AuthContextType>({ ...nobody, loading: true });

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [state, setState] = useState<AuthContextType>({ ...nobody, loading: true });

  useEffect(
    () =>
      // Also runs when someone finishes setting up their second step.
      onIdTokenChanged(auth, async (user) => {
        let isAdmin = false;
        let hasSecondStep = false;
        try {
          // The database and functions check these same two things.
          const token = await user?.getIdTokenResult();
          isAdmin = token?.claims.admin === true;
          hasSecondStep = Boolean(token?.signInSecondFactor);
        } catch {
          // Offline or expired: treat as signed in without access.
        }
        setState({ user, isAdmin, hasSecondStep, loading: false });
      }),
    []
  );

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
};

export const useAuth = () => useContext(AuthContext);
