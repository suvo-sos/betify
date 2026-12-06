import { redirect } from "next/navigation";

/**
 * Root route — the app's Home Page lives at /home, so / just sends
 * the user there. /home itself guards the entry (sends you to /login
 * if this device hasn't entered yet).
 */
export default function Root() {
  redirect("/home");
}
