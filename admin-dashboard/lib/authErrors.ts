/** Turns a Firebase sign-in error into something a person can act on. */
export function explainAuthError(error: unknown): string {
  switch ((error as { code?: string }).code) {
    case "auth/user-disabled":
      return "This account is suspended.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "Could not connect. Check your internet connection.";
    case "auth/invalid-email":
      return "Enter a full email address.";
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
      return "The email or password is wrong.";
    case "auth/invalid-verification-code":
      return "That code is wrong or has expired. Enter the newest one, and check that your phone sets its time automatically.";
    case "auth/requires-recent-login":
    case "auth/user-token-expired":
    case "auth/totp-challenge-timeout":
    case "auth/code-expired":
      return "This took too long. Sign out and in again.";
    case "auth/operation-not-allowed":
      return "Authenticator apps are not switched on for this project yet. See “Two-step sign-in” in the README.";
    default:
      return "This did not work. Try again.";
  }
}
