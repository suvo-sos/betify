import Home from "@/components/home-page";

/**
 * /home — Tiger Trade's Home Page. This is where the user lands after
 * login. The Home component guards the entry itself (redirects to
 * /login if this device hasn't entered yet).
 */
export default function HomePage() {
  return <Home />;
}
