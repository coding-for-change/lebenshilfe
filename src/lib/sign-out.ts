import { authClient } from "@/lib/auth-client";
import { clearBrowserPrefs } from "@/lib/browser-prefs";

/**
 * Signs the user out from the browser: forgets the settings this browser
 * remembers (`clearBrowserPrefs`), ends the session and goes to the login.
 * The settings go first, so they are gone even if the server can't be
 * reached.
 */
export async function signOutOfApp(router: {
  push: (href: string) => void;
  refresh: () => void;
}): Promise<void> {
  clearBrowserPrefs();
  await authClient.signOut();
  router.push("/login");
  router.refresh();
}
